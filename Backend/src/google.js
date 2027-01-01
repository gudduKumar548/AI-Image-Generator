const { OAuth2Client } = require("google-auth-library");
const { config } = require("./config");
const { HttpError } = require("./errors");

const client = new OAuth2Client();

// Checks the signed answer of the "Continue with Google" button: signature,
// expiry, issuer, and that it was made for this site.
async function readCredential(credential) {
  let claims;
  try {
    const ticket = await client.verifyIdToken({ idToken: String(credential), audience: config.googleClientId });
    claims = ticket.getPayload();
  } catch (error) {
    console.error("Google login refused:", error.message.slice(0, 120));
    throw new HttpError(401, "Google login did not work. Try again.");
  }
  if (!claims.email || !claims.email_verified) throw new HttpError(401, "Google has not confirmed the email of this account.");
  const email = claims.email.toLowerCase();
  return {
    googleId: claims.sub,
    email,
    name: [...(claims.name || email.split("@")[0]).trim()].slice(0, 40).join("") || "Member",
    // Only then does Google itself run the mailbox, so the address cannot have
    // passed to somebody else since.
    ownsMailbox: email.endsWith("@gmail.com") || Boolean(claims.hd),
  };
}

module.exports = { readCredential, client };
