const crypto = require("crypto");
const express = require("express");
const db = require("./db");
const counters = require("./counters");
const provider = require("./provider");
const { config } = require("./config");
const { styleById, ratioById } = require("./catalog");
const { HttpError } = require("./errors");
const { requireUser, requireConfirmed, isConfirmed, sha256, text } = require("./auth");

const PAGE = 24;
const MAX_PROMPT = 1000;
const MAX_SEED = 2 ** 31 - 1;
// A public picture leaves the gallery once this many people report it.
const REPORTS_TO_HIDE = 3;

const visible = `(i.is_public = 1 AND (SELECT COUNT(*) FROM reports r WHERE r.image_id = i.id) < ${REPORTS_TO_HIDE})`;
// The first ? is the viewer's id, or null for a guest.
const select = `SELECT i.id, i.user_id, i.prompt, i.style, i.ratio, i.width, i.height, i.seed, i.mime,
    i.is_public, i.created_at, u.name AS author,
    (SELECT COUNT(*) FROM likes l WHERE l.image_id = i.id) AS likes,
    EXISTS (SELECT 1 FROM likes l WHERE l.image_id = i.id AND l.user_id = ?) AS liked
  FROM images i JOIN users u ON u.id = i.user_id`;

const present = (row, viewer) => ({
  id: row.id,
  src: `/api/images/${row.id}/file`,
  prompt: row.prompt,
  style: row.style,
  ratio: row.ratio,
  width: Number(row.width),
  height: Number(row.height),
  seed: Number(row.seed),
  author: row.author,
  isPublic: Boolean(row.is_public),
  likes: Number(row.likes),
  liked: Boolean(row.liked),
  mine: row.user_id === viewer?.id,
  createdAt: Number(row.created_at),
});

// Unconfirmed accounts share the guest count of their address, so making many
// of them wins nothing.
function quotaFor(req) {
  const member = req.user && isConfirmed(req.user);
  const limit = member ? config.limits.member : config.limits.guest;
  const name = member ? `images:${req.user.id}` : `images:guest:${sha256(req.ip)}`;
  return { limit, ...counters.daily(name) };
}

async function quotaStatus(req) {
  const { key, limit, expiresAt } = quotaFor(req);
  return { limit, left: Math.max(0, limit - (await counters.peek(key))), resetsAt: expiresAt };
}

// Finds a picture the viewer may see. Others get the same 404 as a missing one.
async function findImage(req) {
  const viewer = req.user?.id ?? null;
  const row = await db.get(`${select} WHERE i.id = ? AND (i.user_id = ? OR ${visible})`, [viewer, req.params.id, viewer]);
  if (!row) throw new HttpError(404, "This picture does not exist, or it is private.");
  return row;
}

async function findOwnImage(req) {
  const row = await findImage(req);
  if (row.user_id !== req.user.id) throw new HttpError(403, "Only the person who made this picture can change it.");
  return row;
}

async function listImages(req, where, args, order = "new") {
  const viewer = req.user?.id ?? null;
  const offset = Math.min(Math.max(Number.parseInt(req.query.offset, 10) || 0, 0), 5000);
  const q = text(req.query.q).trim().slice(0, 100);
  if (q) {
    where += " AND i.prompt LIKE ? ESCAPE '\\'";
    args.push(`%${q.replace(/[\\%_]/g, "\\$&")}%`);
  }
  const style = text(req.query.style);
  if (styleById.has(style)) {
    where += " AND i.style = ?";
    args.push(style);
  }
  const rows = await db.all(
    `${select} WHERE ${where}
     ORDER BY ${order === "top" ? "likes DESC, " : ""}i.created_at DESC, i.id LIMIT ? OFFSET ?`,
    [viewer, ...args, PAGE + 1, offset],
  );
  return {
    images: rows.slice(0, PAGE).map((row) => present(row, req.user)),
    nextOffset: rows.length > PAGE ? offset + PAGE : null,
  };
}

const router = express.Router();

router.post("/images", async (req, res) => {
  const prompt = text(req.body.prompt).trim();
  if (!prompt) throw new HttpError(400, "Describe the picture first.");
  if (prompt.length > MAX_PROMPT) throw new HttpError(400, `Keep the description under ${MAX_PROMPT} characters.`);
  const style = styleById.get(req.body.style ?? "none");
  const ratio = ratioById.get(req.body.ratio ?? "1:1");
  if (!style || !ratio) throw new HttpError(400, "Pick a style and a shape from the list.");
  const seed = req.body.seed ?? crypto.randomInt(MAX_SEED);
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) {
    throw new HttpError(400, `The seed must be a whole number from 0 to ${MAX_SEED}.`);
  }

  const quota = quotaFor(req);
  const used = await counters.take(quota.key, quota.limit, quota.expiresAt);
  if (used === null) {
    throw new HttpError(
      429,
      req.user
        ? isConfirmed(req.user)
          ? `You have used all ${quota.limit} pictures for today. The count resets at midnight UTC.`
          : `You have used today's ${quota.limit} pictures. Confirm your email to get ${config.limits.member} a day.`
        : `Guests get ${quota.limit} pictures a day, and yours are used up.`,
      "quota",
    );
  }

  const image = {
    id: crypto.randomBytes(9).toString("base64url"),
    user_id: req.user?.id ?? null,
    prompt,
    style: style.id,
    ratio: ratio.id,
    width: ratio.width,
    height: ratio.height,
    seed,
    author: req.user?.name ?? null,
    is_public: 0,
    likes: 0,
    liked: 0,
    created_at: Date.now(),
  };

  let file;
  try {
    file = await provider.generate({
      prompt: style.suffix ? `${prompt}, ${style.suffix}` : prompt,
      width: ratio.width,
      height: ratio.height,
      seed,
    });
    if (req.user) {
      await db.batch([
        [
          `INSERT INTO images (id, user_id, prompt, style, ratio, width, height, seed, mime, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [image.id, image.user_id, prompt, style.id, ratio.id, ratio.width, ratio.height, seed, file.mime, image.created_at],
        ],
        ["INSERT INTO image_files (image_id, bytes) VALUES (?, ?)", [image.id, file.bytes]],
      ]);
    }
  } catch (error) {
    await counters.giveBack(quota.key); // a failed picture does not count
    throw error;
  }

  const result = present(image, req.user);
  if (!req.user) {
    // Guests keep nothing on the server: the picture travels in the answer.
    result.id = null;
    result.mine = false;
    result.src = `data:${file.mime};base64,${file.bytes.toString("base64")}`;
  }
  res.status(201).json({
    image: result,
    quota: { limit: quota.limit, left: quota.limit - used, resetsAt: quota.expiresAt },
  });
});

router.get("/images", requireUser, async (req, res) => {
  const me = req.user.id;
  const filters = {
    all: ["i.user_id = ?", [me]],
    public: ["i.user_id = ? AND i.is_public = 1", [me]],
    liked: [`i.id IN (SELECT image_id FROM likes WHERE user_id = ?) AND (i.user_id = ? OR ${visible})`, [me, me]],
  };
  const [where, args] = Object.hasOwn(filters, req.query.filter) ? filters[req.query.filter] : filters.all;
  res.json(await listImages(req, where, args));
});

router.get("/explore", async (req, res) => {
  res.json(await listImages(req, visible, [], req.query.sort));
});

router.get("/images/:id", async (req, res) => {
  res.json({ image: present(await findImage(req), req.user) });
});

router.get("/images/:id/file", async (req, res) => {
  const row = await findImage(req);
  const file = await db.get("SELECT bytes FROM image_files WHERE image_id = ?", [row.id]);
  res.set({
    "Content-Type": row.mime,
    // Short, and never in shared caches: a public picture can turn private.
    "Cache-Control": "private, max-age=3600",
  });
  if (req.query.download !== undefined) {
    const extension = row.mime.split("/")[1].replace("jpeg", "jpg");
    res.set("Content-Disposition", `attachment; filename="picture-${row.id}.${extension}"`);
  }
  res.send(Buffer.from(file.bytes));
});

router.patch("/images/:id", requireUser, async (req, res) => {
  const row = await findOwnImage(req);
  if (typeof req.body.isPublic !== "boolean") throw new HttpError(400, "Say whether the picture is public.");
  if (req.body.isPublic && !isConfirmed(req.user)) throw new HttpError(403, "Confirm your email to publish pictures.", "confirm_email");
  await db.run("UPDATE images SET is_public = ? WHERE id = ?", [req.body.isPublic ? 1 : 0, row.id]);
  res.json({ image: present({ ...row, is_public: req.body.isPublic }, req.user) });
});

router.delete("/images/:id", requireUser, async (req, res) => {
  const { id } = await findOwnImage(req);
  await db.batch([
    ["DELETE FROM image_files WHERE image_id = ?", [id]],
    ["DELETE FROM likes WHERE image_id = ?", [id]],
    ["DELETE FROM reports WHERE image_id = ?", [id]],
    ["DELETE FROM images WHERE id = ?", [id]],
  ]);
  res.status(204).end();
});

router.put("/images/:id/like", requireUser, async (req, res) => {
  const { id } = await findImage(req);
  await db.run("INSERT INTO likes (user_id, image_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [req.user.id, id, Date.now()]);
  res.json({ image: present(await findImage(req), req.user) });
});

router.delete("/images/:id/like", requireUser, async (req, res) => {
  await db.run("DELETE FROM likes WHERE user_id = ? AND image_id = ?", [req.user.id, req.params.id]);
  res.json({ image: present(await findImage(req), req.user) });
});

router.post("/images/:id/report", requireUser, requireConfirmed, async (req, res) => {
  const row = await findImage(req);
  if (row.user_id === req.user.id) throw new HttpError(400, "This is your own picture. You can delete it instead.");
  const reason = text(req.body.reason).trim().slice(0, 300);
  if (!reason) throw new HttpError(400, "Say what is wrong with the picture.");
  await db.run(
    "INSERT INTO reports (user_id, image_id, reason, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
    [req.user.id, row.id, reason, Date.now()],
  );
  res.status(204).end();
});

module.exports = { router, quotaStatus, findImage };
