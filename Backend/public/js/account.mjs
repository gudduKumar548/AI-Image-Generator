import { api, ask, go, html, loadSession, onSubmit, session, showError, toast } from "./lib.mjs";

// Only ever a page of this site, whatever the address says.
function nextPage() {
  const next = new URL(new URLSearchParams(location.search).get("next") || "/studio", location.origin);
  return next.origin === location.origin ? next.pathname + next.search : "/studio";
}

const field = (label, name, type, attributes) => html`<div class="field">
  <label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" ${attributes}></div>`;

function entry(root, { title, intro, fields, button, url, other }) {
  if (session.user) return go(nextPage(), { replace: true });
  root.innerHTML = html`<section class="entry"><div>
    <h1>${title}</h1><p>${intro}</p>
    <form>${fields}<p class="problem" role="alert"></p><button class="button primary big">${button}</button></form>
    <p class="hint">${other}</p>
  </div></section>`;
  if (!session.accounts) {
    root.querySelector("form").outerHTML = html`<p class="problem">Accounts are not set up on this site yet. You can still <a href="/studio">make pictures as a guest</a>.</p>`;
    return;
  }
  onSubmit(root.querySelector("form"), async (data) => {
    const answer = await api("POST", url, data);
    if (answer?.id) return askCode(root, { id: answer.id, data, url, next: nextPage() });
    await enter(nextPage());
  });
}

async function enter(next) {
  await loadSession();
  go(next, { replace: true });
}

// The second step of signing up and of resetting a password.
function askCode(root, { id, data, url, next }) {
  const reset = url === "/auth/forgot";
  root.innerHTML = html`<section class="entry"><div>
    <h1>Check your email</h1>
    <p>${reset ? html`If <strong>${data.email}</strong> has an account, a 6-digit code is on its way.`
      : html`We sent a 6-digit code to <strong>${data.email}</strong>.`} Look in spam too. It works for 15 minutes.</p>
    <form>${field("Code", "code", "text", html`inputmode="numeric" autocomplete="one-time-code" required pattern="\\s*(\\d\\s*){6}" title="6 digits" maxlength="12"`)}
      ${reset && newPassword("New password")}
      <p class="problem" role="alert"></p><button class="button primary big">${reset ? "Set new password" : "Create account"}</button></form>
    <p class="hint"><button class="button quiet small" data-again>Send a new code</button></p>
  </div></section>`;
  const form = root.querySelector("form");
  form.code.focus();
  onSubmit(form, async (entered) => {
    await api("POST", reset ? "/auth/reset" : "/auth/verify", { ...entered, id });
    await enter(next);
  });
  const again = root.querySelector("[data-again]");
  again.onclick = async () => {
    again.disabled = true;
    try {
      ({ id } = await api("POST", url, data));
      toast("New code sent. The old one no longer counts here.");
    } catch (error) {
      showError(error);
    } finally {
      again.disabled = false;
    }
  };
}

const newPassword = (label) => field(label, "password", "password",
  html`autocomplete="new-password" required minlength="8" maxlength="200" placeholder="8 or more, with a letter and a number"`);

const email = field("Email", "email", "email", html`autocomplete="email" required maxlength="254"`);

export const login = (root) => entry(root, {
  title: "Log in",
  intro: "Your library is where you left it.",
  fields: html`${email}${field("Password", "password", "password", html`autocomplete="current-password" required`)}`,
  button: "Log in",
  url: "/auth/login",
  other: html`New here? <a href="/signup${location.search}">Create an account</a>${session.mail && html` · <a href="/forgot${location.search}">Forgot password?</a>`}`,
});

export const forgot = (root) => entry(root, {
  title: "Forgot your password?",
  intro: "Enter your email and we will send you a code.",
  fields: email,
  button: "Send code",
  url: "/auth/forgot",
  other: html`Remembered it? <a href="/login${location.search}">Log in</a>`,
});

export const signup = (root) => entry(root, {
  title: "Create your account",
  intro: `Get ${session.limits.member} pictures a day, all saved in a private library.`,
  fields: html`${field("Name", "name", "text", html`autocomplete="name" required maxlength="40"`)}${email}
    ${newPassword("Password")}`,
  button: "Create account",
  url: "/auth/signup",
  other: html`Already have one? <a href="/login${location.search}">Log in</a>`,
});

export function settings(root) {
  root.innerHTML = html`<section class="narrow settings">
    <h1>Settings</h1>
    <form id="name-form"><h2>Name</h2>
      <p class="hint">Shown next to pictures you publish.</p>
      ${field("Name", "name", "text", html`value="${session.user.name}" autocomplete="name" required maxlength="40"`)}
      <p class="problem" role="alert"></p><button class="button">Save name</button></form>
    <form id="password-form"><h2>Password</h2>
      <p class="hint">Changing it logs you out on your other devices.</p>
      <input type="email" autocomplete="username" value="${session.user.email}" hidden>
      ${field("Current password", "password", "password", html`autocomplete="current-password" required`)}
      ${field("New password", "newPassword", "password", html`autocomplete="new-password" required minlength="8" maxlength="200"`)}
      <p class="problem" role="alert"></p><button class="button">Change password</button></form>
    <div><h2>Delete account</h2>
      <p class="hint">Removes your account, your likes and every picture you made.</p>
      <button class="button danger" id="delete-account">Delete account</button></div>
  </section>`;

  onSubmit(root.querySelector("#name-form"), async (data) => {
    session.user = (await api("PATCH", "/me", data)).user;
    dispatchEvent(new Event("session"));
    toast("Name saved");
  });
  const passwordForm = root.querySelector("#password-form");
  onSubmit(passwordForm, async (data) => {
    await api("POST", "/me/password", data);
    passwordForm.reset();
    toast("Password changed");
  });
  root.querySelector("#delete-account").onclick = async () => {
    const data = await ask(html`<h2>Delete your account?</h2><p>Your pictures cannot be brought back.</p>
      ${field("Your password", "password", "password", html`autocomplete="current-password" required`)}
      <div class="row"><button class="button danger-fill" value="yes">Delete everything</button></div>`);
    if (!data) return;
    try {
      await api("DELETE", "/me", data);
      location.assign("/");
    } catch (error) {
      showError(error);
    }
  };
}
