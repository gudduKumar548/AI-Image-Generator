const nodemailer = require("nodemailer");
const { config } = require("./config");
const { HttpError } = require("./errors");

let transport;

async function sendCode(to, code, purpose) {
  transport ??= nodemailer.createTransport(config.mail.smtp);
  const line = purpose === "signup" ? "Enter this code to finish creating your account:" : "Enter this code to choose a new password:";
  try {
    await transport.sendMail({
      from: { name: "AI Image Generator", address: config.mail.from },
      to,
      subject: `${code} is your AI Image Generator code`,
      text: `${line}\n\n${code}\n\nIt works for 15 minutes. If you did not ask for it, ignore this email.`,
    });
  } catch (error) {
    console.error("Mail not sent:", error.code, error.responseCode ?? "");
    throw new HttpError(503, "The email could not be sent. Try again in a few minutes.", error.code === "EAUTH" ? "mail_login_refused" : "mail_failed");
  }
}

module.exports = { sendCode };
