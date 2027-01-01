import { go, html, icon, api, loadSession, loginPath, session, showError, toggleLike } from "./lib.mjs";
import { home } from "./home.mjs";
import { studio } from "./studio.mjs";
import { explore, library, picture } from "./pictures.mjs";
import { confirm, forgot, login, settings, signup } from "./account.mjs";

const main = document.getElementById("main");
const header = document.getElementById("header");

const routes = [
  { path: /^\/$/, title: "", page: home },
  { path: /^\/studio$/, title: "Studio", page: studio },
  { path: /^\/explore$/, title: "Explore", page: explore },
  { path: /^\/library$/, title: "Library", page: library, member: true },
  { path: /^\/image\/([\w-]+)$/, title: "Picture", page: picture },
  { path: /^\/login$/, title: "Log in", page: login },
  { path: /^\/forgot$/, title: "Forgot password", page: forgot },
  { path: /^\/confirm$/, title: "Confirm your email", page: confirm, member: true },
  { path: /^\/signup$/, title: "Create account", page: signup },
  { path: /^\/settings$/, title: "Settings", page: settings, member: true },
];

const notFound = (root) => {
  root.innerHTML = html`<section class="narrow empty">
    <h1>This page is blank</h1>
    <p>The address may be mistyped, or the page was removed.</p>
    <a class="button primary" href="/studio">Make a picture</a>
  </section>`;
};

const isDark = () => {
  const { theme } = document.documentElement.dataset;
  return theme ? theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};

function drawHeader() {
  const link = (path, name) =>
    html`<a href="${path}" aria-current="${location.pathname === path ? "page" : "false"}">${name}</a>`;
  header.innerHTML = html`
    <a class="brand" href="/"><img src="/favicon.svg" alt="" width="30" height="30"><span>AI Image Generator</span></a>
    <nav aria-label="Main">
      ${link("/studio", "Studio")} ${link("/explore", "Explore")} ${session.user && link("/library", "Library")}
    </nav>
    <div class="header-end">
      <button class="icon-button" data-theme-switch aria-label="Use ${isDark() ? "light" : "dark"} theme">${icon(isDark() ? "sun" : "moon")}</button>
      ${session.user
        ? html`<details class="menu">
            <summary aria-label="Account menu"><span class="avatar">${[...session.user.name][0].toUpperCase()}</span></summary>
            <div>
              <p><strong>${session.user.name}</strong><br>${session.user.email}</p>
              <a href="/settings">Settings</a>
              <button data-logout>Log out</button>
            </div>
          </details>`
        : session.accounts && html`<a class="button quiet" href="/login">Log in</a><a class="button primary wide-only" href="/signup">Create account</a>`}
    </div>`;
}

document.getElementById("footer").innerHTML = html`
  <p>AI Image Generator</p>
  <nav aria-label="Footer">
    <a href="/studio">Studio</a><a href="/explore">Explore</a>
    <a href="https://github.com/gudduKumar548/AI-Image-Generator">Source code</a>
    <a href="https://pollinations.ai">Images by Pollinations</a>
  </nav>`;

let leave; // what the current page wants done before it goes away

async function show() {
  leave?.();
  leave = undefined;
  const match = routes.map((route) => ({ route, found: location.pathname.match(route.path) })).find((r) => r.found);
  const route = match?.route;
  if (route?.member && !session.user) return go(loginPath(), { replace: true });

  document.title = route ? (route.title ? `${route.title} · AI Image Generator` : "AI Image Generator") : "Not found · AI Image Generator";
  document.body.classList.toggle("at-home", route?.page === home);
  drawHeader();
  // A fresh element per page: a slow answer for an old page cannot overwrite it.
  const root = document.createElement("div");
  main.replaceChildren(root);
  scrollTo(0, 0);
  try {
    leave = await (route ? route.page(root, ...match.found.slice(1)) : notFound(root));
  } catch (error) {
    showError(error);
  }
}

addEventListener("popstate", show);
addEventListener("navigate", () => {
  show();
  main.focus({ preventScroll: true });
});
addEventListener("session", drawHeader);

document.addEventListener("click", async (event) => {
  const openMenu = document.querySelector(".menu[open]");
  if (openMenu && !openMenu.contains(event.target)) openMenu.open = false;

  const like = event.target.closest("[data-like]");
  if (like) return toggleLike(like);

  if (event.target.closest("[data-theme-switch]")) {
    const theme = isDark() ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("theme", theme);
    } catch {
      // Storage is blocked: the choice lasts until the page is reloaded.
    }
    return drawHeader();
  }

  if (event.target.closest("[data-logout]")) {
    try {
      await api("POST", "/auth/logout");
      location.assign("/"); // a full reload clears everything held in memory
    } catch (error) {
      showError(error);
    }
    return;
  }

  const link = event.target.closest("a");
  const plain = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
  if (!link || !plain || link.target || link.hasAttribute("download") || link.origin !== location.origin || link.hash) return;
  event.preventDefault();
  go(link.pathname + link.search);
});

try {
  await loadSession();
  await show();
} catch (error) {
  main.innerHTML = html`<section class="narrow empty"><h1>The site could not start</h1><p>${error.message}</p>
    <button class="button primary">Reload</button></section>`;
  main.querySelector("button").onclick = () => location.reload();
}
