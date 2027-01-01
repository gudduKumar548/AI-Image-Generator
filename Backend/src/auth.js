const crypto = require("crypto");
const { promisify } = require("util");
const express = require("express");
const db = require("./db");
const counters = require("./counters");
const { config } = require("./config");
const { HttpError } = require("./errors");

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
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
      `SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id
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

const text = (value) => (typeof value === "string" ? value : "");

function checkName(value) {
  const name = text(value).trim().replace(/\s+/g, " ");
  if (!name || name.length > 40) throw new HttpError(400, "Enter a name of 1 to 40 characters.");
  return name;
}

function checkNewPassword(value) {
  const password = text(value);
  if (password.length < 8 || password.length > 200) {
    throw new HttpError(400, "Use a password of at least 8 characters.");
  }
  return password;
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

router.post("/auth/signup", async (req, res) => {
  const name = checkName(req.body.name);
  const email = text(req.body.email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  const password = checkNewPassword(req.body.password);
  await limitTries(`signup:${sha256(req.ip)}`, 10, 60);

  const id = crypto.randomUUID();
  const added = await db.run(
    `INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (email) DO NOTHING`,
    [id, name, email, await hashPassword(password), Date.now()],
  );
  if (!added) throw new HttpError(409, "That email already has an account. Log in instead.");
  await startSession(req, res, id);
  res.status(201).json({ user: { name, email } });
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
  const next = checkNewPassword(req.body.newPassword);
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
  await checkCurrentPassword(req);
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

module.exports = { router, loadUser, requireUser, sha256, text };
