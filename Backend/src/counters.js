const db = require("./db");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// Adds one to a counter and returns the new count, or null once the limit is
// reached. One statement, so parallel requests cannot slip past the limit.
async function take(key, limit, expiresAt) {
  if (limit <= 0) return null;
  if (Math.random() < 0.02) {
    await db.run("DELETE FROM counters WHERE expires_at < ?", [Date.now()]);
  }
  const row = await db.get(
    `INSERT INTO counters (key, count, expires_at) VALUES (?, 1, ?)
     ON CONFLICT (key) DO UPDATE SET count = count + 1 WHERE count < ?
     RETURNING count`,
    [key, expiresAt, limit],
  );
  return row ? Number(row.count) : null;
}

async function giveBack(key) {
  await db.run("UPDATE counters SET count = count - 1 WHERE key = ? AND count > 0", [key]);
}

async function peek(key) {
  const row = await db.get("SELECT count FROM counters WHERE key = ?", [key]);
  return row ? Number(row.count) : 0;
}

// A counter for the current fixed window, e.g. 10 tries per 15 minutes.
function windowed(name, minutes) {
  const slot = Math.floor(Date.now() / (minutes * MINUTE));
  return { key: `${name}:${slot}`, expiresAt: (slot + 1) * minutes * MINUTE };
}

// Days run from 00:00 UTC.
function daily(name) {
  const day = Math.floor(Date.now() / DAY);
  return { key: `${name}:${day}`, expiresAt: (day + 1) * DAY };
}

module.exports = { take, giveBack, peek, windowed, daily };
