const fs = require("fs");
const path = require("path");

const env = process.env;
const onVercel = Boolean(env.VERCEL);
const number = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

// Values pasted into a dashboard often bring spaces or quotes along.
const pasted = (value) => (value || "").trim().replace(/^(["'])(.*)\1$/, "$2").trim();
const tursoUrl = pasted(env.TURSO_DATABASE_URL);

function databaseUrl() {
  if (tursoUrl) return tursoUrl;
  // Only /tmp is writable on Vercel, and it does not last. It is good enough
  // for counting daily usage, not for accounts (see `accounts` below).
  if (onVercel) return "file:/tmp/app.db";
  const dir = path.join(__dirname, "..", "data");
  fs.mkdirSync(dir, { recursive: true });
  return `file:${path.join(dir, "app.db")}`;
}

const gmail = pasted(env.GMAIL_USER);
const gmailPassword = pasted(env.GMAIL_APP_PASSWORD).replace(/\s+/g, "");

function mail() {
  if (env.SMTP_URL) return { smtp: env.SMTP_URL, from: env.MAIL_FROM || gmail };
  if (!gmail || !gmailPassword) return null;
  return {
    smtp: { host: "smtp.gmail.com", port: 465, secure: true, auth: { user: gmail, pass: gmailPassword }, connectionTimeout: 10_000 },
    from: gmail,
  };
}

// Not a secret: it is part of every page with a Google button.
const GOOGLE_CLIENT_ID = "";

// Helps the owner see which email setting did not arrive. Never shows a value,
// nor an unknown name: a password may have been typed into the name field.
function mailProblem() {
  if (mail()) return undefined;
  const missing = [!gmail && "GMAIL_USER", !gmailPassword && "GMAIL_APP_PASSWORD"].filter(Boolean);
  const known = ["GMAIL_USER", "GMAIL_APP_PASSWORD"];
  const lookalike = Object.keys(env).some((name) => /g?mail/i.test(name) && !known.includes(name) && !["MAIL_FROM", "CHECK_MAIL_DOMAIN"].includes(name));
  return `missing ${missing.join(" and ")}${lookalike ? ", but a similar name exists" : ""}`;
}

const config = {
  mailProblem: mailProblem(),
  googleClientId: pasted(env.GOOGLE_CLIENT_ID) || GOOGLE_CLIENT_ID,
  // Without this, sign-up cannot prove that an email belongs to the person.
  mail: mail(),
  checkMailDomain: env.CHECK_MAIL_DOMAIN !== "off",
  port: number(env.PORT, 3000),
  trustProxy: onVercel ? 1 : number(env.TRUST_PROXY, 0),
  databaseUrl: databaseUrl(),
  // Used when the online database refuses the settings it was given.
  fallbackUrl: onVercel && tursoUrl ? "file:/tmp/app.db" : undefined,
  databaseToken: pasted(env.TURSO_AUTH_TOKEN).replace(/\s+/g, "") || undefined,
  accounts: !onVercel || Boolean(tursoUrl),
  limits: {
    member: number(env.MEMBER_DAILY_LIMIT, 40),
    guest: number(env.GUEST_DAILY_LIMIT, 4),
  },
  image: {
    key: pasted(env.POLLINATIONS_API_KEY),
    model: env.IMAGE_MODEL || "flux",
    safe: env.IMAGE_SAFE ?? "sexual",
    // Overridden by the tests so they never touch the network.
    base: env.IMAGE_API_BASE || "",
    timeoutMs: 55_000,
  },
};

module.exports = { config };
