const { createClient } = require("@libsql/client");
const { config } = require("./config");
const { HttpError } = require("./errors");

let client = createClient({
  url: config.databaseUrl,
  authToken: config.databaseToken,
});

const schema = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    style TEXT NOT NULL,
    ratio TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    seed INTEGER NOT NULL,
    mime TEXT NOT NULL,
    is_public INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS images_user ON images (user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS images_public ON images (is_public, created_at DESC)`,
  // Kept apart from the images table so that listing never reads picture data.
  `CREATE TABLE IF NOT EXISTS image_files (
    image_id TEXT PRIMARY KEY,
    bytes BLOB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS likes (
    user_id TEXT NOT NULL,
    image_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, image_id)
  )`,
  `CREATE INDEX IF NOT EXISTS likes_image ON likes (image_id)`,
  `CREATE TABLE IF NOT EXISTS reports (
    user_id TEXT NOT NULL,
    image_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, image_id)
  )`,
  `CREATE INDEX IF NOT EXISTS reports_image ON reports (image_id)`,
  // Sign-ups and password resets waiting for the code sent by email.
  `CREATE TABLE IF NOT EXISTS codes (
    id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    email TEXT NOT NULL,
    name TEXT,
    password_hash TEXT,
    code_hash TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS counters (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
];

// What is wrong with the token, as far as its own text tells. Never the token.
function tokenProblem(token) {
  if (!token) return "token_missing";
  const parts = token.split(".");
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], "base64url"));
  } catch {
    return "token_malformed";
  }
  if (parts.length !== 3 || Buffer.from(parts[2], "base64url").length < 64) return "token_cut_short";
  if (claims.exp && claims.exp * 1000 < Date.now()) return "token_expired";
  if (claims.a === "ro") return "token_read_only";
  return "token_refused";
}

// Names a setup mistake that only a new deployment can fix, or nothing when
// the failure may pass by itself.
function setupProblem(error) {
  const text = `${error.code} ${error.message} ${error.cause?.message ?? ""}`;
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|\bjwt\b|read-?only|blocked/i.test(text)) return tokenProblem(config.databaseToken);
  if (/\b404\b|ENOTFOUND/i.test(text)) return "database_not_found";
}

// Columns added after the first release, for databases that already exist.
async function addColumns() {
  const { rows } = await client.execute("SELECT name FROM pragma_table_info('users')");
  const have = new Set(rows.map((row) => row.name));
  for (const [name, type] of [["google_id", "TEXT"], ["email_verified", "INTEGER NOT NULL DEFAULT 0"]]) {
    if (have.has(name)) continue;
    try {
      await client.execute(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
    } catch (error) {
      // Another server that started at the same moment was faster.
      if (!/duplicate column/i.test(error.message)) throw error;
    }
  }
  await client.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users (google_id)");
}

async function prepare() {
  await client.batch(schema, "write");
  await addColumns();
}

async function start() {
  try {
    await prepare();
  } catch (error) {
    console.error("Database start failed:", error);
    const problem = config.fallbackUrl && setupProblem(error);
    if (!problem) throw new HttpError(503, "The site's database is not answering. Try again in a minute.", "database");
    // Guests can still make pictures while the owner corrects the settings.
    config.accounts = false;
    config.databaseProblem = problem;
    client = createClient({ url: config.fallbackUrl });
    await prepare();
  }
}

let ready;
function init() {
  // A failed start is retried on the next request instead of being remembered.
  ready ??= start().catch((error) => {
    ready = undefined;
    throw error;
  });
  return ready;
}

async function all(sql, args = []) {
  await init();
  return (await client.execute({ sql, args })).rows;
}

async function get(sql, args = []) {
  return (await all(sql, args))[0];
}

async function run(sql, args = []) {
  await init();
  return (await client.execute({ sql, args })).rowsAffected;
}

// Runs every statement in one transaction.
async function batch(statements) {
  await init();
  return client.batch(
    statements.map(([sql, args = []]) => ({ sql, args })),
    "write",
  );
}

module.exports = { init, all, get, run, batch };
