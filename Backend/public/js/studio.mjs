import { api, ask, go, html, icon, session, shapeOf, styleName } from "./lib.mjs";
import { ideas } from "./ideas.mjs";

// Kept outside the page, so pictures go on developing while you look elsewhere.
const form = { prompt: "", style: "none", ratio: "1:1", count: 1, seed: "" };
const jobs = [];
let running = 0;
let resumeAt = 0; // while the image service is busy, nothing is sent before this
let clock;
let redraw = () => {};
let nextId = 0;

// Lets other pages open the studio with a description already filled in.
export function openStudio(values, { start = false } = {}) {
  Object.assign(form, { seed: "", count: 1 }, values);
  if (start) submit();
  go("/studio");
}

function submit() {
  const prompt = form.prompt.trim();
  if (!prompt) return;
  const { width, height } = session.ratios.find((r) => r.id === form.ratio);
  const batch = Array.from({ length: form.count }, (_, i) => ({
    key: ++nextId,
    state: "waiting",
    request: {
      prompt,
      style: form.style,
      ratio: form.ratio,
      // A fixed seed gives the same picture again, so the next ones count up.
      ...(form.seed !== "" && { seed: (Number(form.seed) + i) % 2147483648 }),
    },
    width,
    height,
  }));
  jobs.unshift(...batch);
  work();
}

async function work() {
  redraw();
  // Newest first on screen, but asked for in order.
  const job = jobs.findLast((j) => j.state === "waiting");
  if (!job || running >= session.parallel || Date.now() < resumeAt) return;
  running++;
  job.state = "working";
  work();
  try {
    const { image, quota } = await api("POST", "/images", job.request);
    job.state = "done";
    job.image = image;
    session.quota = quota;
  } catch (error) {
    job.state = "failed";
    job.error = error;
    job.waits = (job.waits ?? 0) + 1;
    if (error.code === "busy" && job.waits <= 4) {
      job.state = "waiting";
      pauseFor(error.retryAfter || 15);
    }
    if (error.code === "quota") {
      session.quota.left = 0;
      for (const other of jobs) {
        if (other.state === "waiting") Object.assign(other, { state: "failed", error });
      }
    }
  }
  running--;
  work();
}

function pauseFor(seconds) {
  resumeAt = Math.max(resumeAt, Date.now() + seconds * 1000);
  clearInterval(clock);
  clock = setInterval(() => {
    redraw();
    if (Date.now() < resumeAt) return;
    clearInterval(clock);
    work();
  }, 1000);
}

const waitingText = () => {
  const seconds = Math.ceil((resumeAt - Date.now()) / 1000);
  return seconds > 0 ? `The image service is busy. Next picture in ${seconds} s` : "In line";
};

const result = (job) => {
  const shape = `--shape:${shapeOf(job)}`;
  if (job.state === "done") {
    const { image } = job;
    const name = `picture-${image.seed}.jpg`;
    return html`<li class="card fresh" style="${shape}" data-key="${job.key}">
      ${image.id
        ? html`<a href="/image/${image.id}"><img src="${image.src}" alt="${image.prompt}"></a>`
        : html`<button class="plain" data-zoom="${job.key}" aria-label="Enlarge"><img src="${image.src}" alt="${image.prompt}"></button>`}
      <div class="card-bar"><p>${styleName(image.style)}</p>
        <a class="icon-button" href="${image.src}${image.id ? "?download" : ""}" download="${name}" aria-label="Download">${icon("download")}</a>
      </div></li>`;
  }
  if (job.state === "failed") {
    const quota = job.error.code === "quota";
    return html`<li class="card failed" style="${shape}" data-key="${job.key}"><div>
      <p>${job.error.message}</p>
      ${quota
        ? !session.user && session.accounts && html`<a class="button primary" href="/signup?next=/studio">Create a free account</a>`
        : html`<button class="button" data-retry="${job.key}">Try again</button>`}
      <button class="button quiet" data-dismiss="${job.key}">Remove</button>
    </div></li>`;
  }
  return html`<li class="card developing" style="${shape}" data-key="${job.key}">
    <p>${job.state === "working" ? "Developing…" : waitingText()}</p></li>`;
};

const option = (name, value, label, extra) => html`<label class="choice">
  <input type="radio" name="${name}" value="${value}" ${String(form[name]) === String(value) ? html`checked` : ""}>
  <span>${extra}${label}</span></label>`;

export function studio(root) {
  root.innerHTML = html`<div class="studio">
    <form class="controls">
      <h1>Studio</h1>
      <div class="field">
        <label for="prompt">Describe the picture</label>
        <textarea id="prompt" name="prompt" rows="5" maxlength="1000" required
          placeholder="Who or what is in it, where, and in what light">${form.prompt}</textarea>
        <button type="button" class="button quiet small" data-idea>${icon("dice")} Give me an idea</button>
      </div>
      <fieldset><legend>Style</legend><div class="choices">
        ${session.styles.map((s) => option("style", s.id, s.name))}</div></fieldset>
      <fieldset><legend>Shape</legend><div class="choices shapes">
        ${session.ratios.map((r) => option("ratio", r.id, r.name, html`<i style="aspect-ratio:${shapeOf(r)}"></i>`))}</div></fieldset>
      <fieldset><legend>How many</legend><div class="choices">${[1, 2, 3, 4].map((n) => option("count", n, n))}</div></fieldset>
      <details ${form.seed !== "" ? html`open` : ""}><summary>Repeat an earlier picture</summary>
        <div class="field"><label for="seed">Seed</label>
          <input id="seed" name="seed" type="number" min="0" max="2147483647" step="1" value="${form.seed}" placeholder="Random">
          <p class="hint">The same words, style, shape and seed give the same picture.</p></div>
      </details>
      <div class="submit">
        <button class="button primary big">${icon("spark")} Create</button>
        <p class="hint" id="quota"></p>
      </div>
    </form>
    <section class="results" aria-label="Your new pictures"></section>
  </div>`;

  const controls = root.querySelector("form");
  const results = root.querySelector(".results");
  const quota = root.querySelector("#quota");

  redraw = () => {
    const { left, limit } = session.quota;
    quota.innerHTML = html`${left} of ${limit} pictures left today${!session.user && session.accounts
      ? html`. <a href="/signup?next=/studio">An account</a> gets ${session.limits.member} and keeps them.`
      : session.user && !session.user.confirmed ? html`. <a href="/confirm?next=/studio">Confirm your email</a> to get ${session.limits.member}.` : "."}`;
    if (!jobs.length) {
      results.innerHTML = html`<div class="empty tray"><h2>Nothing in the tray yet</h2>
        <p>Your pictures appear here. Start with one of these, or write your own.</p>
        <div class="starters">${ideas.slice(0, 4).map((idea, i) => html`<button class="button" data-starter="${i}">${idea}</button>`)}</div></div>`;
      return;
    }
    if (!results.querySelector(".grid")) results.innerHTML = html`<ul class="grid"></ul>${!session.user && session.accounts
      && html`<p class="hint keep">Guest pictures disappear when you close this page. Download the ones you like.</p>`}`;
    // Only changed cards are replaced, so finished pictures do not flicker.
    const grid = results.querySelector(".grid");
    const old = new Map([...grid.children].map((li) => [li.dataset.key, li]));
    grid.replaceChildren(...jobs.map((job) => {
      const current = old.get(String(job.key));
      if (current?.dataset.state === job.state) {
        if (job.state === "waiting") current.querySelector("p").textContent = waitingText();
        return current;
      }
      const holder = document.createElement("template");
      holder.innerHTML = result(job);
      holder.content.firstElementChild.dataset.state = job.state;
      return holder.content.firstElementChild;
    }));
  };
  redraw();

  controls.addEventListener("input", () => {
    const data = Object.fromEntries(new FormData(controls));
    Object.assign(form, data, { count: Number(data.count) });
  });
  controls.addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
    if (innerWidth < 900) results.scrollIntoView({ behavior: "smooth" });
  });
  controls.prompt.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) controls.requestSubmit();
  });
  const setPrompt = (text) => {
    form.prompt = controls.prompt.value = text;
    controls.prompt.focus();
  };

  root.addEventListener("click", (event) => {
    const { idea, starter, retry, dismiss, zoom } = event.target.closest("button")?.dataset ?? {};
    const find = (key) => jobs.find((job) => job.key === Number(key));
    if (idea !== undefined) setPrompt(ideas.filter((i) => i !== form.prompt)[Math.floor(Math.random() * (ideas.length - 1))]);
    if (starter) setPrompt(ideas[starter]);
    if (retry) {
      Object.assign(find(retry), { state: "waiting", waits: 0 });
      work();
    }
    if (dismiss) {
      jobs.splice(jobs.indexOf(find(dismiss)), 1);
      redraw();
    }
    if (zoom) ask(html`<img src="${find(zoom).image.src}" alt="${find(zoom).image.prompt}">`, "zoom");
  });

  return () => (redraw = () => {});
}
