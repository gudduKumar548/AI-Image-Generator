const { config } = require("./config");
const { HttpError } = require("./errors");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// After the key is refused (usually an empty balance) the keyless endpoint is
// used for a while, so the site slows down instead of stopping.
const KEY_REST_MS = 10 * 60 * 1000;
let keyRestsUntil = 0;
const activeKey = () => (Date.now() < keyRestsUntil ? "" : config.image.key);

function requestFor({ prompt, width, height, seed }, key) {
  const { model, safe, base } = config.image;
  const params = new URLSearchParams({ model, width, height, seed });
  const headers = {};
  let url;
  if (key) {
    url = `${base || "https://gen.pollinations.ai"}/image/`;
    headers.Authorization = `Bearer ${key}`;
    if (safe) params.set("safe", safe);
  } else {
    url = `${base || "https://image.pollinations.ai"}/prompt/`;
    params.set("nologo", "true");
    params.set("private", "true");
    params.set("safe", "true");
  }
  return { url: `${url}${encodeURIComponent(prompt)}?${params}`, headers };
}

// The type is read from the bytes: a provider's error page must never be
// stored, or served from our own domain, as if it were a picture.
function imageType(bytes) {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function explain(status, code, retryAfter) {
  // Without a key, Pollinations allows one picture per 45 seconds and network,
  // and says so with a 402. With a key, 402 means the balance is used up.
  if (status === 429 || code === "FREE_LIMIT") {
    const error = new HttpError(503, "The image service is busy. Try again in a minute.", "busy");
    error.retryAfter = Math.min(Math.max(retryAfter || 15, 1), 120);
    return error;
  }
  if (status === 401 || status === 402 || status === 403) {
    return new HttpError(503, "The image service refused this site's request. The site owner needs to check its API key or balance.", "provider_refused");
  }
  if (status === 400 || status === 422) {
    return new HttpError(422, "The image service did not accept this prompt. Change the wording and try again.", "rejected");
  }
  return new HttpError(502, "The image service had a problem. Try again.", "provider_error");
}

async function generate(options) {
  let key = activeKey();
  const deadline = Date.now() + config.image.timeoutMs;
  const signal = AbortSignal.timeout(config.image.timeoutMs);

  try {
    for (let attempt = 1; ; attempt++) {
      const { url, headers } = requestFor(options, key);
      const response = await fetch(url, { headers, signal });
      if (response.ok) {
        const bytes = Buffer.from(await response.arrayBuffer());
        const mime = imageType(bytes);
        if (!mime) throw new HttpError(502, "The image service sent something that is not a picture. Try again.", "provider_error");
        return { bytes, mime };
      }
      const code = (await response.json().catch(() => null))?.error?.code;
      console.error(`Image service answered ${response.status} ${code ?? ""} (try ${attempt})`);

      if (key && [401, 402, 403].includes(response.status)) {
        keyRestsUntil = Date.now() + KEY_REST_MS;
        key = "";
        continue;
      }

      // Short pauses are waited out here. Longer ones go back to the browser,
      // which shows a countdown instead of holding the connection open.
      const retryAfter = Number(response.headers.get("retry-after"));
      const pause = (retryAfter || 2 * attempt) * 1000;
      const temporary = [429, 502, 503].includes(response.status);
      if (!temporary || attempt === 3 || pause > 5000 || Date.now() + pause > deadline - 10_000) {
        throw explain(response.status, code, retryAfter);
      }
      await wait(pause);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.name === "TimeoutError") {
      throw new HttpError(504, "The image took too long. Try again.", "timeout");
    }
    console.error("Image service unreachable:", error.cause?.code || error.message);
    throw new HttpError(502, "The image service could not be reached. Try again in a minute.", "unreachable");
  }
}

module.exports = { generate, activeKey };
