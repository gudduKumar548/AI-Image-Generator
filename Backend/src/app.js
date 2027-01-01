const fs = require("fs");
const path = require("path");
const express = require("express");
const { config } = require("./config");
const { styles, ratios } = require("./catalog");
const { HttpError } = require("./errors");
const db = require("./db");
const auth = require("./auth");
const images = require("./images");
const { activeKey } = require("./provider");

const PUBLIC = path.join(__dirname, "..", "public");
const PAGES = ["/", "/studio", "/explore", "/library", "/login", "/forgot", "/signup", "/confirm", "/settings"];

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function securityHeaders(_req, res, next) {
  res.set({
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self' https://accounts.google.com/gsi/client",
      "connect-src 'self' https://accounts.google.com/gsi/",
      "frame-src https://accounts.google.com/gsi/",
      "img-src 'self' data: blob:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com/gsi/style",
      "font-src https://fonts.gstatic.com",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  });
  next();
}

// Another website must not be able to act with a visitor's login.
function sameSiteOnly(req, _res, next) {
  const from = req.get("sec-fetch-site");
  if (!["GET", "HEAD"].includes(req.method) && from && !["same-origin", "none"].includes(from)) {
    throw new HttpError(403, "This request came from another website.");
  }
  next();
}

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.use(securityHeaders);
  app.use(express.static(PUBLIC, { index: false }));

  const api = express.Router();
  api.use(sameSiteOnly);
  api.use(express.json({ limit: "20kb" }));
  api.use((req, res, next) => {
    req.body ??= {};
    res.set("Cache-Control", "no-store");
    next();
  });
  api.use(async (_req, _res, next) => {
    await db.init(); // settles whether accounts are on before anything asks
    next();
  });
  api.use(auth.loadUser);
  api.get("/session", async (req, res) => {
    res.json({
      user: req.user ? { name: req.user.name, email: req.user.email, hasPassword: Boolean(req.user.has_password), confirmed: auth.isConfirmed(req.user) } : null,
      quota: await images.quotaStatus(req),
      limits: config.limits,
      accounts: config.accounts,
      mail: Boolean(config.mail),
      mailProblem: config.mailProblem,
      googleClientId: config.accounts ? config.googleClientId : "",
      // With Google on, a password account needs an email that can be checked.
      passwordSignup: Boolean(config.mail) || !config.accounts || !config.googleClientId,
      databaseProblem: config.databaseProblem,
      // The keyless endpoint takes one request at a time.
      parallel: activeKey() ? 4 : 1,
      styles: styles.map(({ id, name }) => ({ id, name })),
      ratios,
    });
  });
  api.use(auth.router);
  api.use(images.router);
  api.use((_req, _res) => {
    throw new HttpError(404, "There is nothing here.");
  });
  app.use("/api", api);

  const template = fs.readFileSync(path.join(PUBLIC, "index.html"), "utf8");
  const page = (res, status, meta = "") =>
    res.status(status).type("html").set("Cache-Control", "no-cache").send(template.replace("<!--meta-->", () => meta));

  // Shared links get a preview with the picture itself.
  app.get("/image/:id", async (req, res) => {
    let row;
    try {
      row = await images.findImage(req); // no login here, so public ones only
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      // Perhaps the visitor's own private picture: the page itself finds out.
      return page(res, 200);
    }
    const origin = `${req.protocol}://${req.get("host")}`;
    const meta = [
      ["og:type", "article"],
      ["og:title", `Picture by ${row.author}`],
      ["og:description", row.prompt],
      ["og:url", `${origin}/image/${row.id}`],
      ["og:image", `${origin}/api/images/${row.id}/file`],
      ["twitter:card", "summary_large_image"],
    ];
    page(res, 200, meta.map(([k, v]) => `<meta property="${k}" content="${escapeHtml(v)}">`).join("\n    "));
  });

  app.get("/{*path}", (req, res) => page(res, PAGES.includes(req.path) ? 200 : 404));

  // Express recognises error handlers by their four arguments.
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.end();
    const status = error.status >= 400 && error.status < 600 ? error.status : 500;
    const known = error instanceof HttpError;
    if (!known && status === 500) console.error(error);
    const message = known ? error.message : status < 500 ? "That request could not be read." : "Something went wrong on our side. Try again.";
    if (known && error.retryAfter) res.set("Retry-After", String(error.retryAfter));
    res.status(status).json({ error: message, code: known ? error.code : undefined });
  });

  return app;
}

module.exports = { createApp };
