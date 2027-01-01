const crypto = require("crypto");
const { promisify } = require("util");
const express = require("express");
const db = require("./db");
const counters = require("./counters");
const { config } = require("./config");
const { HttpError } = require("./errors");
const { checkEmail, checkPassword } = require("./checks");
const { sendCode } = require("./mail");
const { readCredential } = require("./google");

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const CODE_MS = 15 * 60 * 1000;
const CODE_TRIES = 5;
const COOKIE = "sid";

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32, SCRYPT);
  return `${salt.toString("base64")}.${key.toString("base64")}`;
}

// Checked when the email is unknown, so both cases take the same time.
const dummyHash = hashPassword(crypto.randomBytes(16).toString("hex"));

async function passwordMatches(password, stored) {
  if (!stored) {
    await scrypt(password, "no password", 32, SCRYPT); // same time as a real check
    return false;
  }
  const [salt, key] = stored.split(".").map((part) => Buffer.from(part, "base64"));
  return crypto.timingSafeEqual(await scrypt(password, salt, 32, SCRYPT), key);
}

function readCookie(req) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE) return value;
  }
}

const cookieOptions = (req) => ({
  httpOnly: true,
  sameSite: "lax",
  secure: req.secure,
  path: "/",
});

async function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = Date.now() + SESSION_MS;
  await db.batch([
    ["DELETE FROM sessions WHERE expires_at < ?", [Date.now()]],
    ["INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", [sha256(token), userId, expires]],
  ]);
  res.cookie(COOKIE, token, { ...cookieOptions(req), expires: new Date(expires) });
}

async function loadUser(req, _res, next) {
  const token = config.accounts && readCookie(req);
  if (token) {
    req.user = await db.get(
      `SELECT u.id, u.name, u.email, u.password_hash <> '' AS has_password, u.email_verified FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      [sha256(token), Date.now()],
    );
  }
  next();
}

function requireUser(req, _res, next) {
  if (!req.user) throw new HttpError(401, "Log in to do that.", "login_required");
  next();
}

// Without email set up nobody can confirm anything, so everyone counts.
const isConfirmed = (user) => Boolean(user.email_verified) || !config.mail;

function requireConfirmed(req, _res, next) {
  if (!isConfirmed(req.user)) throw new HttpError(403, "Confirm your email first.", "confirm_email");
  next();
}

const text = (value) => (typeof value === "string" ? value : "");

function checkName(value) {
  const name = text(value).trim().replace(/\s+/g, " ");
  if (!name || name.length > 40) throw new HttpError(400, "Enter a name of 1 to 40 characters.");
  return name;
}

async function limitTries(name, limit, minutes) {
  const { key, expiresAt } = counters.windowed(name, minutes);
  if ((await counters.take(key, limit, expiresAt)) === null) {
    throw new HttpError(429, "Too many tries. Wait a few minutes and try again.");
  }
}

async function checkCurrentPassword(req) {
  await limitTries(`password:${req.user.id}`, 10, 15);
  const row = await db.get("SELECT password_hash FROM users WHERE id = ?", [req.user.id]);
  if (!(await passwordMatches(text(req.body.password), row.password_hash))) {
    throw new HttpError(400, "That password is not right.");
  }
}

const router = express.Router();

router.use(["/auth", "/me"], (_req, _res, next) => {
  if (!config.accounts) {
    throw new HttpError(503, "Accounts are not set up on this site yet.", "accounts_off");
  }
  next();
});

// Emails a code and returns the id of the request it belongs to. The id stays
// in the browser that asked, so nobody else's request can use the code.
async function startCode(req, { purpose, email }) {
  await limitTries(`code:${sha256(req.ip)}`, 20, 60);
  await limitTries(`code:${sha256(email)}`, 5, 60);
  const id = crypto.randomUUID();
  const code = String(crypto.randomInt(1_000_000)).padStart(6, "0");
  await db.batch([
    ["DELETE FROM codes WHERE expires_at < ?", [Date.now()]],
    [
      "INSERT INTO codes (id, purpose, email, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)",
      [id, purpose, email, sha256(id + code), Date.now() + CODE_MS],
    ],
  ]);
  await sendCode(email, code, purpose);
  return id;
}

// Returns the waiting request if the code is right. Every try is counted first.
async function useCode(req, purpose) {
  const id = text(req.body.id);
  const row = await db.get(
    `UPDATE codes SET tries = tries + 1 WHERE id = ? AND purpose = ? AND expires_at > ? AND tries < ?
     RETURNING email, code_hash`,
    [id, purpose, Date.now(), CODE_TRIES],
  );
  const given = sha256(id + text(req.body.code).replace(/\s/g, ""));
  if (!row || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(row.code_hash))) {
    throw new HttpError(400, "That code is wrong or too old. Check it, or ask for a new one.");
  }
  // Only one of two simultaneous uses gets to delete it.
  if (!(await db.run("DELETE FROM codes WHERE id = ?", [id]))) throw new HttpError(400, "That code was already used.");
  return row;
}

async function createUser(req, res, { name, email, passwordHash = "", googleId = null, verified = false }) {
  const id = crypto.randomUUID();
  const added = await db.run(
    `INSERT INTO users (id, name, email, password_hash, google_id, email_verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [id, name, email, passwordHash, googleId, verified ? 1 : 0, Date.now()],
  );
  if (!added) throw new HttpError(409, "That email already has an account. Log in instead.");
  await startSession(req, res, id);
  return { name, email };
}

router.post("/auth/google", async (req, res) => {
  if (!config.googleClientId) throw new HttpError(503, "Google login is not set up on this site yet.");
  await limitTries(`google:${sha256(req.ip)}`, 30, 15);
  const { googleId, email, name, ownsMailbox } = await readCredential(req.body.credential);

  let user = await db.get("SELECT id FROM users WHERE google_id = ?", [googleId]);
  if (!user) {
    user = await db.get("SELECT id, google_id, email_verified FROM users WHERE email = ?", [email]);
    if (!user) return res.status(201).json({ user: await createUser(req, res, { name, email, googleId, verified: true }) });
    if (user.google_id || !ownsMailbox) throw new HttpError(409, "That email already has an account. Log in with its password.");
    // Nobody checked who made an unverified account. The mailbox's owner takes
    // it over, and the password and logins of whoever made it stop working.
    await db.batch([
      ["UPDATE users SET google_id = ?, email_verified = 1 WHERE id = ?", [googleId, user.id]],
      ...(user.email_verified
        ? []
        : [
            ["UPDATE users SET password_hash = '' WHERE id = ?", [user.id]],
            ["DELETE FROM sessions WHERE user_id = ?", [user.id]],
          ]),
    ]);
  }
  await startSession(req, res, user.id);
  res.status(204).end();
});

router.post("/auth/signup", async (req, res) => {
  if (config.googleClientId && !config.mail) throw new HttpError(403, "New accounts are made with Google. Use the Google button.");
  await limitTries(`signup:${sha256(req.ip)}`, 20, 60);
  const name = checkName(req.body.name);
  const email = await checkEmail(req.body.email, { lookup: config.checkMailDomain });
  const passwordHash = await hashPassword(checkPassword(req.body.password, email));
  if (await db.get("SELECT 1 FROM users WHERE email = ?", [email])) {
    throw new HttpError(409, "That email already has an account. Log in instead.");
  }
  const user = await createUser(req, res, { name, email, passwordHash });
  // The account works at once. A code that cannot be sent must not stop it:
  // the confirm page can ask for another.
  let codeId;
  if (config.mail) {
    try {
      codeId = await startCode(req, { purpose: "confirm", email });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
    }
  }
  res.status(201).json({ user, codeId });
});

router.post("/me/confirm/send", requireUser, async (req, res) => {
  if (isConfirmed(req.user)) throw new HttpError(400, "Your email is already confirmed.");
  res.status(202).json({ id: await startCode(req, { purpose: "confirm", email: req.user.email }) });
});

router.post("/me/confirm", requireUser, async (req, res) => {
  const { email } = await useCode(req, "confirm");
  if (email !== req.user.email) throw new HttpError(400, "That code is for another account.");
  await db.run("UPDATE users SET email_verified = 1 WHERE id = ?", [req.user.id]);
  res.status(204).end();
});

router.post("/auth/forgot", async (req, res) => {
  if (!config.mail) throw new HttpError(503, "Password reset is not set up on this site yet.");
  const email = await checkEmail(req.body.email, { lookup: false });
  await limitTries(`forgot:${sha256(req.ip)}`, 20, 60);
  // Said openly, as sign-up does: people waited for an email that never came.
  if (!(await db.get("SELECT 1 FROM users WHERE email = ?", [email]))) {
    throw new HttpError(404, "No account uses this email. Check the spelling, or create an account.");
  }
  res.status(202).json({ id: await startCode(req, { purpose: "reset", email }) });
});

router.post("/auth/reset", async (req, res) => {
  const password = checkPassword(req.body.password);
  const { email } = await useCode(req, "reset");
  const user = await db.get("SELECT id FROM users WHERE email = ?", [email]);
  if (!user) throw new HttpError(400, "That account no longer exists.");
  await db.batch([
    ["UPDATE users SET password_hash = ?, email_verified = 1 WHERE id = ?", [await hashPassword(password), user.id]],
    ["DELETE FROM sessions WHERE user_id = ?", [user.id]],
  ]);
  await startSession(req, res, user.id);
  res.status(204).end();
});

router.post("/auth/login", async (req, res) => {
  const email = text(req.body.email).trim().toLowerCase();
  const ip = sha256(req.ip);
  await limitTries(`login:${ip}`, 50, 15);
  await limitTries(`login:${ip}:${sha256(email)}`, 10, 15);

  const user = await db.get("SELECT id, name, email, password_hash FROM users WHERE email = ?", [email]);
  const matches = await passwordMatches(text(req.body.password), user?.password_hash ?? (await dummyHash));
  if (!user || !matches) throw new HttpError(401, "Email or password is not right.");
  await startSession(req, res, user.id);
  res.json({ user: { name: user.name, email: user.email } });
});

router.post("/auth/logout", async (req, res) => {
  const token = readCookie(req);
  if (token) await db.run("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
  res.clearCookie(COOKIE, cookieOptions(req));
  res.status(204).end();
});

router.patch("/me", requireUser, async (req, res) => {
  const name = checkName(req.body.name);
  await db.run("UPDATE users SET name = ? WHERE id = ?", [name, req.user.id]);
  res.json({ user: { name, email: req.user.email } });
});

router.post("/me/password", requireUser, async (req, res) => {
  const next = checkPassword(req.body.newPassword, req.user.email);
  await checkCurrentPassword(req);
  // Signs out every other device as well.
  await db.batch([
    ["UPDATE users SET password_hash = ? WHERE id = ?", [await hashPassword(next), req.user.id]],
    ["DELETE FROM sessions WHERE user_id = ?", [req.user.id]],
  ]);
  await startSession(req, res, req.user.id);
  res.status(204).end();
});

router.delete("/me", requireUser, async (req, res) => {
  if (req.user.has_password) {
    await checkCurrentPassword(req);
  } else if (text(req.body.email).trim().toLowerCase() !== req.user.email) {
    throw new HttpError(400, "That is not the email of this account.");
  }
  const { id } = req.user;
  const mine = "(SELECT id FROM images WHERE user_id = ?)";
  await db.batch([
    [`DELETE FROM image_files WHERE image_id IN ${mine}`, [id]],
    [`DELETE FROM likes WHERE user_id = ? OR image_id IN ${mine}`, [id, id]],
    [`DELETE FROM reports WHERE user_id = ? OR image_id IN ${mine}`, [id, id]],
    ["DELETE FROM images WHERE user_id = ?", [id]],
    ["DELETE FROM sessions WHERE user_id = ?", [id]],
    ["DELETE FROM users WHERE id = ?", [id]],
  ]);
  res.clearCookie(COOKIE, cookieOptions(req));
  res.status(204).end();
});

module.exports = { router, loadUser, requireUser, requireConfirmed, isConfirmed, sha256, text };
