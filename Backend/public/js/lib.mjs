// ---- HTML -----------------------------------------------------------------
class Safe extends String {}

const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fill = (value) => {
  if (value === null || value === undefined || value === false) return "";
  if (Array.isArray(value)) return value.map(fill).join("");
  return value instanceof Safe ? value : escape(value);
};

// Every value placed in the template is escaped, unless it came from html`` too.
export const html = (strings, ...values) =>
  new Safe(strings.reduce((out, part, i) => out + fill(values[i - 1]) + part));

const icons = {
  spark: "M12 3l1.900 5.600L19.500 10.500l-5.600 1.900L12 18l-1.900-5.600L4.500 10.500l5.600-1.900zM19 16v5M16.500 18.500h5",
  heart: "M12 20s-7.500-4.600-7.500-10A4.300 4.300 0 0 1 12 7.300 4.300 4.300 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10z",
  download: "M12 4v11m0 0l-4.500-4.500M12 15l4.500-4.500M5 20h14",
  dice: "M5 5h14v14H5zM9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400",
  moon: "M20 14.500A8 8 0 1 1 9.500 4a6.500 6.500 0 0 0 10.500 10.500z",
  close: "M6 6l12 12M18 6L6 18",
  link: "M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700L12 17",
  trash: "M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  lock: "M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  eye: "M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  eyeOff: "M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM4 20L20 4",
  flag: "M6 21V4h11l-2 4 2 4H6",
};
export const icon = (name) =>
  html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`;

// ---- Server ---------------------------------------------------------------
export class ApiError extends Error {
  constructor(message, status, code, retryAfter) {
    super(message);
    this.retryAfter = retryAfter;
    this.status = status;
    this.code = code;
  }
}

export async function api(method, url, body) {
  let response;
  try {
    response = await fetch(`/api${url}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("No connection. Check your internet and try again.", 0);
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new ApiError(data?.error || "The server had a problem. Try again.", response.status, data?.code, Number(response.headers.get("Retry-After")));
  }
  return data;
}

// Who is logged in, today's count, and the lists of styles and shapes.
export const session = {};
export async function loadSession() {
  Object.assign(session, await api("GET", "/session"));
}

// ---- Navigation -----------------------------------------------------------
export function go(path, { replace = false } = {}) {
  history[replace ? "replaceState" : "pushState"](null, "", path);
  dispatchEvent(new Event("navigate"));
}

export const loginPath = (page = "login") =>
  `/${page}?next=${encodeURIComponent(location.pathname + location.search)}`;

// ---- Small pieces of interface ---------------------------------------------
export function toast(message, kind = "info") {
  const note = document.createElement("p");
  note.className = `toast ${kind}`;
  note.textContent = message;
  document.getElementById("toasts").append(note);
  setTimeout(() => note.remove(), 5000);
}

export function showError(error) {
  if (error.code === "login_required") return go(loginPath());
  if (error.code === "confirm_email") go(loginPath("confirm"));
  if (!(error instanceof ApiError)) console.error(error);
  toast(error instanceof ApiError ? error.message : "Something went wrong. Reload the page.", "bad");
}

// Opens a dialog and resolves with its form's data, or null if it was closed.
export function ask(content, className = "") {
  const dialog = document.createElement("dialog");
  dialog.className = className;
  dialog.innerHTML = html`<form method="dialog">
    <button class="icon-button dialog-close" value="" aria-label="Close" formnovalidate>${icon("close")}</button>
    ${content}
  </form>`;
  document.body.append(dialog);
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close(""));
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      const data = dialog.returnValue ? Object.fromEntries(new FormData(dialog.firstElementChild)) : null;
      dialog.remove();
      resolve(data);
    });
  });
}

export async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast("Your browser blocked copying.", "bad");
  }
}

// Runs a form's request with its button off, and shows an error inside the form.
export function onSubmit(form, work) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("[type=submit], button:not([type])");
    const problem = form.querySelector(".problem");
    problem.textContent = "";
    button.disabled = true;
    try {
      await work(Object.fromEntries(new FormData(form)));
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
      problem.textContent = error instanceof ApiError ? error.message : "Something went wrong. Reload the page.";
    } finally {
      button.disabled = false;
    }
  });
}

// ---- Picture grid -----------------------------------------------------------
export const shapeOf = (image) => image.width / image.height;
export const styleName = (id) => session.styles.find((s) => s.id === id)?.name ?? id;

const likeButton = (image) => html`<button class="icon-button like" data-like="${image.id}"
  aria-pressed="${image.liked}" aria-label="Like this picture">${icon("heart")}<span>${image.likes || ""}</span></button>`;

const card = (image) => html`<li class="card" style="--shape:${shapeOf(image)}" data-id="${image.id}">
  <a href="/image/${image.id}"><img src="${image.src}" alt="${image.prompt}" loading="lazy"></a>
  <div class="card-bar">
    <p>${image.mine ? (image.isPublic ? "Public" : "Private") : image.author}</p>
    ${likeButton(image)}
    <a class="icon-button" href="${image.src}?download" download aria-label="Download">${icon("download")}</a>
  </div>
</li>`;

// Fills root with pictures from load(offset), page by page.
export async function pictureGrid(root, load, empty) {
  root.innerHTML = html`<ul class="grid" aria-busy="true">
    ${[1.3, 0.75, 1, 1.75, 1, 0.75].map((shape) => html`<li class="card ghost" style="--shape:${shape}"></li>`)}
  </ul>`;
  let offset = 0;
  const list = document.createElement("ul");
  list.className = "grid";
  const more = document.createElement("button");
  more.className = "button more";
  more.textContent = "Show more";

  const next = async () => {
    more.disabled = true;
    try {
      const page = await load(offset);
      if (offset === 0) {
        if (!page.images.length) return void (root.innerHTML = empty);
        root.replaceChildren(list, more);
      }
      list.insertAdjacentHTML("beforeend", page.images.map(card).join(""));
      offset = page.nextOffset;
      more.hidden = offset === null;
    } catch (error) {
      if (offset) return showError(error);
      root.innerHTML = html`<div class="empty"><p>${error.message}</p><button class="button">Try again</button></div>`;
      root.querySelector("button").onclick = () => pictureGrid(root, load, empty);
    } finally {
      more.disabled = false;
    }
  };
  more.onclick = next;
  await next();
}

export async function toggleLike(button) {
  if (!session.user) return go(loginPath());
  const on = button.getAttribute("aria-pressed") === "true";
  try {
    const { image } = await api(on ? "DELETE" : "PUT", `/images/${button.dataset.like}/like`);
    button.setAttribute("aria-pressed", image.liked);
    button.querySelector("span").textContent = image.likes || "";
  } catch (error) {
    showError(error);
  }
}
