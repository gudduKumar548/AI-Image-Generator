const { createClient } = require("@libsql/client");
const { config } = require("./config");
const { HttpError } = require("./errors");

const client = createClient({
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
  `CREATE TABLE IF NOT EXISTS counters (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
];

// Turns a failed connection into something the site owner can act on, without
// showing the address or the token.
function explain(error) {
  console.error("Database start failed:", error);
  const text = `${error.code} ${error.message} ${error.cause?.message ?? ""}`;
  let code = "database_error";
  if (!config.databaseToken) code = "database_token_missing";
  else if (/\b40[13]\b|unauthori[sz]ed|forbidden|\bjwt\b/i.test(text)) code = "database_token_refused";
  else if (/\b404\b|not found|ENOTFOUND/i.test(text)) code = "database_not_found";
  else if (/readonly|read-only|blocked/i.test(text)) code = "database_read_only";
  return new HttpError(503, `The site's database is not available (${code}).`, code);
}

let ready;
function init() {
  // A failed start is retried on the next request instead of being remembered.
  ready ??= client.batch(schema, "write").catch((error) => {
    ready = undefined;
    throw explain(error);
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

module.exports = { all, get, run, batch };
