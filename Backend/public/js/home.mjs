import { api, html, icon, pictureGrid, session } from "./lib.mjs";
import { openStudio } from "./studio.mjs";
import { prints, sameSentence } from "./art.mjs";

export function home(root) {
  root.innerHTML = html`
    <section class="hero">
      <div class="line">
        <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><path d="M0 1Q50 11 100 1"/></svg>
        ${prints.map((print, i) => html`<button class="hung" data-print="${i}" style="--shape:${print.width / print.height}" aria-label="Use this description: ${print.prompt}">
          <img src="/art/${print.file}" alt="" width="${print.width}" height="${print.height}"></button>`)}
      </div>
      <div class="pitch">
        <h1>Turn a sentence into a picture</h1>
        <form>
          <label for="wish">Describe it, or pick a print from the line</label>
          <textarea id="wish" name="prompt" rows="3" maxlength="1000" required>${prints[0].prompt}</textarea>
          <button class="button primary big">${icon("spark")} Create</button>
          <p class="hint">${session.user ? `${session.quota.left} pictures left today.` : `${session.limits.guest} pictures a day without an account.`}</p>
        </form>
      </div>
    </section>
    <section class="band sentence">
      <div><h2>One sentence, many styles</h2>
        <blockquote>${sameSentence.prompt}</blockquote>
        <p>Choose a style and the words stay yours. “As written” adds nothing at all.</p></div>
      <figure><img src="/art/style-${sameSentence.start}.jpg" alt="${sameSentence.prompt}" width="1024" height="1024"></figure>
      <div class="choices">${session.styles.filter((s) => sameSentence.styles.includes(s.id)).map((s) => html`<label class="choice"><input type="radio" name="sample" value="${s.id}"
        ${s.id === sameSentence.start ? html`checked` : ""}><span>${s.name}</span></label>`)}</div>
    </section>
    <section class="band latest" hidden><div class="head"><h2>Fresh from the gallery</h2><a href="/explore">See all</a></div><div class="list"></div></section>
    <section class="band facts">
      <h2>Before you start</h2>
      <dl>
        <div><dt>Is it free?</dt><dd>Yes. Guests get ${session.limits.guest} pictures a day${session.accounts ? `, accounts ${session.mail ? "with a confirmed email " : ""}get ${session.limits.member}` : ""}. A picture that fails does not count.</dd></div>
        <div><dt>Who can see my pictures?</dt><dd>Only you, until you publish one. You can make it private again at any time.</dd></div>
        <div><dt>Where do guest pictures go?</dt><dd>Nowhere. They stay in your browser until you close the page, so download the ones you like.</dd></div>
        <div><dt>Can I get the same picture twice?</dt><dd>Yes. Every picture keeps its seed. The same words, style, shape and seed bring it back.</dd></div>
      </dl>
      <a class="button primary big" href="/studio">Open the studio</a>
    </section>`;

  const form = root.querySelector("form");
  let chosen = prints[0];
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const prompt = form.prompt.value;
    const same = prompt === chosen.prompt;
    openStudio({ prompt, style: same ? chosen.style : "none", ratio: same ? chosen.ratio : "1:1" }, { start: true });
  });
  root.querySelector(".line").addEventListener("click", (event) => {
    const button = event.target.closest("[data-print]");
    if (!button) return;
    chosen = prints[button.dataset.print];
    form.prompt.value = chosen.prompt;
    form.prompt.focus();
  });
  root.querySelector(".sentence .choices").addEventListener("change", (event) => {
    root.querySelector(".sentence img").src = `/art/style-${event.target.value}.jpg`;
  });

  const latest = root.querySelector(".latest");
  api("GET", "/explore").then((page) => {
    if (page.images.length < 4) return;
    latest.hidden = false;
    pictureGrid(latest.querySelector(".list"), async () => ({ images: page.images.slice(0, 8), nextOffset: null }), "");
  }, () => {}); // the landing page is complete without this section
}
