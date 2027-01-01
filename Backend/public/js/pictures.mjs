import { api, ask, copy, go, html, icon, loginPath, pictureGrid, session, shapeOf, showError, styleName, toast } from "./lib.mjs";
import { openStudio } from "./studio.mjs";

// A page with filters kept in the address, so Back and shared links work.
function browse(root, { title, tabs, tabName, emptyFor, url }) {
  const now = new URLSearchParams(location.search);
  const state = { tab: now.get(tabName) ?? tabs[0][0], style: now.get("style") ?? "", q: now.get("q") ?? "" };

  root.innerHTML = html`<section class="band">
    <h1>${title}</h1>
    <form class="filters" role="search">
      <div class="choices">${tabs.map(([id, name]) => html`<label class="choice">
        <input type="radio" name="tab" value="${id}" ${state.tab === id ? html`checked` : ""}><span>${name}</span></label>`)}</div>
      <select name="style" aria-label="Style"><option value="">Every style</option>
        ${session.styles.map((s) => html`<option value="${s.id}" ${state.style === s.id ? html`selected` : ""}>${s.name}</option>`)}</select>
      <label class="search">${icon("search")}<input type="search" name="q" value="${state.q}" maxlength="100"
        placeholder="Search descriptions" aria-label="Search descriptions"></label>
    </form>
    <div class="list"></div>
  </section>`;

  const form = root.querySelector("form");
  const load = () => {
    const params = new URLSearchParams(Object.entries({ [tabName]: state.tab, style: state.style, q: state.q }).filter(([, v]) => v));
    // A new holder each time: an old search that answers late writes nowhere.
    const holder = document.createElement("div");
    root.querySelector(".list").replaceChildren(holder);
    return pictureGrid(holder, (offset) => api("GET", `${url}?${params}&offset=${offset}`), emptyFor(state));
  };
  let timer;
  const change = () => {
    Object.assign(state, Object.fromEntries(new FormData(form)));
    const params = new URLSearchParams(Object.entries({ [tabName]: state.tab, style: state.style, q: state.q }).filter(([, v]) => v));
    history.replaceState(null, "", `${location.pathname}?${params}`);
    load();
  };
  form.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(change, 250);
  });
  form.addEventListener("submit", (event) => event.preventDefault());
  load();
  return () => clearTimeout(timer);
}

const noMatch = html`<div class="empty"><h2>No match</h2><p>Try another word or a different style.</p></div>`;

export const explore = (root) => browse(root, {
  title: "Explore",
  tabName: "sort",
  tabs: [["new", "Newest"], ["top", "Most liked"]],
  url: "/explore",
  emptyFor: ({ q, style }) => q || style ? noMatch : html`<div class="empty"><h2>No public pictures yet</h2>
    <p>Make one and publish it, and it will be the first here.</p><a class="button primary" href="/studio">Open the studio</a></div>`,
});

export const library = (root) => browse(root, {
  title: "Library",
  tabName: "filter",
  tabs: [["all", "All"], ["public", "Public"], ["liked", "Liked"]],
  url: "/images",
  emptyFor: ({ q, style, tab }) => q || style ? noMatch : {
    all: html`<div class="empty"><h2>Your library is empty</h2><p>Every picture you make is saved here. Only you can see it until you publish it.</p>
      <a class="button primary" href="/studio">Make the first one</a></div>`,
    public: html`<div class="empty"><h2>Nothing published</h2><p>Open one of your pictures and choose Publish to show it in Explore.</p></div>`,
    liked: html`<div class="empty"><h2>No liked pictures</h2><p>Tap the heart on any picture to keep it here.</p>
      <a class="button primary" href="/explore">Explore</a></div>`,
  }[tab],
});

export async function picture(root, id) {
  root.innerHTML = html`<p class="loading-page">Loading…</p>`;
  let image;
  try {
    ({ image } = await api("GET", `/images/${id}`));
  } catch (error) {
    root.innerHTML = html`<section class="narrow empty"><h1>Picture not available</h1><p>${error.message}</p>
      <a class="button primary" href="/explore">Explore others</a></section>`;
    return;
  }

  const draw = () => {
    root.innerHTML = html`<article class="picture">
      <div class="print"><img src="${image.src}" alt="${image.prompt}" style="--shape:${shapeOf(image)}" width="${image.width}" height="${image.height}"></div>
      <div class="about">
        <h1>${image.prompt}</h1>
        <p class="hint">${image.mine ? "Made by you" : html`By ${image.author}`} on ${new Date(image.createdAt).toLocaleDateString(undefined, { dateStyle: "long" })}</p>
        <div class="row">
          <button class="button primary" data-do="reuse">${icon("spark")} Use this description</button>
          <a class="button" href="${image.src}?download" download>${icon("download")} Download</a>
          <button class="button like" data-like="${image.id}" aria-pressed="${image.liked}" aria-label="Like this picture">${icon("heart")}<span>${image.likes || ""}</span></button>
        </div>
        <dl>
          <dt>Style</dt><dd>${styleName(image.style)}</dd>
          <dt>Shape</dt><dd>${session.ratios.find((r) => r.id === image.ratio)?.name ?? image.ratio} (${image.ratio})</dd>
          <dt>Seed</dt><dd>${image.seed}</dd>
        </dl>
        ${image.mine && html`<div class="visibility">${icon(image.isPublic ? "globe" : "lock")}
          <p><strong>${image.isPublic ? "Public" : "Private"}</strong><br>${image.isPublic
            ? "Shown in Explore with your name and the description." : "Only you can open it."}</p>
          <button class="button" data-do="publish">${image.isPublic ? "Make private" : "Publish"}</button></div>`}
        <div class="row">
          <button class="button quiet small" data-do="copy">${icon("copy")} Copy description</button>
          ${image.isPublic && html`<button class="button quiet small" data-do="share">${icon("link")} Copy link</button>`}
          ${image.mine ? html`<button class="button quiet small danger" data-do="delete">${icon("trash")} Delete</button>`
            : html`<button class="button quiet small" data-do="report">${icon("flag")} Report</button>`}
        </div>
      </div>
    </article>`;
  };
  draw();

  const actions = {
    reuse: () => openStudio({ prompt: image.prompt, style: image.style, ratio: image.ratio }),
    copy: () => copy(image.prompt, "Description copied"),
    share: () => copy(`${location.origin}/image/${image.id}`, "Link copied"),
    async publish() {
      ({ image } = await api("PATCH", `/images/${image.id}`, { isPublic: !image.isPublic }));
      draw();
      toast(image.isPublic ? "Published to Explore" : "Private again");
    },
    async delete() {
      const sure = await ask(html`<h2>Delete this picture?</h2><p>It is removed for good, and shared links stop working.</p>
        <div class="row"><button class="button danger-fill" value="yes">Delete picture</button><button class="button quiet" value="">Keep it</button></div>`);
      if (!sure) return;
      await api("DELETE", `/images/${image.id}`);
      toast("Picture deleted");
      go("/library");
    },
    async report() {
      if (!session.user) return go(loginPath());
      const answer = await ask(html`<h2>Report this picture</h2>
        <div class="field"><label for="reason">What is wrong with it?</label><textarea id="reason" name="reason" rows="3" maxlength="300" required></textarea></div>
        <div class="row"><button class="button primary" value="yes">Send report</button></div>`);
      if (!answer) return;
      await api("POST", `/images/${image.id}/report`, answer);
      toast("Thank you. The report was saved.");
    },
  };
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-do]");
    if (!button) return;
    button.disabled = true;
    try {
      await actions[button.dataset.do]();
    } catch (error) {
      showError(error);
    } finally {
      button.disabled = false;
    }
  });
}
