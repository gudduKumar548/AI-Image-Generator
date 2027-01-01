// Runs the real app against a temporary database and a stand-in image service.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(7)]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "images-test-"));

let imageService;
let server;
let origin;
let answer; // what the image service does next
let asked; // what it was asked for

before(async () => {
  imageService = http.createServer((req, res) => {
    asked.push({ url: new URL(req.url, "http://x"), key: req.headers.authorization });
    answer(res);
  });
  await new Promise((done) => imageService.listen(0, "127.0.0.1", done));

  Object.assign(process.env, {
    TURSO_DATABASE_URL: `file:${path.join(dir, "test.db")}`,
    IMAGE_API_BASE: `http://127.0.0.1:${imageService.address().port}`,
    POLLINATIONS_API_KEY: "sk_test",
    MEMBER_DAILY_LIMIT: "5",
    GUEST_DAILY_LIMIT: "2",
    CHECK_MAIL_DOMAIN: "off",
    TRUST_PROXY: "1", // lets each test pretend to be a different visitor
  });
  const { createApp } = require("../src/app");
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  imageService.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  asked = [];
  answer = (res) => res.end(JPEG);
});

let visitors = 0;
function visitor() {
  const ip = `10.0.0.${++visitors}`;
  let cookie = "";
  return async function call(method, url, body, headers = {}) {
    const res = await fetch(origin + url, {
      method,
      headers: {
        "x-forwarded-for": ip,
        ...(cookie && { cookie }),
        ...(body && { "content-type": "application/json" }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const bytes = Buffer.from(await res.arrayBuffer());
    let data;
    try {
      data = JSON.parse(bytes);
    } catch {}
    return { status: res.status, headers: res.headers, bytes, data };
  };
}

async function member(name = "Asha") {
  const call = visitor();
  const email = `user${visitors}@example.com`;
  const res = await call("POST", "/api/auth/signup", { name, email, password: "correct horse 1" });
  assert.equal(res.status, 201);
  return Object.assign(call, { email });
}

const make = (call, extra = {}) => call("POST", "/api/images", { prompt: "a red kite", ...extra });

test("sign up, log out and log in", async () => {
  const call = await member();
  assert.equal((await call("GET", "/api/session")).data.user.name, "Asha");
  await call("POST", "/api/auth/logout");
  assert.equal((await call("GET", "/api/session")).data.user, null);
  assert.equal((await call("POST", "/api/auth/login", { email: call.email, password: "wrong one" })).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { email: call.email.toUpperCase(), password: "correct horse 1" })).status, 200);
  assert.equal((await call("GET", "/api/session")).data.user.email, call.email);
});

test("the session cookie is not readable by scripts", async () => {
  const res = await visitor()("POST", "/api/auth/signup", { name: "B", email: "cookie@example.com", password: "correct horse 1" });
  assert.match(res.headers.get("set-cookie"), /HttpOnly/);
  assert.match(res.headers.get("set-cookie"), /SameSite=Lax/);
});

test("rejects bad sign-ups, including a used email", async () => {
  const call = await member();
  const again = visitor();
  const good = { name: "A", email: "new@example.com", password: "correct horse 1" };
  assert.equal((await again("POST", "/api/auth/signup", { ...good, email: call.email })).status, 409);
  assert.equal((await again("POST", "/api/auth/signup", { ...good, email: "nope" })).status, 400);
  assert.equal((await again("POST", "/api/auth/signup", { ...good, password: "short" })).status, 400);
  assert.equal((await again("POST", "/api/auth/signup", { ...good, name: {} })).status, 400);
});

test("weak passwords and impossible emails are refused", async () => {
  const { checkPassword, checkEmail, receivesMail } = require("../src/checks");
  for (const bad of ["12345678", "abcdefgh", "Password123", "aaaa1111", "gudduk2026"]) {
    assert.throws(() => checkPassword(bad, "gudduk@example.com"), { status: 400 }, bad);
  }
  assert.equal(checkPassword("blue kite 42", "gudduk@example.com"), "blue kite 42");
  for (const bad of ["a@b", "a b@c.com", "a@@c.com", "abc@gmail.com", "x_y-z!@gmail.com", "a@-c.com", "a@c..com"]) {
    await assert.rejects(checkEmail(bad, { lookup: false }), { status: 400 }, bad);
  }
  assert.equal(await checkEmail(" Some.One+art@Gmail.com ", { lookup: false }), "some.one+art@gmail.com");

  const dns = require("node:dns").promises;
  const { resolveMx, resolve4 } = dns;
  const fails = (code) => async () => {
    throw Object.assign(new Error(code), { code });
  };
  try {
    dns.resolve4 = fails("ENOTFOUND");
    dns.resolveMx = fails("ENOTFOUND");
    assert.equal(await receivesMail("nope.example"), false);
    dns.resolveMx = async () => [{ exchange: "", priority: 0 }];
    assert.equal(await receivesMail("example.com"), false);
    dns.resolveMx = fails("ETIMEOUT");
    assert.equal(await receivesMail("slow.example"), true);
  } finally {
    Object.assign(dns, { resolveMx, resolve4 });
  }
});

test("with email set up, the emailed code lifts the limits", async () => {
  const net = require("node:net");
  const { config } = require("../src/config");
  const mails = [];
  const smtp = net.createServer((socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf(inData ? "\r\n.\r\n" : "\r\n")) >= 0) {
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) mails.push(part);
        inData = !inData && /^DATA/i.test(part);
        socket.write(inData ? "354 go\r\n" : "250 ok\r\n");
      }
    });
    socket.on("error", () => {});
  });
  await new Promise((done) => smtp.listen(0, "127.0.0.1", done));
  config.mail = { smtp: `smtp://127.0.0.1:${smtp.address().port}?ignoreTLS=true`, from: "site@example.com" };
  const lastCode = () => mails.at(-1).match(/Subject: (\d{6})/)[1];
  const wrong = (code) => (code === "000000" ? "111111" : "000000");
  try {
    const call = visitor();
    const person = { name: "Real", email: "real.person@example.com", password: "blue kite 42" };
    const started = await call("POST", "/api/auth/signup", person);
    assert.equal(started.status, 201); // in at once, with the limits of a guest
    const state = async () => (await call("GET", "/api/session")).data;
    assert.deepEqual([(await state()).user.confirmed, (await state()).quota.limit], [false, 2]);
    const { image } = (await make(call)).data;
    const publish = () => call("PATCH", `/api/images/${image.id}`, { isPublic: true });
    assert.equal((await publish()).data.code, "confirm_email");

    const id = started.data.codeId;
    const confirm = (who, body) => who("POST", "/api/me/confirm", body);
    assert.equal((await confirm(call, { id, code: wrong(lastCode()) })).status, 400);
    assert.equal((await call("POST", "/api/auth/reset", { id, code: lastCode(), password: "red kite 42" })).status, 400);
    assert.equal((await confirm(call, { id, code: lastCode() })).status, 204);
    assert.deepEqual([(await state()).user.confirmed, (await state()).quota.limit], [true, 5]);
    assert.equal((await publish()).status, 200);
    assert.equal((await confirm(call, { id, code: lastCode() })).status, 400);

    // Five wrong tries use the code up; a new one works, but only for its account.
    const guess = visitor();
    const other = (await guess("POST", "/api/auth/signup", { ...person, email: "other.person@example.com" })).data;
    for (let i = 0; i < 5; i++) await confirm(guess, { id: other.codeId, code: wrong(lastCode()) });
    assert.equal((await confirm(guess, { id: other.codeId, code: lastCode() })).status, 400);
    const again = (await guess("POST", "/api/me/confirm/send")).data;
    assert.equal((await confirm(call, { id: again.id, code: lastCode() })).status, 400);

    // Forgotten password: an unknown email is told so, and gets no mail.
    const count = mails.length;
    assert.equal((await guess("POST", "/api/auth/forgot", { email: "nobody.here@example.com" })).status, 404);
    assert.equal(mails.length, count);
    const reset = (await guess("POST", "/api/auth/forgot", { email: person.email })).data;
    assert.equal((await guess("POST", "/api/auth/reset", { id: reset.id, code: lastCode(), password: "green boat 77" })).status, 204);
    assert.equal((await call("GET", "/api/session")).data.user, null); // other devices are out
    assert.equal((await call("POST", "/api/auth/login", { ...person, password: "green boat 77" })).status, 200);
  } finally {
    config.mail = null;
    smtp.close();
  }
});

test("Google login creates, finds and takes over accounts", async () => {
  const crypto = require("node:crypto");
  const { config } = require("../src/config");
  const google = require("../src/google");
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const original = google.client.getFederatedSignonCertsAsync;
  google.client.getFederatedSignonCertsAsync = async () => ({ certs: { k1: publicKey.export({ type: "spki", format: "pem" }) } });
  config.googleClientId = "our-site";
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = (claims, key = privateKey) => {
    const now = Math.floor(Date.now() / 1000);
    const head = `${b64({ alg: "RS256", kid: "k1" })}.${b64({
      iss: "https://accounts.google.com", aud: "our-site", iat: now, exp: now + 600,
      sub: "g1", email: "google.one@gmail.com", email_verified: true, name: "G One", ...claims,
    })}`;
    return `${head}.${crypto.sign("sha256", Buffer.from(head), key).toString("base64url")}`;
  };
  const enter = (call, claims, key) => call("POST", "/api/auth/google", { credential: token(claims, key) });
  try {
    const call = visitor();
    const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    assert.equal((await enter(call, {}, stranger)).status, 401);
    assert.equal((await enter(call, { aud: "another-site" })).status, 401);
    assert.equal((await enter(call, { exp: 1000, iat: 900 })).status, 401);
    assert.equal((await enter(call, { email_verified: false })).status, 401);
    assert.equal((await call("POST", "/api/auth/google", {})).status, 401);

    assert.equal((await enter(call, {})).status, 201);
    const { user } = (await call("GET", "/api/session")).data;
    assert.deepEqual(user, { name: "G One", email: "google.one@gmail.com", hasPassword: false, confirmed: true });
    assert.equal((await enter(visitor(), {})).status, 204); // second time: same account
    for (const password of ["", "no password"]) {
      assert.equal((await visitor()("POST", "/api/auth/login", { email: user.email, password })).status, 401);
    }

    // No unchecked emails while Google is on.
    const form = { name: "X", email: "fake.person@gmail.com", password: "blue kite 42" };
    assert.equal((await visitor()("POST", "/api/auth/signup", form)).status, 403);

    // Someone signed up earlier with an address that is not theirs.
    config.googleClientId = "";
    const squatter = visitor();
    await squatter("POST", "/api/auth/signup", { ...form, email: "victim.one@gmail.com" });
    config.googleClientId = "our-site";
    const owner = visitor();
    assert.equal((await enter(owner, { sub: "g2", email: "victim.one@gmail.com" })).status, 204);
    assert.equal((await squatter("GET", "/api/session")).data.user, null);
    assert.equal((await squatter("POST", "/api/auth/login", { ...form, email: "victim.one@gmail.com" })).status, 401);

    assert.equal((await owner("DELETE", "/api/me", { email: "wrong@gmail.com" })).status, 400);
    assert.equal((await owner("DELETE", "/api/me", { email: "victim.one@gmail.com" })).status, 204);
  } finally {
    config.googleClientId = "";
    google.client.getFederatedSignonCertsAsync = original;
  }
});

test("repeated wrong passwords are stopped", async () => {
  const call = visitor();
  for (let i = 0; i < 10; i++) {
    assert.equal((await call("POST", "/api/auth/login", { email: "x@example.com", password: "guess" })).status, 401);
  }
  assert.equal((await call("POST", "/api/auth/login", { email: "x@example.com", password: "guess" })).status, 429);
});

test("a member's picture is stored, private, and uses the chosen options", async () => {
  const call = await member();
  const res = await make(call, { style: "ink", ratio: "16:9", seed: 42 });
  assert.equal(res.status, 201);
  const { image, quota } = res.data;
  assert.equal(image.prompt, "a red kite");
  assert.equal(quota.left, 4);

  assert.equal(asked[0].key, "Bearer sk_test");
  assert.match(decodeURIComponent(asked[0].url.pathname), /^\/image\/a red kite, black ink/);
  assert.equal(asked[0].url.searchParams.get("width"), "1344");
  assert.equal(asked[0].url.searchParams.get("seed"), "42");

  const file = await call("GET", image.src);
  assert.deepEqual(file.bytes, JPEG);
  assert.equal(file.headers.get("content-type"), "image/jpeg");
  const download = await call("GET", `${image.src}?download`);
  assert.match(download.headers.get("content-disposition"), /^attachment; filename="picture-.+\.jpg"$/);

  const other = await member("Other");
  assert.equal((await other("GET", `/api/images/${image.id}`)).status, 404);
  assert.equal((await other("GET", image.src)).status, 404);
  assert.equal((await other("DELETE", `/api/images/${image.id}`)).status, 404);
});

test("prompts with URL characters reach the image service intact", async () => {
  const prompt = "50% off? a/b #1 & ../tea — चाय";
  await make(await member(), { prompt });
  assert.equal(decodeURIComponent(asked[0].url.pathname), `/image/${prompt}`);
});

test("rejects bad picture requests without using up the day's count", async () => {
  const call = await member();
  for (const bad of [{ prompt: " " }, { prompt: "x".repeat(1001) }, { style: "nope" }, { ratio: "2:1" }, { seed: 1.5 }, { seed: -1 }]) {
    assert.equal((await make(call, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call("GET", "/api/session")).data.quota.left, 5);
  assert.equal(asked.length, 0);
});

test("the daily limit holds under parallel requests", async () => {
  const call = await member();
  const results = await Promise.all(Array.from({ length: 9 }, () => make(call)));
  assert.equal(results.filter((r) => r.status === 201).length, 5);
  assert.equal(results.filter((r) => r.status === 429).length, 4);
});

test("a failed picture is given back", async () => {
  const call = await member();
  answer = (res) => res.writeHead(400).end();
  const refused = await make(call);
  assert.equal(refused.status, 422);
  assert.equal(refused.data.code, "rejected");
  answer = (res) => res.end("<html>not a picture, sorry</html>");
  assert.equal((await make(call)).status, 502);
  assert.equal((await call("GET", "/api/session")).data.quota.left, 5);
  assert.equal((await call("GET", "/api/images")).data.images.length, 0);
});

test("a busy image service is tried again", async () => {
  let tries = 0;
  answer = (res) => (++tries === 1 ? res.writeHead(429, { "retry-after": "1" }).end() : res.end(JPEG));
  assert.equal((await make(await member())).status, 201);
  assert.equal(tries, 2);
});

test("a long wait is handed to the browser, and the picture given back", async () => {
  const call = await member();
  answer = (res) => res.writeHead(429, { "retry-after": "22" }).end();
  const res = await make(call);
  assert.deepEqual([res.status, res.data.code, res.headers.get("retry-after")], [503, "busy", "22"]);
  assert.equal(asked.length, 1);
  assert.equal((await call("GET", "/api/session")).data.quota.left, 5);
});

test("guests get a picture without an account, and their own limit", async () => {
  const guest = visitor();
  const { data } = await make(guest);
  assert.equal(data.image.src, `data:image/jpeg;base64,${JPEG.toString("base64")}`);
  assert.equal(data.image.id, null);
  assert.equal((await make(guest)).status, 201);
  const third = await make(guest);
  assert.equal(third.status, 429);
  assert.equal(third.data.code, "quota");
  assert.equal((await guest("GET", "/api/images")).status, 401);
});

test("publish, explore, like, search and unpublish", async () => {
  const owner = await member("Owner");
  const fan = await member("Fan");
  const guest = visitor();
  const { image } = (await make(owner, { prompt: "zebra 100% stripes" })).data;
  const find = async (call, q) => (await call("GET", `/api/explore?q=${encodeURIComponent(q)}`)).data.images;

  assert.equal((await find(guest, "zebra")).length, 0);
  await owner("PATCH", `/api/images/${image.id}`, { isPublic: true });
  assert.equal((await find(guest, "zebra"))[0].author, "Owner");
  assert.equal((await find(guest, "100%")).length, 1);
  assert.equal((await find(guest, "z%a")).length, 0); // % is not a wildcard
  assert.equal("email" in (await find(guest, "zebra"))[0], false);

  const liked = await fan("PUT", `/api/images/${image.id}/like`);
  await fan("PUT", `/api/images/${image.id}/like`);
  assert.deepEqual([liked.data.image.likes, liked.data.image.liked], [1, true]);
  assert.equal((await fan("GET", "/api/images?filter=liked")).data.images.length, 1);
  assert.equal((await fan("PATCH", `/api/images/${image.id}`, { isPublic: false })).status, 403);
  assert.equal((await fan("DELETE", `/api/images/${image.id}`)).status, 403);

  await owner("PATCH", `/api/images/${image.id}`, { isPublic: false });
  assert.equal((await guest("GET", image.src)).status, 404);
  assert.equal((await fan("GET", "/api/images?filter=liked")).data.images.length, 0);
});

test("most liked puts liked pictures first, also in a search", async () => {
  const owner = await member();
  const ids = [];
  for (const prompt of ["heron one", "heron two"]) {
    const { image } = (await make(owner, { prompt })).data;
    await owner("PATCH", `/api/images/${image.id}`, { isPublic: true });
    ids.push(image.id);
  }
  await owner("PUT", `/api/images/${ids[0]}/like`);
  const order = async (sort) => (await owner("GET", `/api/explore?q=heron&sort=${sort}`)).data.images.map((i) => i.id);
  assert.deepEqual(await order("top"), ids);
  assert.deepEqual(await order("new"), ids.toReversed());
});

test("three reports take a picture out of the gallery", async () => {
  const owner = await member();
  const { image } = (await make(owner)).data;
  await owner("PATCH", `/api/images/${image.id}`, { isPublic: true });
  assert.equal((await owner("POST", `/api/images/${image.id}/report`, { reason: "x" })).status, 400);
  const first = await member();
  await first("POST", `/api/images/${image.id}/report`, { reason: "x" });
  await first("POST", `/api/images/${image.id}/report`, { reason: "again" });
  await (await member())("POST", `/api/images/${image.id}/report`, { reason: "x" });
  const guest = visitor();
  assert.equal((await guest("GET", `/api/images/${image.id}`)).status, 200);
  await (await member())("POST", `/api/images/${image.id}/report`, { reason: "x" });
  assert.equal((await guest("GET", `/api/images/${image.id}`)).status, 404);
  assert.equal((await owner("GET", `/api/images/${image.id}`)).status, 200);
});

test("shared pages carry an escaped preview; private ones say nothing", async () => {
  const owner = await member('<b>"Eve"');
  const { image } = (await make(owner, { prompt: 'cat"><script>alert(1)</script>' })).data;
  const guest = visitor();
  assert.doesNotMatch((await guest("GET", `/image/${image.id}`)).bytes.toString(), /og:image/);
  await owner("PATCH", `/api/images/${image.id}`, { isPublic: true });
  const html = (await guest("GET", `/image/${image.id}`)).bytes.toString();
  assert.match(html, /og:image/);
  assert.doesNotMatch(html, /<script>alert/);
});

test("changing the password signs out other devices", async () => {
  const phone = await member();
  const laptop = visitor();
  await laptop("POST", "/api/auth/login", { email: phone.email, password: "correct horse 1" });
  assert.equal((await phone("POST", "/api/me/password", { password: "nope", newPassword: "battery staple 2" })).status, 400);
  assert.equal((await phone("POST", "/api/me/password", { password: "correct horse 1", newPassword: "battery staple 2" })).status, 204);
  assert.equal((await laptop("GET", "/api/session")).data.user, null);
  assert.equal((await phone("GET", "/api/session")).data.user.email, phone.email);
});

test("deleting an account deletes its pictures", async () => {
  const owner = await member();
  const { image } = (await make(owner)).data;
  await owner("PATCH", `/api/images/${image.id}`, { isPublic: true });
  assert.equal((await owner("DELETE", "/api/me", { password: "correct horse 1" })).status, 204);
  assert.equal((await visitor()("GET", image.src)).status, 404);
  assert.equal((await owner("POST", "/api/auth/login", { email: owner.email, password: "correct horse 1" })).status, 401);
});

test("requests from another website are refused", async () => {
  const call = await member();
  const res = await call("POST", "/api/auth/logout", {}, { "sec-fetch-site": "cross-site" });
  assert.equal(res.status, 403);
  assert.ok((await call("GET", "/api/session")).data.user);
});

test("unknown pages and broken JSON get proper errors", async () => {
  const call = visitor();
  assert.equal((await call("GET", "/nope")).status, 404);
  assert.equal((await call("GET", "/api/nope")).status, 404);
  assert.equal((await call("GET", "/studio")).status, 200);
  const res = await fetch(`${origin}/api/images`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(res.status, 400);
});

// Keep this one last: afterwards the key rests for ten minutes.
test("an empty balance falls back to the keyless service", async () => {
  const call = await member();
  assert.equal((await call("GET", "/api/session")).data.parallel, 4);
  answer = (res) => (asked.at(-1).key ? res.writeHead(402).end('{"error":{"code":"PAYMENT_REQUIRED"}}') : res.end(JPEG));
  assert.equal((await make(call)).status, 201);
  assert.deepEqual(asked.map((a) => a.key), ["Bearer sk_test", undefined]);
  assert.match(asked[1].url.pathname, /^\/prompt\//);
  await make(call);
  assert.equal(asked.length, 3); // the key is not tried again straight away
  assert.equal((await call("GET", "/api/session")).data.parallel, 1);

  answer = (res) => res.writeHead(402, { "retry-after": "22" }).end('{"error":{"code":"FREE_LIMIT"}}');
  const busy = await make(call);
  assert.deepEqual([busy.status, busy.data.code, busy.headers.get("retry-after")], [503, "busy", "22"]);
});
