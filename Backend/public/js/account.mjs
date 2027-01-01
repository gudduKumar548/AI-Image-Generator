import { api, ask, go, html, icon, loadSession, onSubmit, session, showError, toast } from "./lib.mjs";

// Only ever a page of this site, whatever the address says.
function nextPage() {
  const next = new URL(new URLSearchParams(location.search).get("next") || "/studio", location.origin);
  return next.origin === location.origin ? next.pathname + next.search : "/studio";
}

const field = (label, name, type, attributes) => html`<div class="field">
  <label for="${name}">${label}</label><div class="input"><input id="${name}" name="${name}" type="${type}" ${attributes}>
  ${type === "password" && html`<button type="button" class="icon-button" data-reveal aria-label="Show password">${icon("eye")}</button>`}</div></div>`;

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-reveal]");
  if (!button) return;
  const input = button.previousElementSibling;
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  button.setAttribute("aria-label", show ? "Hide password" : "Show password");
  button.innerHTML = icon(show ? "eyeOff" : "eye");
});

// ---- Google button ----------------------------------------------------------
let googleReady;
function loadGoogle() {
  googleReady ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.onload = () => {
      window.google.accounts.id.initialize({
        client_id: session.googleClientId,
        callback: async ({ credential }) => {
          const next = nextPage();
          try {
            await api("POST", "/auth/google", { credential });
            await enter(next);
          } catch (error) {
            showError(error);
          }
        },
      });
      resolve();
    };
    script.onerror = () => {
      script.remove();
      googleReady = undefined;
      reject();
    };
    document.head.append(script);
  });
  return googleReady;
}

async function googleButton(holder) {
  try {
    await loadGoogle();
    window.google.accounts.id.renderButton(holder, {
      theme: "outline", size: "large", text: "continue_with", width: Math.min(400, holder.clientWidth),
    });
  } catch {
    holder.textContent = "The Google button could not load. Turn off your ad blocker for this page and reload.";
  }
}

function entry(root, { title, intro, fields, button, url, other, password = true }) {
  if (session.user) return go(nextPage(), { replace: true });
  const google = session.googleClientId && url !== "/auth/forgot";
  root.innerHTML = html`<section class="entry"><div>
    <h1>${title}</h1><p>${intro}</p>
    ${google && html`<div class="google"></div>${password && html`<p class="or">or with your email</p>`}`}
    ${password && html`<form>${fields}<p class="problem" role="alert"></p><button class="button primary big">${button}</button></form>`}
    <p class="hint">${other}</p>
  </div></section>`;
  if (!session.accounts) {
    root.querySelector(".entry form").outerHTML = html`<p class="problem">Accounts are not set up on this site yet. You can still <a href="/studio">make pictures as a guest</a>.</p>`;
    return;
  }
  if (google) googleButton(root.querySelector(".google"));
  if (!password) return;
  onSubmit(root.querySelector("form"), async (data) => {
    const next = nextPage();
    const answer = await api("POST", url, data);
    if (url === "/auth/forgot") {
      return askCode(root, {
        id: answer.id,
        email: data.email,
        extra: newPassword("New password"),
        button: "Set new password",
        send: () => api("POST", url, data),
        async use(entered) {
          await api("POST", "/auth/reset", entered);
          await enter(next);
        },
      });
    }
    firstCode = answer.codeId;
    await loadSession();
    go(session.user.confirmed ? next : `/confirm?next=${encodeURIComponent(next)}`, { replace: true });
  });
}

async function enter(next) {
  await loadSession();
  go(next, { replace: true });
}

const codeField = () => field("Code", "code", "text",
  html`inputmode="numeric" autocomplete="one-time-code" required pattern="\\s*(\\d\\s*){6}" title="6 digits" maxlength="12"`);

// A page that waits for an emailed code. `send` asks for a code and returns its
// id, `use` hands in what was typed.
function askCode(root, { id, email, extra, button, send, use, skip }) {
  root.innerHTML = html`<section class="entry"><div>
    <h1>Check your email</h1>
    <p>We sent a 6-digit code to <strong>${email}</strong>. Look in spam too. It works for 15 minutes.</p>
    <form>${codeField()}${extra}<p class="problem" role="alert"></p><button class="button primary big">${button}</button></form>
    <div class="row"><button class="button quiet small" data-again>Send a new code</button>
      ${skip && html`<a class="button quiet small" href="${skip}">Skip for now</a>`}</div>
    ${skip && html`<p class="hint">Your account is ready. Until you confirm, you get ${session.limits.guest} pictures a day and cannot publish.</p>`}
  </div></section>`;
  const form = root.querySelector("form");
  form.code.focus();
  onSubmit(form, (entered) => use({ ...entered, id }));
  const again = root.querySelector("[data-again]");
  const renew = async () => {
    again.disabled = true;
    try {
      ({ id } = await send());
      toast("Code sent. Only the newest one works.");
    } catch (error) {
      showError(error);
    } finally {
      again.disabled = false;
    }
  };
  again.onclick = renew;
  if (!id) renew();
}

let firstCode; // the code already sent while signing up

export function confirm(root) {
  const next = nextPage();
  if (session.user.confirmed) return go(next, { replace: true });
  const id = firstCode;
  firstCode = undefined;
  askCode(root, {
    id,
    email: session.user.email,
    button: "Confirm email",
    skip: next,
    send: () => api("POST", "/me/confirm/send"),
    async use(data) {
      await api("POST", "/me/confirm", data);
      await enter(next);
      toast("Email confirmed");
    },
  });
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
  password: session.passwordSignup,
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
    ${!session.user.confirmed && html`<div><h2>Confirm your email</h2><p class="hint">Get ${session.limits.member} pictures a day and publish to Explore.</p>
      <a class="button primary" href="/confirm?next=/settings">Confirm email</a></div>`}
    <form id="name-form"><h2>Name</h2>
      <p class="hint">Shown next to pictures you publish.</p>
      ${field("Name", "name", "text", html`value="${session.user.name}" autocomplete="name" required maxlength="40"`)}
      <p class="problem" role="alert"></p><button class="button">Save name</button></form>
    ${!session.user.hasPassword && html`<div><h2>Login</h2><p class="hint">You log in with Google as ${session.user.email}.</p></div>`}
    ${session.user.hasPassword && html`<form id="password-form"><h2>Password</h2>
      <p class="hint">Changing it logs you out on your other devices.</p>
      <input type="email" autocomplete="username" value="${session.user.email}" hidden>
      ${field("Current password", "password", "password", html`autocomplete="current-password" required`)}
      ${field("New password", "newPassword", "password", html`autocomplete="new-password" required minlength="8" maxlength="200"`)}
      <p class="problem" role="alert"></p><button class="button">Change password</button></form>`}
    <div><h2>Delete account</h2>
      <p class="hint">Removes your account, your likes and every picture you made.</p>
      <button class="button danger" id="delete-account">Delete account</button></div>
  </section>`;

  onSubmit(root.querySelector("#name-form"), async (data) => {
    Object.assign(session.user, (await api("PATCH", "/me", data)).user);
    dispatchEvent(new Event("session"));
    toast("Name saved");
  });
  const passwordForm = root.querySelector("#password-form");
  if (passwordForm) onSubmit(passwordForm, async (data) => {
    await api("POST", "/me/password", data);
    passwordForm.reset();
    toast("Password changed");
  });
  root.querySelector("#delete-account").onclick = async () => {
    const data = await ask(html`<h2>Delete your account?</h2><p>Your pictures cannot be brought back.</p>
      ${session.user.hasPassword
        ? field("Your password", "password", "password", html`autocomplete="current-password" required`)
        : field(`Type ${session.user.email} to confirm`, "email", "email", html`autocomplete="off" required`)}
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
