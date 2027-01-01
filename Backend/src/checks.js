const dns = require("dns").promises;
const { HttpError } = require("./errors");

const common = new Set(
  `password password1 password12 password123 passw0rd p@ssw0rd qwerty123 qwerty1234 qwertyuiop1 abc12345 abcd1234 abc123456
   a1234567 a12345678 a123456789 1q2w3e4r 1qaz2wsx iloveyou1 welcome1 welcome123 admin123 admin1234 letmein1 india123 test1234`.split(/\s+/),
);

function checkPassword(value, email = "") {
  const password = typeof value === "string" ? value : "";
  const fail = (message) => {
    throw new HttpError(400, message);
  };
  if (password.length < 8 || password.length > 200) fail("Use a password of at least 8 characters.");
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) fail("Use at least one letter and one number in the password.");
  const lower = password.toLowerCase();
  if (common.has(lower) || new Set(lower).size < 5) fail("That password is too easy to guess. Choose another.");
  const name = email.split("@")[0];
  if (name.length >= 4 && lower.includes(name)) fail("Do not use your email in the password.");
  return password;
}

// Whether the part after the @ can receive mail. Unsure counts as yes: a slow
// name server must not lock people out.
async function receivesMail(domain) {
  const missing = (error) => ["ENOTFOUND", "ENODATA"].includes(error.code);
  const lookup = async () => {
    try {
      // A single empty entry is how a domain says "no mail here".
      return (await dns.resolveMx(domain)).some((mx) => mx.exchange && mx.exchange !== ".");
    } catch (error) {
      if (!missing(error)) return true;
    }
    try {
      return (await dns.resolve4(domain)).length > 0;
    } catch (error) {
      return !missing(error);
    }
  };
  let timer;
  const giveUp = new Promise((resolve) => (timer = setTimeout(resolve, 3000, true)));
  const answer = await Promise.race([lookup(), giveUp]);
  clearTimeout(timer);
  return answer;
}

async function checkEmail(value, { lookup = true } = {}) {
  const email = (typeof value === "string" ? value : "").trim().toLowerCase();
  const parts = email.match(/^([a-z0-9.!#$%&'*+/=?^_`{|}~-]+)@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})$/);
  if (!parts || email.length > 254 || parts[1].length > 64) throw new HttpError(400, "Enter a valid email address.");
  const [, name, domain] = parts;
  // Gmail's own rule for the names it gives out.
  if (domain === "gmail.com" && !/^[a-z0-9.]{6,}$/.test(name.split("+")[0])) {
    throw new HttpError(400, "That Gmail address cannot exist. Check the spelling.");
  }
  if (lookup && !(await receivesMail(domain))) {
    throw new HttpError(400, `${domain} does not receive email. Check the spelling.`);
  }
  return email;
}

module.exports = { checkPassword, checkEmail, receivesMail };
