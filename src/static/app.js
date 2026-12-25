// The browser only draws what the server has already decided to reveal.
import * as accounts from "./account.js?v=10";
import { count, language, raw, setLanguage, t, translatePage } from "./i18n.js?v=10";
import * as store from "./store.js?v=10";

const ERROR_NAMES = {
  WRONG_FACT: "Wrong fact",
  TERM_CONFUSION: "Mixed-up terms",
  CORRELATION_VS_CAUSATION: "Coincidence, not cause",
  INVERTED_DIRECTION: "Reversed order",
  OVER_SCOPE: "Overgeneralized",
  MISSING_CONDITION: "Missing condition",
  FALSE_ANALOGY: "False comparison",
};
const TIPS = {
  WRONG_FACT: "Check the exact name, number or fact.",
  TERM_CONFUSION: "Say what each of the two words means.",
  CORRELATION_VS_CAUSATION: "Happening together is not the same as causing.",
  INVERTED_DIRECTION: "Check which comes first, or which way it goes.",
  OVER_SCOPE: "Ask if it is true in every case, or only in some.",
  MISSING_CONDITION: "Ask in which cases it is true.",
  FALSE_ANALOGY: "Check what the two things really share.",
};
const WHY_TAGS = { got: "✓ Why", partly: "Why: almost", missed: "✗ Why" };
const VERDICTS = { GOT_IT: "got", PARTLY: "partly", NOT_YET: "missed" };
const MAX_REASON = 400;
// The same limits as the server: a PDF is read whole, and of Word and PowerPoint only the text.
const MAX_PDF_BYTES = 2 * 1024 * 1024;
const MAX_OFFICE_BYTES = 8 * 1024 * 1024;
const FILE_TYPES = ".pdf,.docx,.pptx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation";
const MAX_CHARS = 50000;
const TOO_LONG = "That's too long. Keep it under 50,000 characters, about 10 pages.";
const TRUE_OR_FALSE = ["True", "False"];
const GENERIC_ERROR = "That didn't work. Check your connection and try again.";

const root = document.querySelector("#view");
const menu = document.querySelector("#menu");
const look = document.querySelector("#look");

// tutorial, home, library, notes, review, progress, account, loading, round or results
const ADDRESSES = { home: "#play", library: "#notes", review: "#review", progress: "#progress", account: "#account", privacy: "#privacy" };
// A deck that somebody shared has its own address: #deck/<id>
const DECK = /^#deck\/([0-9a-f-]{36})$/;
// The website links to #new, which is the page of the notes.
const viewAt = (hash) =>
  DECK.test(hash) ? "shared" : hash === "#new" ? "notes" : Object.keys(ADDRESSES).find((name) => ADDRESSES[name] === hash) ?? "home";
const SAMPLE_ICONS = { "dns-tcp": "net", photosynthesis: "leaf", phishing: "lock" };

let view = viewAt(location.hash);
let samples = [];
// The ready-made decks in the language of the page.
const decksHere = () => samples.filter((sample) => sample.language === language());
// The new-notes form starts with whatever was left half written in this tab.
const blankNotes = () => ({ id: null, title: "", text: "", file: null, error: "", ...store.draftOf() });
const keepDraft = () => store.keepDraft(notes.id, { title: notes.title, text: notes.text });
let notes = blankNotes();
let tutorialStep = 0;
let homeError = "";
let samplesError = "";
let accountsRead = false;
let game = null;

// --- Helpers ----------------------------------------------------------------

// Children are added as text nodes, so nothing from the notes or the AI can become HTML.
// Texts are translated on their way in. What comes from the notes or the AI goes in through raw(), and stays as it is.
const SPOKEN = ["aria-label", "placeholder", "title"];
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (value !== false && value != null) node.setAttribute(name, value === true ? "" : SPOKEN.includes(name) ? t(value) : value);
  }
  const shown = children.flat().filter((child) => child != null && child !== false);
  node.append(...shown.map((child) => (typeof child === "string" ? t(child) : child)));
  return node;
}

function drawing(id, className) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  use.setAttribute("href", `#${id}`);
  svg.append(use);
  return svg;
}

const icon = (name) => drawing(`i-${name}`);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const moves = () => prefs.values.motion === "on" && !matchMedia("(prefers-reduced-motion: reduce)").matches;

// Moods: "idle", "happy" and "sad", and two small ones that last a moment: "nod" and "wince".
// It is a copy of the drawing and not a <use>, so that its eyes, mouth and tail can move on their own.
// With a pose ("sit", "hang", "lie" or "side") it comes on its branch.
function chameleon(mood = "idle", pose = "") {
  const parts = (id) => [...document.querySelector(id).cloneNode(true).children];
  const id = pose ? `#cam-${pose}` : "#cam";
  const svg = drawing("cam", "cam");
  svg.setAttribute("viewBox", document.querySelector(id).getAttribute("viewBox"));
  svg.replaceChildren(...parts(id));
  svg.querySelector(".m-side")?.append(...parts("#cam"));
  if (pose) svg.dataset.pose = pose;
  setMood(svg, mood);
  return svg;
}

let lastMove = "";

function setMood(svg, mood) {
  svg.dataset.mood = mood;
  // Sitting, hanging and lying have a gesture of their own, in the styles.
  const gestures = { sit: ["own"], hang: ["own"], lie: ["own"], side: ["jump", "tongue"] }[svg.dataset.pose] ?? ["jump", "tongue", "flip"].filter((move) => move !== lastMove);
  if (mood === "happy") svg.dataset.move = lastMove = pick(gestures);
  if (mood === "nod" || mood === "wince") setTimeout(() => svg.dataset.mood === mood && (svg.dataset.mood = "idle"), 1800);
}

// The eyes follow the pointer.
addEventListener("pointermove", ({ clientX, clientY }) => {
  if (!moves()) return;
  for (const svg of document.querySelectorAll(".cam[data-mood]")) {
    const box = svg.getBoundingClientRect();
    const [x, y] = [clientX - box.left - box.width * 0.7, clientY - box.top - box.height * 0.33];
    const reach = (svg.dataset.pose === "hang" ? -5 : 5) / Math.max(60, Math.hypot(x, y));
    svg.style.setProperty("--look-x", `${x * reach}px`);
    svg.style.setProperty("--look-y", `${y * reach}px`);
  }
});

// Small marimba-like notes made by the browser, so there are no files to download: [pitch in Hz, start in seconds].
const SOUNDS = {
  nod: [[523, 0], [659, 0.09]],
  happy: [[523, 0], [659, 0.09], [784, 0.18], [1047, 0.27]],
  wince: [[311, 0]],
  sad: [[330, 0], [262, 0.17]],
  tap: [[440, 0]],
  hover: [[659, 0]],
  end: [[523, 0], [659, 0.1], [784, 0.2], [262, 0.34], [659, 0.34], [1047, 0.34]], // a run up and a chord
};
const SOFT = { tap: [0.12, 0.035], hover: [0.07, 0.012] }; // the quietest ones: [length, loudness]
let audio = null;
let master = null; // everything goes through it, so that one volume rules the music and the sounds
let room = null; // a short echo, so that the notes do not sound dry
const quiet = () => prefs.values.sound === "off" || inFocus() || !window.AudioContext;

// Making the echo takes a moment, so it is ready before the first card flies. Phones only let a page sound after a touch.
function warmUp() {
  if (quiet()) return;
  wake();
  room ??= echo();
}

function wake() {
  if (!audio) {
    audio = new AudioContext();
    master = audio.createGain();
    master.connect(audio.destination);
    setVolume();
  }
  if (audio.state === "suspended") audio.resume().catch(() => {});
}

// 70 is the level the sounds were made for, so there is room to turn them up.
function setVolume() {
  if (master) master.gain.value = Math.min(100, Math.max(0, prefs.values.volume)) / 70;
}

// Soft background music, only during a game and only for who turns it on. The file is downloaded then, and not before.
const MUSIC_LEVEL = 0.2;
let song = null; // the decoded file, or its promise
let playing = null; // { level, source } while it sounds

async function updateMusic() {
  const on = prefs.values.music === "on";
  root.querySelector(".music")?.setAttribute("aria-pressed", String(on));
  if (!on || view !== "round" || inFocus() || document.hidden || !window.AudioContext) {
    playing?.level.gain.setTargetAtTime(0, audio.currentTime, 0.15);
    playing?.source?.stop(audio.currentTime + 1);
    playing = null;
    return;
  }
  wake();
  if (playing) return;
  const mine = (playing = { level: audio.createGain(), source: null });
  try {
    song ??= fetch("music.mp3").then((response) => (response.ok ? response.arrayBuffer() : Promise.reject(response.status))).then((file) => audio.decodeAudioData(file));
    const buffer = await song;
    if (playing !== mine) return; // turned off while it was loading
    mine.source = Object.assign(audio.createBufferSource(), { buffer, loop: true });
    mine.source.connect(mine.level).connect(master);
    mine.level.gain.setValueAtTime(0, audio.currentTime);
    mine.level.gain.linearRampToValueAtTime(MUSIC_LEVEL, audio.currentTime + 2);
    mine.source.start();
  } catch {
    song = null; // the game goes on without music, and the next card tries again
    if (playing === mine) playing = null;
  }
}
document.addEventListener("visibilitychange", updateMusic);

function echo() {
  const length = Math.round(audio.sampleRate * 1.2);
  const tail = audio.createBuffer(2, length, audio.sampleRate);
  for (const channel of [0, 1]) {
    const wave = tail.getChannelData(channel);
    for (let i = 0; i < length; i += 1) wave[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  }
  const reverb = audio.createConvolver();
  reverb.buffer = tail;
  const level = audio.createGain();
  level.gain.value = 0.25;
  reverb.connect(level).connect(master);
  return reverb;
}

// A soft strike that dies away, with a quiet higher partial that dies sooner, as a wooden bar does.
function strike(pitch, at, length, loudness) {
  const note = audio.createOscillator();
  const volume = audio.createGain();
  note.frequency.value = pitch;
  volume.gain.setValueAtTime(0, at);
  volume.gain.linearRampToValueAtTime(loudness, at + 0.012);
  volume.gain.exponentialRampToValueAtTime(0.001, at + length);
  note.connect(volume);
  volume.connect(master);
  volume.connect(room);
  note.start(at);
  note.stop(at + length);
}

function play(name) {
  if (quiet()) return;
  warmUp();
  const [length, loudness] = SOFT[name] ?? [name === "end" ? 1.6 : 0.45, 0.13];
  for (const [pitch, start] of SOUNDS[name]) {
    const at = audio.currentTime + start;
    strike(pitch, at, length, loudness);
    strike(pitch * 4, at, length * 0.2, loudness / 5);
  }
}

// A tiny tap for each control that is used, and a fainter one when the mouse goes over it.
const wantsTaps = () => prefs.values.sound === "on";
document.addEventListener("click", ({ target }) => {
  // A click on a label comes again from its input, and the volume has its own sound.
  if (wantsTaps() && target.closest("button, a[href], summary, select, input:not([type=range])")) play("tap");
});
let lastHover = 0;
document.addEventListener("pointerover", ({ target, relatedTarget, pointerType, timeStamp }) => {
  // Browsers only let a page sound after a click, and a note asked for before would wait and sound then.
  if (!wantsTaps() || pointerType !== "mouse" || audio?.state !== "running" || timeStamp - lastHover < 60) return;
  const control = target.closest("button, a[href], summary, select, label:has(input)");
  if (!control || control.contains(relatedTarget) || control.matches(":disabled, :has(:disabled)")) return;
  lastHover = timeStamp;
  play("hover");
});

function react(svg, mood) {
  setMood(svg, mood);
  play(mood);
}
const title = (text) => el("h1", { tabindex: -1 }, text);
const primary = (text, onclick) => el("button", { class: "primary", type: "button", onclick }, text);
const secondary = (text, onclick) => el("button", { class: "secondary", type: "button", onclick }, text);
const link = (text, onclick) => el("button", { class: "link", type: "button", onclick }, text);
const iconButton = (name, label, onclick) =>
  el("button", { class: "icon", type: "button", "aria-label": label, onclick }, icon(name));
const brand = () => el("a", { class: "brand", href: "/" }, el("img", { src: "logo.svg", alt: "" }), "TrialQuest");
const { account } = accounts;
const inFocus = () => prefs.values.focus === "on";

async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error(t(GENERIC_ERROR));
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (response.ok && data) return data;
  const error = new Error(t(typeof data?.detail === "string" ? data.detail : GENERIC_ERROR));
  error.status = response.status;
  throw error;
}

const post = (url, body, options = {}) =>
  request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...options });

// --- Shell ------------------------------------------------------------------

function go(next) {
  const hash = ADDRESSES[next] ?? (location.hash || ADDRESSES.home);
  if (location.hash !== hash) history.pushState(null, "", hash || "/");
  // A game and its wait have no address. This extra entry is what Back takes, so that it does not leave the site.
  else if (["round", "loading"].includes(next) && !history.state?.inGame) history.pushState({ inGame: true }, "", hash || "/");
  view = next;
  render();
}

// The browser's own Back button moves between the pages.
addEventListener("popstate", () => {
  look.close();
  menu.close();
  game = null;
  view = viewAt(location.hash);
  render();
});

// A double tap must not answer the step that has just appeared under the finger.
const SETTLE_MS = 400;
root.addEventListener("click", (event) => view === "round" && Date.now() - game.drawn < SETTLE_MS && event.stopPropagation(), true);

function render({ keepFocus = false } = {}) {
  window.speechSynthesis?.cancel();
  if (accountsRead && !account.enabled && ["account", "shared"].includes(view)) {
    view = "home";
    history.replaceState(null, "", ADDRESSES.home);
  }
  if (view === "home" && !store.read().tutorial) view = "tutorial";
  document.body.dataset.menu = view === "round" && inFocus() ? "none" : "full";
  wear();
  drawMenus();
  root.replaceChildren(screens[view]());
  updateMusic();
  document.title = [root.querySelector("h1")?.textContent, "TrialQuest"].filter(Boolean).join(" · ");
  if (keepFocus) return;
  window.scrollTo(0, 0);
  root.querySelector("h1").focus({ preventScroll: true });
}

// The card back and the scarf that the student chose, with or without an account.
function wear() {
  const { back, scarf } = store.read();
  Object.assign(document.documentElement.dataset, { back, scarf: scarf ? "on" : "off" });
}

function drawMenu(place) {
  const misses = store.due();
  const item = (name, text, onclick, current, count) =>
    el(
      "li",
      {},
      el(
        "button",
        { type: "button", "aria-current": current && "page", onclick },
        icon(name),
        el("span", {}, text),
        count > 0 && el("span", { class: "count" }, String(count), el("span", { class: "hidden-text" }, " to review")),
      ),
    );
  const open = (next) => () => {
    menu.close();
    homeError = "";
    go(next);
  };
  const group = (name, ...items) => [el("p", { "aria-hidden": "true" }, name), el("ul", { "aria-label": name }, items)];
  const showTutorial = () => openTutorial(0);
  place.replaceChildren(
    el(
      "nav",
      { "aria-label": "Main" },
      brand(),
      group(
        "Play",
        item("home", "Home", open("home"), ["home", "results"].includes(view)),
        item("again", "Review misses", open("review"), view === "review", misses.length),
      ),
      group("Study", item("notes", "My decks", open("library"), ["library", "notes", "loading"].includes(view))),
      group("You", item("chart", "Progress", open("progress"), view === "progress"), account.enabled && item("user", account.user ? "Account" : "Sign in", open("account"), view === "account")),
      el("div", { class: "nav-end" }, stats(), el("ul", {}, item("help", "How to play", showTutorial, view === "tutorial"), item("lock", "Privacy", open("privacy"), view === "privacy"), item("look", "Settings", openLook, false))),
    ),
  );
}

function stats() {
  const { days, points } = store.read();
  if (days.length === 0 && points === 0) return null;
  return el(
    "p",
    { class: "stats" },
    el("span", { class: "streak" }, icon("flame"), count(store.streak(days), "day"), el("span", { class: "hidden-text" }, " in a row")),
    el("span", {}, count(points, "point")),
  );
}

function openLook() {
  menu.close();
  fillLook();
  look.showModal();
}

// On a phone, the pages you use most are at the bottom, near your thumb. The rest is in "More".
function drawTabs() {
  const misses = store.due();
  const tab = (name, text, onclick, current, waiting) =>
    el("button", { type: "button", "aria-current": current && "page", onclick }, icon(name), el("span", {}, text), waiting > 0 && el("span", { class: "count" }, String(waiting), el("span", { class: "hidden-text" }, " to review")));
  const open = (next) => () => {
    homeError = "";
    go(next);
  };
  const more = () => {
    drawMenu(menu);
    menu.querySelector("nav").prepend(iconButton("close", "Close", () => menu.close()));
    menu.showModal();
  };
  document.querySelector("#tabs").replaceChildren(
    tab("home", "Home", open("home"), ["home", "results"].includes(view)),
    tab("again", "Review", open("review"), view === "review", misses.length),
    tab("notes", "Decks", open("library"), ["library", "notes", "loading"].includes(view)),
    account.enabled ? tab("user", account.user ? "Account" : "Sign in", open("account"), view === "account") : tab("chart", "Progress", open("progress"), view === "progress"),
    tab("more", "More", more, false),
  );
}

// Big screens can do without the menu; the same button brings it back.
const sideToggle = document.querySelector("#side-toggle");
function drawToggle() {
  const shown = prefs.values.side === "on";
  const label = t(shown ? "Hide menu" : "Show menu");
  sideToggle.setAttribute("aria-expanded", String(shown));
  sideToggle.setAttribute("aria-label", label);
  sideToggle.title = label;
}
sideToggle.addEventListener("click", () => {
  prefs.set({ side: prefs.values.side === "on" ? "off" : "on" });
  drawToggle();
});

function drawMenus() {
  drawToggle();
  document.body.dataset.playing = view === "round" ? "yes" : "no";
  drawMenu(document.querySelector("#side"));
  drawTabs();
}

const topBar = () => el("header", { class: "bar-top" }, brand());

// --- Home and notes ---------------------------------------------------------

// How well you know a topic: the reasons you got right in your last questions.
const known = (topic) => topic.recent.reduce((sum, right) => sum + right, 0);
const knownText = (topic) => t("You explained {n} of your last {all}.", { n: known(topic), all: topic.recent.length });

function meter(share) {
  const fill = el("i");
  fill.style.setProperty("--before", "0%");
  fill.style.setProperty("--done", `${share * 100}%`);
  return el("span", { class: "progress", "aria-hidden": "true" }, fill);
}

function deck({ name, picture, text, onclick }) {
  return el(
    "li",
    {},
    el(
      "button",
      { class: picture === "plus" ? "deck new" : "deck", type: "button", onclick },
      el("span", { class: "fan" }, el("i"), el("i"), el("i", {}, icon(picture))),
      el("strong", {}, raw(name)),
      el("span", {}, text),
    ),
  );
}

const cardsOf = (id) => store.read().cards.filter(({ topicKey }) => topicKey === id);

// The notes make new questions every time, so only the ready-made topics have a last card.
const wonText = ({ id, cards }) => (cards ? t("{n} of {all} cards won", { n: cardsOf(id).length, all: cards }) : count(cardsOf(id).length, "card won", "cards won"));

function missingCard() {
  const hidden = chameleon("idle", "sit");
  hidden.setAttribute("viewBox", "40 4 160 128");
  hidden.replaceChildren(hidden.querySelector(".m-head"));
  hidden.querySelector(".scarf").remove();
  return el("li", { class: "missing" }, hidden, el("span", { class: "hidden-text" }, "A card you have not won yet"));
}

// The cards won of each topic, and the ones still face down.
function shelf(topic, open) {
  const won = cardsOf(topic.id);
  const missing = topic.cards ? topic.cards - won.length : store.read().misses.filter(({ topicKey, won }) => topicKey === topic.id && !won).length;
  return el(
    "details",
    { open },
    el("summary", {}, raw(topic.name), el("span", {}, wonText(topic))),
    el(
      "ul",
      { class: "shelf" },
      won.map(({ prompt, answer, reason }) => el("li", { class: "pc" }, mark("good"), el("b", {}, raw(reason)), el("small", {}, raw(prompt || answer)))),
      Array.from({ length: Math.max(0, Math.min(missing, MAX_QUESTIONS)) }, missingCard),
    ),
  );
}

function home() {
  if (notes.id) notes = blankNotes(); // the form of the home page always starts a new deck
  const { topics, notes: saved } = store.read();
  const misses = store.due();
  const picture = ({ id, base, title: name, cards }) => ({ id, name, cards, picture: SAMPLE_ICONS[base] ?? "notes", onclick: () => startSample(id) });
  const ready = decksHere().map(picture);
  const own = saved.map((note) => ({ id: note.id, name: note.title, picture: "notes", onclick: () => newQuestions(note) }));
  const played = [...samples.map(picture), ...own].filter(({ id }) => topics[id]).sort((a, b) => topics[b.id].when - topics[a.id].when);
  const paused = store.savedGames();
  const practice = topics["first-steps"] && { id: "first-steps", name: topics["first-steps"].title };
  const todays = plan();
  return el(
    "div",
    { class: "page wide home" },
    topBar(),
    el(
      "div",
      { class: "hello" },
      el(
        "div",
        {},
        title("Turn your notes into a game"),
        played.length === 0 && paused.length === 0 && el("p", {}, "Play your answer, then say why in your own words. You keep the card only if you know why."),
        stats(),
        // Grey: the one green button of this page makes a game from your notes.
        paused.length > 0
          ? el("div", { class: "actions" }, paused.map((left) => secondary(t("Keep going with {name}", { name: left.name }), () => resume(left))))
          : played.length > 0 && secondary(t("Play {name} again", { name: played[0].name }), played[0].onclick),
        el("p", { class: "alert", role: "alert" }, homeError),
        el("p", { class: "links" }, link("Or pick a ready-made deck", showDecks), !todays && link("Have an exam? Set the date", () => openTutorial(1))),
      ),
      chameleon("idle", "sit"),
    ),
    el(
      "section",
      { class: "write-notes" },
      el("p", { class: "pitch" }, "One AI writes the questions and another checks them. Every answer comes with the sentence from your notes that proves it."),
      notesForm("home"),
    ),
    el(
      "div",
      { class: "today" },
      todays,
      misses.length > 0 &&
      todays?.dataset.pick !== "review" &&
      el(
        "section",
        { class: "strip" },
        el("span", { class: "mark bad", "aria-hidden": "true" }, icon("again")),
        el("div", {}, el("h2", {}, t("{cards} to win back", { cards: count(misses.length, "card") })), el("p", {}, "You missed the reason. Try again without spending time on the rest.")),
        secondary("Review now", startReview),
      ),
    account.enabled &&
      !account.user &&
      played.length > 0 &&
      el(
        "section",
        { class: "strip" },
        el("span", { class: "mark good", "aria-hidden": "true" }, icon("plus")),
        el("div", {}, el("h2", {}, "Keep your cards"), el("p", {}, GIFTS)),
        secondary("Create an account", () => openAccount("create")),
      ),
    ),
    el(
      "div",
      { class: "pick" },
      own.length > 0 && el("section", {}, el("h2", {}, "Your decks"), el("ul", { class: "decks" }, own.map((topic) => deck({ ...topic, text: wonText(topic) })))),
      el("section", {}, el("h2", { id: "decks", tabindex: -1 }, "Ready-made decks"), el("ul", { class: "decks" }, ready.map((topic) => deck({ ...topic, text: wonText(topic) }))), ready.length === 0 && samplesError && [el("p", { class: "alert", role: "alert" }, samplesError), secondary("Try again", loadSamples)]),
    ),
    (played.length > 0 || practice) && el("section", { class: "shelves" }, el("h2", {}, "Your cards"), [...played, ...(practice ? [practice] : [])].map((topic, i) => shelf(topic, i === 0))),
    el("p", { class: "privacy" }, "Made by Ángel, for ForgeHacks 2026"),
  );
}

// The first click asks, and the second one deletes.
function deleteButton(text, remove) {
  let asked = 0;
  const button = link(text, () => {
    if (button.dataset.sure) return Date.now() - asked > 500 && remove();
    asked = Date.now();
    button.dataset.sure = "yes";
    button.textContent = t("Press again to delete it for good");
  });
  button.addEventListener("blur", () => {
    delete button.dataset.sure;
    button.textContent = t(text);
  });
  return button;
}

function newNotes() {
  notes = blankNotes();
  go("notes");
}

// The ready-made decks are below the notes, on the home page.
function showDecks() {
  if (view !== "home") go("home");
  const heading = root.querySelector("#decks");
  heading.scrollIntoView();
  heading.focus({ preventScroll: true });
}

// A slow server: one click is enough, and the page says that it heard it.
let opening = false;
async function opened(work) {
  if (opening) return;
  opening = true;
  const said = el("p", { class: "opening", role: "status" }, "Opening…");
  document.body.append(said);
  try {
    await work();
  } finally {
    opening = false;
    said.remove();
  }
}

// So that anybody can see the AI at work without having notes at hand.
// The server has the questions of these notes ready, so the example opens at once and works on a day without AI left.
async function playExample() {
  const from = view;
  let example;
  await opened(async () => {
    try {
      example = await request(`/api/example?language=${language()}`);
    } catch (error) {
      homeError = error.message;
      if (view === from) go(from);
    }
  });
  if (!example || view !== from) return;
  notes = { ...blankNotes(), title: "", ...example, ...store.read().notes.find(({ text }) => text === example.text) };
  startOwnNotes({ notice: "The questions for this example were already written. With your own notes, the AI writes them in about 10 seconds." });
}

// The saved questions of your notes, without the AI.
function replay(note, length, notice) {
  const chosen = mix(store.missedFirst(mix(note.questions), note.id).slice(0, length));
  const questions = shuffled(chosen).map((q) => ({ ...q, topicKey: note.id, topic: note.title, isSample: false }));
  startGame({ topic: note.title, questions }, { isSample: false, topicKey: note.id, local: true, notice });
}

// Playing your notes writes new questions about what has not come out yet.
function newQuestions(note, length = howMany()) {
  notes = { ...blankNotes(), ...note };
  startOwnNotes({ length, spare: note });
}

// On a big screen, a page with little on it keeps the chameleon company at the bottom.
const rest = () => el("div", { class: "rest" }, chameleon("idle", "lie"));

// The questions kept with "Save this question", as one more deck.
function likedRow(liked) {
  const remove = (question) => {
    store.setLiked(question, false);
    render();
  };
  const list = liked.map((question) => el("li", {}, el("span", { lang: question.language }, raw(question.prompt || question.answer)), link("Remove", () => remove(question))));
  const play = () => startGame({ topic: t("Questions you saved"), questions: shuffled(mix(liked).slice(0, howMany())) }, { local: true });
  return el(
    "li",
    {},
    el("div", {}, el("h2", {}, "Questions you saved"), el("p", {}, count(liked.length, "question")), el("details", { class: "liked" }, el("summary", {}, "See them"), el("ul", {}, list))),
    el("div", { class: "play" }, el("button", { class: "secondary", type: "button", "aria-label": t("Play {name}", { name: t("Questions you saved") }), onclick: play }, "Play")),
  );
}

function library() {
  const { notes: saved, topics, liked } = store.read();
  const rows = saved.map((note) =>
    el(
      "li",
      {},
      el(
        "div",
        {},
        el("h2", {}, raw(note.title)),
        el("p", {}, topics[note.id] ? knownText(topics[note.id]) : "Not played yet."),
        el(
          "p",
          { class: "links" },
          link("Edit or add more", () => {
            notes = { ...blankNotes(), ...note, ...store.draftOf(note.id) };
            go("notes");
          }),
          deleteButton("Delete", () => {
            store.deleteNote(note.id);
            render();
          }),
        ),
      ),
      el(
        "div",
        { class: "play" },
        el("button", { class: "secondary", type: "button", "aria-label": t("Play {name}", { name: note.title }), onclick: () => newQuestions(note) }, "Play"),
        note.questions?.length >= MIN_QUESTIONS && link("Repeat the ones you played", () => replay(note, howMany())),
      ),
    ),
  );
  if (liked.length > 0) rows.unshift(likedRow(liked));
  return el(
    "div",
    { class: "page wide library" },
    topBar(),
    el("div", { class: "head" }, title("My decks"), rows.length > 0 && primary("Add notes", newNotes)),
    rows.length > 0
      ? [el("ul", { class: "rows" }, rows), el("p", { class: "privacy" }, t("They are saved {where}. Each time you play, the AI writes new questions about what has not come out yet.", { where: t(where()) }))]
      : blank("You have no notes yet", "Add what you are studying and I will keep it here, ready to play again.", primary("Add your notes", newNotes)),
    rest(),
  );
}

// What happens to the notes and the progress, in the order a student asks. The ones with `true` are only about accounts.
const PRIVACY = [
  ["What stays in your browser", "Your notes with their questions, your points, streak, cards, the questions you missed or saved, the games you left halfway, your exam date, your minutes a day and your settings. Notes you have not made into a game yet stay until you close the tab. You can delete your decks from My decks and your progress from Progress. There are no ads, no analytics and no tracking."],
  ["What goes to the AI", "To write and check your game, TrialQuest sends your notes to Groq, a company in the United States. It also sends the reasons you write. In a review or a replay, the question, its answer, its reason and the sentence from your notes go to our server and to Groq too. With “Explain my mistake”, your answer goes as well. Groq says it does not train on any of it, but it may keep data for a short time, so leave out anything personal."],
  ["What our server keeps", "A game stays in the server's memory for one hour after your last move, and then it is forgotten. To apply the daily limits, the server keeps your IP address in memory until the next day or until it restarts. Its logs never include your notes or what you write."],
  ["What an account keeps", "With an account, Supabase (in the European Union) stores your email and your progress, and the decks you share. Passwords go straight to Supabase, which only keeps a hash: our server never sees them. What you ask the chat goes to Groq too. Accounts are for people aged 14 or older.", true],
  ["Shared decks", "A link gives anybody who has it the questions of that deck, their answers and the sentences from your notes that prove them. It stops working after 30 days, and you can stop sharing it earlier from your Account page. Do not share notes with personal data.", true],
  ["Delete everything", "Signing out removes your progress from this browser. Delete my account, on the Account page, removes your email, your progress and your shared decks from Supabase at once.", true],
  ["Questions", "Open an issue at github.com/NormalGuy749/trialquest."],
];

const MAX_DATA_BYTES = 5 * 1024 * 1024; // more than a browser lets a page keep

// Take the decks and the progress to another device, or delete them all.
function yourData() {
  const status = el("p", { class: "privacy", role: "status" });
  const picker = el("input", {
    type: "file",
    accept: ".json,application/json",
    hidden: true,
    onchange: async () => {
      const [file] = picker.files;
      if (!file) return;
      const settings = file.size <= MAX_DATA_BYTES ? store.importData(await file.text()) : null;
      picker.value = "";
      if (!settings) return (status.textContent = t("This file could not be loaded. Use one you downloaded here."));
      // Only the settings this page has, with a value of the same kind.
      await changeLook(Object.fromEntries(Object.entries(settings).filter(([name, value]) => Object.hasOwn(prefs.values, name) && typeof value === typeof prefs.values[name])));
      wear();
      drawMenus();
      root.querySelector("#data-status")?.replaceChildren(t("Your data is now in this browser."));
    },
  });
  status.id = "data-status";
  const download = () => {
    const url = URL.createObjectURL(new Blob([store.exportData(prefs.values)], { type: "application/json" }));
    el("a", { href: url, download: "trialquest-data.json" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return el(
    "section",
    {},
    el("h2", {}, "Your data"),
    el("p", {}, "Download a copy to keep it or to move it to another device. Loading a copy adds to what is here."),
    el("div", { class: "actions" }, secondary("Download my data", download), secondary("Load my data", () => picker.click()), picker),
    // With an account, signing out and deleting it are on the Account page.
    !account.user &&
      deleteButton("Delete everything", () => {
        store.deleteEverything();
        location.assign("/#play");
        location.reload();
      }),
    status,
  );
}

function privacy() {
  return el(
    "div",
    { class: "page privacy-page" },
    topBar(),
    title("Privacy"),
    el("p", { class: "intro" }, "In short: what TrialQuest does with what you give it."),
    PRIVACY.filter(([, , needsAccounts]) => !needsAccounts || account.enabled).map(([heading, text]) => el("section", {}, el("h2", {}, heading), el("p", {}, heading === "Questions" ? el("a", { href: "https://github.com/NormalGuy749/trialquest/issues", target: "_blank", rel: "noopener" }, text) : text))),
    yourData(),
  );
}

// An empty page always says what to do next.
const blank = (heading, text, button) =>
  el("div", { class: "blank" }, el("div", { class: "say" }, chameleon(), el("div", { class: "bubble" }, el("h2", {}, heading), el("p", {}, text))), button);

// --- Review and progress ------------------------------------------------------

function review() {
  const misses = store.due();
  const resting = store.read().misses.length > 0;
  const left = store.savedGames().find(({ local, topicKey }) => local && !topicKey);
  const topics = Object.groupBy ? Object.groupBy(misses, ({ topic }) => topic) : { [t("All topics")]: misses };
  return el(
    "div",
    { class: "page wide review" },
    topBar(),
    title("Review your misses"),
    misses.length > 0
      ? [
          el("p", { class: "privacy" }, "These are the questions where you missed the reason. Get it right on two different days and the question leaves this list."),
          el(
            "div",
            { class: "cols" },
            el(
              "section",
              { class: "panel" },
              el(
                "ul",
                { class: "rows" },
                Object.entries(topics).map(([name, list]) => el("li", {}, raw(name), el("span", { class: "tag" }, count(list.length, "question")))),
              ),
            ),
            el("section", { class: "panel" }, lengthPicker(), el("div", { class: "actions" }, primary("Start the review", startReview), left && secondary(t("Keep going with {name}", { name: left.name }), () => resume(left)))),
          ),
        ]
      : blank("Nothing to review", resting ? "You got these reasons right today. They come back tomorrow, to check that you still remember." : "When you miss a reason, the question waits for you here.", primary("Play a game", () => go("home"))),
    rest(),
  );
}

function progress() {
  const { topics, mistakes, points, notes: saved } = store.read();
  const rows = Object.entries(topics).sort(([, a], [, b]) => b.when - a.when);
  // The name of a topic plays it, when there is still a deck behind it.
  const named = ([id, { title: name }]) => {
    const note = saved.find((other) => other.id === id);
    const play = note ? () => newQuestions(note) : samples.some((sample) => sample.id === id) && (() => startSample(id));
    if (!play) return raw(name);
    const button = link(raw(name), play);
    button.setAttribute("aria-label", t("Play {name}", { name }));
    return button;
  };
  // A bar from one or two questions would look like a pattern and say nothing.
  const fooled = Object.entries(mistakes).filter(([, { seen }]) => seen >= 3).sort(([, a], [, b]) => b.missed / b.seen - a.missed / a.seen);
  const row = (name, share, text, tip) => el("li", {}, el("span", {}, name), meter(share), el("small", {}, text), tip && el("p", {}, tip));
  return el(
    "div",
    { class: "page wide" },
    topBar(),
    el("div", { class: "head" }, title("Your progress"), stats()),
    el("p", { class: "alert", role: "alert" }, homeError),
    stats() && el("p", { class: "privacy" }, "One missed day a week does not break your streak."),
    rows.length === 0 && blank("Nothing here yet", "Play your first game and I will remember what you know.", primary("Play a game", () => go("home"))),
    el(
      "div",
      { class: "cols" },
      rows.length > 0 &&
        el(
          "section",
          { class: "panel" },
          el("h2", {}, "Topics you can explain"),
          el("ul", { class: "bars" }, rows.map((entry) => row(named(entry), known(entry[1]) / entry[1].recent.length, t("{n} of your last {all}", { n: known(entry[1]), all: entry[1].recent.length })))),
        ),
      rows.length > 0 &&
        el(
          "section",
          { class: "panel" },
          el("h2", {}, "Mistakes that fool you"),
          fooled.length > 0
            ? el("ul", { class: "bars fooled" }, fooled.map(([type, { seen, missed }]) => row(ERROR_NAMES[type], missed / seen, missed ? t("{n} of {all}", { n: missed, all: seen }) : "Never", missed > 0 && TIPS[type])))
            : el("p", {}, "Play more to find your weak spot."),
        ),
    ),
    (points > 0 || rows.length > 0 || store.savedGames().length > 0) &&
      deleteButton("Delete my progress", () => {
        store.reset();
        render();
      }),
    rest(),
  );
}

// --- Account --------------------------------------------------------------------

const GIFTS = `A free account saves them on all your devices. You also get ${store.WELCOME_POINTS} points and 10 games a day from your notes instead of 4.`;
const where = () => (store.member() ? "in your account" : "only in this browser");
const MIN_PASSWORD = 10;

// The backs you can choose, and how many cards you need to win first.
const BACKS = { plain: ["Plain", 0], stripes: ["Stripes", 0], leaves: ["Leaves", 5], scales: ["Scales", 12], night: ["Night", 25] };

// The steps: "create", "enter", "confirm" (the code of a new account), "forgot", "recover" (its code) and "password".
const blankForm = (step) => ({ step, email: "", password: "", note: "", error: "" });
let form = blankForm("create");

function openAccount(step, changes = {}) {
  form = { ...blankForm(step), ...changes };
  go("account");
}

const FORMS = {
  create: {
    heading: "Create your account",
    intro: GIFTS.replace("saves them", "saves your cards and your notes"),
    button: "Create my account",
    fields: ["email", "new-password", "age"],
    async send({ email, password }) {
      await accounts.create(email, password);
      openAccount("confirm", { email });
    },
    links: [["I already have an account", "enter"]],
  },
  enter: {
    heading: "Sign in",
    button: "Sign in",
    fields: ["email", "current-password"],
    send: ({ email, password }) => accounts.enter(email, password),
    links: [["I forgot my password", "forgot"], ["Create an account", "create"]],
  },
  confirm: {
    heading: "Check your email",
    intro: "We sent you a code with 6 numbers. If it does not arrive, look in your spam. If you already had an account, no code comes: sign in.",
    button: "Confirm",
    fields: ["code"],
    send: ({ email, code }) => accounts.confirm(email, code, "signup"),
    links: [["Sign in", "enter"], ["Start again", "create"]],
  },
  forgot: {
    heading: "Forgot your password?",
    intro: "Write your email and we will send you a code to choose a new one.",
    button: "Send the code",
    fields: ["email"],
    async send({ email }) {
      await accounts.forgot(email);
      openAccount("recover", { email });
    },
    links: [["Back to sign in", "enter"]],
  },
  recover: {
    heading: "Choose a new password",
    intro: "If there is an account with that email, it has just got a code with 6 numbers.",
    button: "Save the new password",
    fields: ["code", "new-password"],
    async send({ email, code, password }) {
      // The code works only once. If the password fails after it, only the password is missing.
      await accounts.confirm(email, code, "recovery");
      form = { ...blankForm("password"), email };
      await accounts.choosePassword(password);
      openAccount("enter");
    },
    links: [["Ask for another code", "forgot"]],
  },
  password: {
    heading: "Choose a new password",
    button: "Save the new password",
    fields: ["new-password"],
    async send({ password }) {
      await accounts.choosePassword(password);
      openAccount("enter");
    },
    links: [],
  },
};

function accountField(kind) {
  const input = (props) => el("input", { required: true, ...props });
  const row = (text, node, help) => [el("label", { for: node.id }, text), node, help && el("p", { class: "privacy", id: `${node.id}-help` }, help)];
  if (kind === "email") {
    const email = input({ id: "email", name: "email", type: "email", autocomplete: "email", maxlength: 254 });
    email.value = form.email;
    return row("Email", email);
  }
  if (kind === "code") {
    return row("Code", input({ id: "code", name: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "\\s*[0-9]{6}\\s*", title: "The 6 numbers of the email" }));
  }
  if (kind === "age") return el("label", { class: "check" }, input({ type: "checkbox", name: "age" }), "I am 14 or older.");
  const isNew = kind === "new-password";
  const password = input({ id: "password", name: "password", type: "password", autocomplete: kind, minlength: isNew && MIN_PASSWORD, maxlength: 72, "aria-describedby": isNew && "password-help" });
  const show = link("Show password", () => {
    const hidden = password.type === "password";
    password.type = hidden ? "text" : "password";
    show.textContent = hidden ? "Hide password" : "Show password";
  });
  return [...row("Password", password, isNew && `At least ${MIN_PASSWORD} characters. Three words you can remember work well.`), el("p", {}, show)];
}

function accountPage() {
  if (!account.enabled) return el("div", { class: "page" }, topBar(), title("Account"), el("p", {}, "Accounts are not available right now. You can play without one."));
  return account.user && form.step !== "password" ? memberPage() : accountForm();
}

function accountForm() {
  const { step } = form;
  const { heading, intro, button, fields, send, links } = FORMS[step];
  form.error ||= account.error;
  account.error = "";
  const alert = el("p", { class: "alert", role: "alert" }, form.error);
  const submitButton = el("button", { class: "primary" }, button);
  const working = async (action) => {
    if (submitButton.getAttribute("aria-disabled")) return;
    submitButton.setAttribute("aria-disabled", "true");
    alert.textContent = "";
    try {
      await action();
    } catch (error) {
      form.error = error.message;
      if (form.step === step) alert.textContent = error.message;
      else if (view === "account") render();
    }
    submitButton.removeAttribute("aria-disabled");
  };
  const submit = (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    if (values.email) form.email = values.email.trim();
    working(() => send({ ...values, email: form.email, code: values.code?.trim() }));
  };
  const google = account.google && ["create", "enter"].includes(form.step) && [
    el("p", {}, secondary("Continue with Google", () => working(accounts.withGoogle))),
    el("p", { class: "privacy" }, form.step === "create" ? "With Google you also say that you are 14 or older. Or use your email:" : "Or use your email:"),
  ];
  return el(
    "div",
    { class: "page" },
    topBar(),
    title(heading),
    intro && el("p", { class: "intro" }, intro),
    google,
    el("form", { class: "notes-form account", onsubmit: submit }, fields.flatMap(accountField), alert, el("div", { class: "actions" }, submitButton)),
    el("p", { class: "links" }, links.map(([text, step]) => link(text, () => openAccount(step, { email: form.email })))),
    el("p", { class: "privacy" }, ...whatWeKeep()),
  );
}

const whatWeKeep = () => [
  "We keep your email, your notes and your progress so that you can use them on another device. Supabase stores them for us. Nobody else can see them in the app, and you can delete everything from this page. ",
  link("Read the privacy page", () => go("privacy")),
];

const SAVED = {
  yes: "Your progress is saved.",
  saving: "Saving…",
  no: "Your last changes are not saved yet. I will keep trying.",
  full: "Your account is full. Delete some notes to keep saving.",
};

function memberPage() {
  const alert = el("p", { class: "alert", role: "alert" });
  let sure = false;
  const signOut = async () => {
    try {
      await accounts.leave({ force: sure });
      openAccount("enter");
    } catch (error) {
      sure = true;
      alert.textContent = error.message;
    }
  };
  const remove = async () => {
    try {
      await accounts.remove();
      openAccount("create");
    } catch (error) {
      alert.textContent = error.message;
    }
  };
  return el(
    "div",
    { class: "page member" },
    topBar(),
    el("div", { class: "head" }, title("Your account"), stats()),
    el("p", {}, account.user.email),
    el("p", { class: "privacy", id: "saved", role: "status" }, SAVED[account.saved]),
    outfit(),
    sharedSection(),
    alert,
    el("div", { class: "actions" }, secondary("Sign out", signOut), deleteButton("Delete my account and everything in it", remove)),
    el("p", { class: "privacy" }, "When you sign out, your progress leaves this browser and stays in your account. ", ...whatWeKeep()),
  );
}

// The decks that this account shares, with a way to stop.
function sharedSection() {
  const section = el("section", { class: "shared" });
  accounts
    .sharedList()
    .then((rows) => {
      if (rows.length === 0) return;
      section.append(
        el("h2", {}, "Your shared decks"),
        el(
          "ul",
          { class: "rows" },
          rows.map(({ id, title: name, created_at: made }) => {
            const row = el("li", {});
            const until = new Date(Date.parse(made) + 30 * 86400000).toLocaleDateString("en", { day: "numeric", month: "long" });
            row.append(
              el("div", {}, el("h3", {}, name), el("p", {}, `The link works until ${until}.`)),
              deleteButton("Stop sharing", async () => {
                await accounts.unshare(id).catch(() => {});
                row.remove();
              }),
            );
            return row;
          }),
        ),
      );
    })
    .catch(() => {});
  return section;
}

// --- Tutorial -----------------------------------------------------------------

// Three parts: a round that plays itself, a short game of your own, and a few questions about you.
const TUTORIAL_PARTS = 3;
let tutorialError = "";
let demoRun = 0;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAILY = [5, 10, 20];
const READING = {
  standard: ["As it is", {}],
  large: ["Large letters", { size: "large" }],
  easy: ["Easy-to-read font", { font: "easy" }],
  focus: ["Focus mode: one thing at a time", { focus: "on" }],
};

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const examDay = (date) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);

// Whatever the account sent, only these four plain values are used.
function profile() {
  const saved = store.read().profile;
  if (!saved || typeof saved !== "object") return null;
  return {
    exam: DATE.test(saved.exam) && !Number.isNaN(examDay(saved.exam)) ? saved.exam : "",
    daily: DAILY.includes(saved.daily) ? saved.daily : 0,
    reading: saved.reading in READING ? saved.reading : "standard",
  };
}

// What the two questions of the tutorial are for: a suggestion for today, with one button.
function plan() {
  const me = profile();
  if (!me || (!me.exam && !me.daily)) return null;
  const examIn = me.exam && examDay(me.exam) >= store.today() ? examDay(me.exam) - store.today() : null;
  const { topics, notes: saved } = store.read();
  const decks = [...saved.map((note) => ({ id: note.id, name: note.title, note, own: true })), ...decksHere().map(({ id, title: name }) => ({ id, name }))];
  const { left, pick, id, count: questions } = store.studyPlan({
    daily: me.daily || 10,
    examIn,
    seconds: store.playedToday(),
    misses: store.due().length,
    decks: decks.map((deck) => ({ ...deck, share: topics[deck.id] ? known(topics[deck.id]) / topics[deck.id].recent.length : null })),
  });
  const deck = decks.find((other) => other.id === id);
  const when = examIn === null ? "" : examIn === 0 ? t("Your exam is today. ") : t("Your exam is in {days}. ", { days: count(examIn, "day") });
  const time = left ? t("{minutes} left of your {all} for today.", { minutes: count(left, "minute"), all: me.daily || 10 }) : t("You have played your {minutes} for today.", { minutes: count(me.daily || 10, "minute") });
  const play = () => (pick === "review" ? startReview(questions) : pick === "notes" ? newNotes() : deck.note ? newQuestions(deck.note, questions) : startSample(deck.id, questions));
  const what =
    pick === "review" ? t("Win back {cards}", { cards: count(questions, "missed card") }) : pick === "notes" ? t("Add your exam notes") : deck && t("Play {n} questions of {name}", { n: questions, name: deck.name });
  return el(
    "section",
    { class: "strip plan", "data-pick": pick || "" },
    el("span", { class: "mark good", "aria-hidden": "true" }, icon(left ? "flame" : "tick")),
    el("div", {}, el("h2", {}, left ? "Today" : "Done for today"), el("p", {}, `${when}${time} `, link("Change", () => openTutorial(1))), left > 0 && deck?.note && el("p", {}, "The AI writes new questions for this one.")),
    (left > 0 || pick === "notes") && what && secondary(what, play),
  );
}

function openTutorial(step) {
  tutorialStep = step;
  tutorialError = "";
  go("tutorial");
}

function finishTutorial() {
  store.update((state) => (state.tutorial = true));
  tutorialStep = 0;
  go("home");
}

// An example that plays by itself: a hand taps the cards, and the part to look at is the one that is not dimmed.
// It is clearly marked as an example, so that nobody tries to play it.
function demo() {
  const run = ++demoRun;
  const label = el("small", {});
  const message = el("span", {});
  const caption = el("p", { class: "caption", role: "status" }, label, message);
  const cam = chameleon("idle", "sit");
  const question = el("div", { class: "pc ask" }, el("p", { class: "big" }, "The Moon makes its own light."), el("p", { class: "hint" }, "True or false?"));
  const slots = [0, 1].map(() => el("div", { class: "slot" }));
  const hand = el("div", { class: "hand" });
  const pointer = el("span", { class: "pointer", "aria-hidden": "true" }, icon("pointer"), el("i", {}));
  const board = el("div", { class: "board" }, el("div", { class: "first" }, question, el("div", { class: "perch" }, cam)));
  const stage = el("div", { class: "stage", inert: true, "aria-hidden": "true" }, board, hand, pointer);
  let paused = false;
  const pauseButton = link("Pause", () => {
    paused = !paused;
    pauseButton.textContent = t(paused ? "Go on" : "Pause");
  });
  const box = el("div", { class: "demo" }, el("span", { class: "tag" }, "Example: just watch"), pauseButton, caption, stage);
  const areas = { question, answer: slots[0], why: slots[1], hand };
  const deal = (texts) => {
    const cards = texts.map((text) => el("button", { class: handClass(texts.map((other) => t(other))), type: "button", tabindex: -1 }, el("b", {}, text)));
    hand.className = texts.length === 2 ? "hand even" : "hand";
    hand.replaceChildren(...cards);
    return cards;
  };
  const alive = () => run === demoRun && box.isConnected;
  // Without animations nothing moves, but the time to read is the same.
  const pause = async (ms) => {
    await wait(ms);
    while (paused && alive()) await wait(200);
  };
  const look = (...names) => {
    for (const [name, node] of Object.entries(areas)) node.classList.toggle("dim", names.length > 0 && !names.includes(name));
  };
  const step = (number, text, ...names) => {
    label.textContent = t("Step {n} of 4", { n: number });
    message.textContent = t(text);
    look(...names);
  };
  // The hand goes to the card, and taps it.
  const tap = async (card) => {
    if (!moves()) return pause(1500);
    // On a phone, the card can be under the menu.
    const hidden = card.getBoundingClientRect().bottom - (innerHeight - 90);
    if (hidden > 0) scrollBy({ top: hidden + 110, behavior: "smooth" });
    const [from, to] = [stage.getBoundingClientRect(), card.getBoundingClientRect()];
    pointer.style.translate = `${to.left - from.left + to.width * 0.55 - 10}px ${to.top - from.top + to.height * 0.82 - 5}px`;
    pointer.classList.add("on");
    await pause(900);
    pointer.classList.add("tap");
    await pause(300);
    card.classList.add("lift");
    await pause(300);
    pointer.classList.remove("tap");
  };
  const place = (slot, text, label) => {
    const card = played("good", label, text);
    slot.replaceChildren(card);
    slot.classList.remove("dim");
    board.append(slot);
    if (moves()) card.animate([{ transform: "translateY(160px) rotate(5deg)", opacity: 0.2 }, { transform: "none", opacity: 1 }], { duration: 450, easing: "cubic-bezier(0.2, 1.1, 0.4, 1)" });
    return pause(800);
  };
  (async () => {
    const answers = deal(["True", "False"]);
    step(1, "I ask a question.", "question");
    await pause(2600);
    if (!alive()) return;
    step(2, "You play your answer: this card.", "hand");
    await pause(600);
    await tap(answers[1]);
    if (!alive()) return;
    await place(slots[0], t("False"), "Right, it is false");
    if (!alive()) return;
    const reasons = deal(["The Moon is too cold to shine", "The Moon only reflects the light of the Sun", "The stars light it up at night"]);
    step(3, "Then comes the reason. That is the part that counts. In a real game, you also write some in your own words.", "question", "hand", "answer");
    await pause(2800);
    if (!alive()) return;
    await tap(reasons[1]);
    if (!alive()) return;
    await place(slots[1], t("The Moon only reflects the light of the Sun"), "Right");
    if (!alive()) return;
    pointer.classList.remove("on");
    setMood(cam, "happy");
    hand.replaceChildren(
      el("div", { class: "proof" }, el("div", { class: "paper" }, el("dl", {}, el("div", {}, el("dt", {}, "In the notes"), el("dd", {}, el("q", {}, "The Moon does not make light: it reflects the light of the Sun."))), el("div", {}, el("dt", {}, "Points"), el("dd", {}, "+3: you got the answer and the reason"))))),
    );
    step(4, "You knew why, so you keep the card. If you miss it, it comes back later.");
    pauseButton.remove();
    // On a phone, the button to go on is above: back to it, unless the student has already taken over.
    let touched = false;
    for (const name of ["pointerdown", "wheel", "keydown"]) addEventListener(name, () => (touched = true), { once: true, passive: true });
    await wait(5000);
    if (alive() && !touched) scrollTo({ top: 0, behavior: moves() ? "smooth" : "instant" });
  })();
  return box;
}

function tutorial() {
  return tutorialStep === 0 ? watchPage() : aboutYouPage();
}

function watchPage() {
  const start = async (button) => {
    const paused = store.savedGames().find((left) => left.tutorial);
    if (paused) return resume(paused);
    button.setAttribute("aria-disabled", "true");
    tutorialError = "";
    try {
      const quest = await request(`/api/samples/first-steps${language() === "en" ? "" : `-${language()}`}`, { method: "POST" });
      if (view === "tutorial") startGame(quest, { isSample: true, topicKey: "first-steps", tutorial: true });
    } catch (error) {
      tutorialError = error.message;
      if (view === "tutorial") render({ keepFocus: true });
    }
  };
  const play = primary("Play a round myself", () => start(play));
  // Straight to the example notes: a written reason that the AI reads.
  const realGame = () => {
    finishTutorial();
    playExample();
  };
  return el(
    "div",
    { class: "page tutorial watch" },
    topBar(),
    el("p", { class: "steps-left" }, t("{n} of {all}", { n: 1, all: TUTORIAL_PARTS })),
    title("Watch an example"),
    el("p", {}, "It plays by itself: just watch. Then you play a real one."),
    // Above the example, which grows while it plays and would move the buttons.
    el("div", { class: "actions" }, play, secondary("Skip to a real game", realGame), link("Watch again", () => render({ keepFocus: true })), link("Skip", finishTutorial)),
    el("p", { class: "alert", role: "alert" }, tutorialError),
    demo(),
  );
}

function aboutYouPage() {
  const me = profile() ?? { exam: "", daily: 10, reading: "standard" };
  const radios = (name, choices, current) =>
    Object.entries(choices).map(([value, text]) => {
      const input = el("input", { type: "radio", name, value });
      input.checked = String(current) === value;
      return el("label", {}, input, text);
    });
  const exam = el("input", { id: "exam", name: "exam", type: "date", min: new Date().toLocaleDateString("en-CA"), max: `${new Date().getFullYear() + 5}-12-31` });
  exam.value = me.exam;
  const submit = (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const date = DATE.test(data.exam) && !Number.isNaN(examDay(data.exam)) ? data.exam : "";
    const mine = { exam: date, daily: Number(data.daily), reading: data.reading in READING ? data.reading : "standard" };
    if (mine.reading !== me.reading) prefs.set({ size: "normal", font: "standard", focus: "off", ...READING[mine.reading][1] });
    store.update((state) => Object.assign(state, { profile: mine, tutorial: true }));
    tutorialStep = 0;
    go("home");
    // The notes stay on top: the plan made from these answers is brought into sight.
    root.querySelector(".plan")?.scrollIntoView({ block: "center" });
  };
  return el(
    "div",
    { class: "page tutorial" },
    topBar(),
    el("p", { class: "steps-left" }, t("{n} of {all}", { n: 3, all: TUTORIAL_PARTS })),
    title("Now, a bit about you"),
    el("p", {}, "I use this to help you plan. You can skip any question, and change it later."),
    el(
      "form",
      { class: "about", onsubmit: submit },
      el("label", { for: "exam" }, "When is your next exam?"),
      exam,
      el("p", { class: "privacy" }, "Leave it empty if there is none."),
      el("fieldset", { class: "pills" }, el("legend", {}, "How much do you want to play?"), radios("daily", Object.fromEntries(DAILY.map((n) => [n, t("{n} minutes a day", { n })])), me.daily || 10)),
      el("fieldset", { class: "pills" }, el("legend", {}, "How do you read best?"), radios("reading", Object.fromEntries(Object.entries(READING).map(([key, [text]]) => [key, text])), me.reading)),
      el("p", { class: "privacy" }, "It stays in this browser."),
      el("div", { class: "actions" }, el("button", { class: "primary" }, "Choose a topic"), link("Skip", finishTutorial)),
    ),
  );
}

// How many questions a game has. A saved value that makes no sense counts as five.
const MIN_QUESTIONS = 3;
const MAX_QUESTIONS = 20;
const howMany = () => Math.min(MAX_QUESTIONS, Math.max(MIN_QUESTIONS, Math.round(prefs.values.count) || 5));

// Which reasons are written, as the student chose. "some" is one in three, from the second card: the others are picked.
const WRITING = { some: "A few", all: "All of them", none: "None, I just pick" };
const writes = (index) => ({ all: true, none: false })[prefs.values.write] ?? index % 3 === 1;

function writingPicker() {
  const chosen = Object.hasOwn(WRITING, prefs.values.write) ? prefs.values.write : "some";
  const options = Object.entries(WRITING).map(([value, text]) => el("option", { value, selected: value === chosen }, text));
  return [el("label", { for: "write" }, "Reasons you write yourself"), el("select", { id: "write", onchange: ({ target }) => prefs.set({ write: target.value }) }, ...options)];
}

function lengthPicker() {
  const shown = el("output", { for: "count" }, String(howMany()));
  const input = el("input", {
    id: "count",
    type: "range",
    min: MIN_QUESTIONS,
    max: MAX_QUESTIONS,
    step: 1,
    value: howMany(),
    oninput: () => {
      shown.textContent = input.value;
      prefs.set({ count: Number(input.value) });
      document.querySelector(".make")?.replaceChildren(makeLabel());
    },
  });
  return el("div", { class: "length" }, el("label", { for: "count" }, "Number of questions: ", shown), input, ...writingPicker());
}

const makeLabel = () => t("Make {n} questions", { n: howMany() });

// The form where notes become a game. It is the center of the home page, and also the page to edit a deck.
function notesForm(back) {
  const alert = el("p", { class: "alert", role: "alert" }, notes.error);
  const change = (changes) => {
    Object.assign(notes, { error: "" }, changes);
    go(back);
  };
  // Text files are read here and go into the box, after what is already there. The others go to the server.
  const take = async (file) => {
    if (!/\.(txt|md)$/i.test(file.name)) return change({ file });
    if (file.size > MAX_OFFICE_BYTES) return (alert.textContent = t("This file is too big: it is over 8 MB. Paste the part you need."));
    const text = [notes.text.trim(), (await file.text()).trim()].filter(Boolean).join("\n\n");
    Object.assign(notes, { text, file: null, error: "" });
    keepDraft();
    if (view === back) go(back);
  };
  const picker = el("input", {
    type: "file",
    accept: FILE_TYPES,
    hidden: true,
    onchange: () => picker.files[0] && take(picker.files[0]),
  });
  const dragsFile = (event) => event.dataTransfer.types.includes("Files") && (event.preventDefault(), true);
  const submit = (event) => {
    event.preventDefault();
    if (!notes.file && !notes.text.trim()) alert.textContent = t("Paste your notes first.");
    else if (!notes.file && notes.text.length > MAX_CHARS) alert.textContent = t(TOO_LONG);
    else if (notes.file && notes.file.size > (/\.pdf$/i.test(notes.file.name) ? MAX_PDF_BYTES : MAX_OFFICE_BYTES)) {
      alert.textContent = t(/\.pdf$/i.test(notes.file.name) ? "This PDF is too big: it is over 2 MB. Paste the part you need." : "This file is too big: it is over 8 MB. Paste the part you need.");
    } else startOwnNotes();
  };
  const textarea = el("textarea", {
    id: "notes",
    "aria-describedby": "notes-help",
    placeholder: "Paste your notes: at least 8 full sentences",
    spellcheck: "false",
    // No maxlength: the browser would cut a long paste without a word.
    oninput: () => {
      notes.text = textarea.value;
      keepDraft();
      counter.textContent = written();
      alert.textContent = textarea.value.length > MAX_CHARS ? t(TOO_LONG) : "";
    },
  });
  textarea.value = notes.text;
  const numbers = language() === "pt" ? "pt-PT" : language(); // plain "pt" counts the way Brazil does
  const written = () => t("{n} of {all} characters", { n: textarea.value.length.toLocaleString(numbers), all: MAX_CHARS.toLocaleString(numbers) });
  const counter = el("p", {}, written());
  const name = el("input", { id: "note-title", type: "text", maxlength: 60, placeholder: "For example: Biology, unit 3", oninput: () => {
    notes.title = name.value;
    keepDraft();
  } });
  name.value = notes.title;
  const keep = () => {
    if (!notes.text.trim()) return (alert.textContent = t("Paste your notes first."));
    if (notes.text.length > MAX_CHARS) return (alert.textContent = t(TOO_LONG));
    if (!keepNote(notes.title.trim() || t("My notes"))) return (alert.textContent = t(NOT_SAVED));
    go("library");
  };

  const source = notes.file
    ? [
        el("p", {}, "Your file: ", el("strong", {}, raw(notes.file.name))),
        link("Paste text instead", () => change({ file: null })),
      ]
    : [
        el("label", { for: "notes", class: "hidden-text" }, "Your notes"),
        el("div", { class: "field" }, textarea, counter),
      ];
  return el(
    "form",
    {
      class: "notes-form",
      onsubmit: submit,
      ondragover: dragsFile,
      ondrop: (event) => dragsFile(event) && event.dataTransfer.files[0] && take(event.dataTransfer.files[0]),
    },
    el("div", {}, source),
    picker,
    alert,
    el(
      "div",
      { class: "actions" },
      el("button", { class: "primary make" }, makeLabel()),
      secondary(notes.file ? "Choose another file" : "Upload a file", () => picker.click()),
      back === "home" && !notes.file && secondary("Try an example", playExample),
      // Its errors say "or play a ready-made deck", and they are not on this page.
      back === "notes" && notes.error && secondary("See the ready-made decks", showDecks),
      notes.id && secondary("Save and close", keep),
    ),
    // Always in sight: it says where the notes go.
    el("p", { class: "privacy", id: "notes-help" }, t("Sent to Groq to write the questions, and saved {where}. Leave out anything personal.", { where: t(where()) })),
    el(
      "details",
      { class: "options", open: notes.open ?? back === "notes", ontoggle: ({ target }) => (notes.open = target.open) },
      el("summary", {}, "Options"),
      el("div", {}, el("label", { for: "note-title" }, "Title (optional)"), name),
      lengthPicker(),
      el("p", {}, "Notes in English, Spanish, French, Italian, Portuguese or German, with at least 8 full sentences and up to 50,000 characters. PDF up to 2 MB and 10 pages, Word and PowerPoint up to 8 MB, PowerPoint up to 30 slides."),
    ),
  );
}

function notesPage() {
  return el("div", { class: "page" }, topBar(), title(notes.id ? "Edit your notes" : notes.file ? "Use your file" : "Add your notes"), notesForm("notes"));
}

const SLOW_MS = 15000;
// The two steps that really happen. There is no progress to show, so none is made up.
function loading() {
  const time = el("p", {}, "It usually takes about 10 seconds.");
  setTimeout(() => (time.textContent = t("Still working. When many people are playing, it can take a minute.")), SLOW_MS);
  const steps = el("p", {}, "One AI writes the questions and another checks them against your notes.");
  return el("div", { class: "page loading", role: "status" }, el("div", { class: "say" }, chameleon(), el("div", { class: "bubble" }, title("Thinking of hard questions…"), steps, time)));
}

// `topicKey` is the id of the ready-made topic or of the saved note.
function startGame(quest, { isSample, topicKey, local = false, tutorial = false, notice = "" }) {
  store.update((state) => (state.tutorial = true));
  game = { quest, isSample, topicKey, local, tutorial, index: 0, log: [], reported: new Set(), score: 0, moved: Date.now(), cardsBefore: store.read().cards.length };
  openQuestion(notice);
  keepGame();
}

// `moved` is the last time the server heard of this game: it forgets it one hour later.
function keepGame() {
  const { quest, isSample, topicKey, local, tutorial, index, log, stage, first, played, reasons, text, cardsBefore, moved: at } = game;
  const name = isSample || local ? quest.topic : notes.title;
  store.saveGame({ at, name, quest, isSample, topicKey, local, tutorial, index, log, stage, first, played, reasons, text, cardsBefore });
}

function resume({ at, name, quest, isSample, topicKey, local = false, tutorial = false, index, log, stage, first, played, reasons, text = "", cardsBefore }) {
  if (!isSample && !local) notes = { ...blankNotes(), ...(store.read().notes.find(({ id }) => id === topicKey) ?? { id: topicKey, title: name }) };
  const score = log.reduce((sum, entry) => sum + entry.points, 0);
  game = { quest, isSample, topicKey, local, tutorial, index, log, reported: new Set(), score, moved: at, cardsBefore };
  if (stage === "done") {
    if (isLast()) return finish();
    game.index += 1;
  }
  openQuestion();
  if (stage === "why" || stage === "explain") {
    Object.assign(game, { stage, first, played, reasons, text });
    render();
  }
  keepGame();
  if (!local) writeMore(game);
}

function openQuestion(notice = "") {
  game.since = game.drawn = Date.now();
  warmUp();
  Object.assign(game, { stage: "answer", mood: "idle", choice: null, shown: 0, first: null, reasons: null, text: "", notice, end: null, spots: [], landed: null });
  go("round");
}

async function startSample(id, length = howMany()) {
  const from = view;
  await opened(async () => {
    try {
      const quest = await request(`/api/samples/${id}?count=${length}&seen=${store.toRepeat(id)}`, { method: "POST" });
      if (view === from) startGame(quest, { isSample: true, topicKey: id });
    } catch (error) {
      homeError = error.message;
      if (view === from) go(from);
    }
  });
}

const NOT_SAVED = "This browser did not let us save your notes.";

function keepNote(name) {
  const draft = notes.id;
  // The same notes pasted again are the same deck, not a second one with the same name.
  const twin = !notes.id && store.read().notes.find(({ text }) => text === notes.text);
  if (twin) [notes.id, name] = [twin.id, notes.title.trim() || twin.title];
  notes.id ??= `note-${Date.now()}`;
  notes.title = name;
  const saved = store.saveNote({ id: notes.id, title: name, text: notes.text });
  if (saved) store.dropDraft(draft, notes.text);
  return saved;
}

// The student went somewhere else while the game was being made: it is saved, to keep going with it later.
function saveForLater(quest, sent) {
  const id = sent.id ?? `note-${Date.now()}`;
  const name = sent.title.trim() || quest.topic;
  const text = quest.notes ?? sent.text;
  if (!store.saveNote({ id, title: name, text })) return;
  store.dropDraft(sent.id, sent.text);
  if (notes.id === sent.id && notes.text === sent.text) notes = blankNotes();
  store.saveGame({ at: Date.now(), name, quest, isSample: false, topicKey: id, index: 0, log: [], stage: "answer", cardsBefore: store.read().cards.length });
  // Drawn again so that it shows, but never under somebody who is typing.
  if (["home", "library"].includes(view)) redraw();
}

const mix = (list) => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

// The browser already knows these answers: only the written reason goes to the server, for the AI to read it.
// Buttons call it with their click event, so only a number is a length. The newest misses are the ones of the last game.
function startReview(length, newest = false) {
  const misses = store.due();
  const chosen = (newest ? misses.reverse() : misses).slice(0, typeof length === "number" ? length : howMany());
  if (chosen.length === 0) return go("review");
  startGame({ topic: t("Review"), questions: shuffled(chosen) }, { local: true });
}

// The same questions with their cards in another order.
const shuffled = (saved) =>
  saved.map((question) => ({
    ...question,
    options: ["TRUE_FALSE", "FIND_MISTAKE"].includes(question.kind) ? question.options : mix(question.options),
    reasons: mix(question.reasons),
  }));

// The question in words, for the AI that reads the reason. The server says the same in its own games.
const statementOf = ({ kind, prompt, options }) =>
  ({ TRUE_FALSE: `True or false: ${prompt}`, FIND_FALSE: `Which of these sentences is false? ${options.join(" / ")}`, FIND_MISTAKE: `Which part of this false sentence is a mistake? ${prompt}` })[kind] ?? prompt;

const READING_MS = 25000;
const MAX_UNREAD = 2; // reasons in a row that the AI could not read: after them, the student picks from the start

async function localReply({ index, step, choice, write, text, skip }) {
  const asked = game;
  const { reasons, reason, quote, before = "", after = "", error_type, ...question } = asked.quest.questions[index];
  const { options, answer } = question;
  if (step === "answer") {
    const right = options.indexOf(answer);
    return { reasons: !write || asked.unread >= MAX_UNREAD ? reasons : null, right, correct: choice === right };
  }
  const told = { reasons, reason, quote, before, after, error_type, right: reasons.indexOf(reason) };
  if (step === "why") return { ...told, correct: choice === told.right };
  if (skip) return { ...told, understood: "", missing: "", verdict: "NOT_YET" };
  const body = { statement: statementOf(question), answer, reason, quote, text, language: tongue() };
  const read = await post("/api/explain", body, { signal: AbortSignal.timeout(READING_MS) }).catch(() => ({}));
  asked.unread = VERDICTS[read.verdict] ? 0 : (asked.unread ?? 0) + 1;
  return asked.unread ? { reasons } : { ...read, ...told };
}

let latestAttempt = null;

// `spare` is the saved note, whose questions are played again if the AI cannot write new ones.
// What the AI wrote and what did not pass: the numbers are the real ones of this game.
const checksText = ({ written, thrown }) => t("The AI wrote {n} questions. The checks threw out {bad} of them, and you play the best ones.", { n: written, bad: thrown });

function behindTheGame() {
  const { checks } = game.quest;
  if (!checks) return null;
  return el(
    "section",
    { class: "weak" },
    el("h2", {}, "Behind this game"),
    el("p", {}, checksText(checks)),
    checks.example && el("p", {}, "This one did not pass, so you did not have to answer it: ", el("q", { lang: game.quest.language }, raw(checks.example))),
  );
}

async function startOwnNotes({ length = howMany(), spare = null, notice = "" } = {}) {
  const body = new FormData();
  if (notes.file) body.append("file", notes.file);
  else body.append("text", notes.text);
  body.append("count", length);
  // What has already come out, for the AI to ask about something else.
  const known = store.read().notes.find(({ id, text }) => id === notes.id || (!notes.file && text === notes.text));
  for (const { kind, quote } of known?.questions ?? []) body.append("asked", `${kind} ${quote}`);
  // The student may leave, or start again, before the answer arrives.
  const attempt = (latestAttempt = Symbol("attempt"));
  const stillWaiting = () => view === "loading" && latestAttempt === attempt;
  const sent = { ...notes };
  notes.error = "";
  go("loading");
  try {
    const quest = await request("/api/quest", { method: "POST", body, headers: await accounts.headers() });
    if (latestAttempt !== attempt) return;
    if (view !== "loading") return saveForLater(quest, sent);
    if (quest.notes) Object.assign(notes, { text: quest.notes, file: null });
    const saved = keepNote(notes.title.trim() || quest.topic);
    if (quest.planned < length) notice = t("Today's free AI quota only has room for {n} questions.", { n: quest.planned });
    if (quest.checks) notice ||= checksText(quest.checks);
    startGame(quest, { isSample: false, topicKey: notes.id, notice: saved ? notice : NOT_SAVED });
    writeMore(game);
  } catch (error) {
    if (!stillWaiting()) return;
    const kept = spare?.questions?.length ?? 0;
    if (kept >= MIN_QUESTIONS) return replay(spare, length, t("The AI can't write new questions right now, so these are the {n} you had saved.", { n: Math.min(kept, length) }));
    notes.error = error.message;
    go("notes");
  }
}

// --- Round --------------------------------------------------------------------

// Stages: "answer", then "explain" (write the reason) or "why" (pick it, when there is no AI to read it), and "done".
const current = () => game.quest.questions[game.index];
const fromSample = () => current().isSample ?? game.isSample;
// A review is all here from the start; a long game from your notes arrives in parts.
const total = () => game.quest.planned ?? game.quest.questions.length;
const isLast = () => game.index === total() - 1;
const rightAnswer = () => current().options[game.first.right];
// The language of the cards, which can be another one than the language of the page.
const tongue = () => current().language ?? game.quest.language;
const isOurs = (text) => current().kind === "TRUE_FALSE" && TRUE_OR_FALSE.includes(text);
const cardText = (text) => (isOurs(text) ? t(text) : text);
const face = (text) => el("b", { lang: isOurs(text) ? null : tongue() }, raw(cardText(text)));
const inNotes = (text) => el("span", { lang: tongue() }, raw(text));

// Focus mode shows one option at a time, so it asks about each one.
const CALM = {
  TRUE_FALSE: {},
  BEST_ANSWER: { calm: "Is this the right answer?", confirm: "This is the answer" },
  FIND_FALSE: { calm: "Is this sentence false?", confirm: "This one is false", next: "Next sentence" },
  FIND_MISTAKE: { calm: "Is the mistake in this part?", confirm: "The mistake is here", next: "Next part" },
};
CALM.WHAT_IF = CALM.BEST_ANSWER;

const asking = () =>
  game.stage === "answer"
    ? { options: current().options, next: "Next answer", ...CALM[current().kind] }
    : { options: game.reasons, calm: "Is this why?", confirm: "This is why", next: "Next reason" };

// The solved question, shown while the student thinks about why. `mark` highlights the answer; `ours` says that it is "True" or "False", which are translated.
function solved(mark) {
  const { kind, prompt, options } = current();
  const answer = rightAnswer();
  if (kind === "FIND_FALSE") return [`${answer} `, mark("False", true)];
  if (kind !== "FIND_MISTAKE") return [`${prompt} `, mark(answer, isOurs(answer))];
  return options.flatMap((piece, i) => [i === game.first.right ? mark(piece) : piece, " "]);
}

const solvedText = () => {
  const text = solved((part, ours) => (ours ? t(part) : part)).join("").trim();
  const full = current().kind === "FIND_MISTAKE" ? t("{text} The mistake: {part}", { text, part: rightAnswer().replace(/[,;:]$/, "") }) : text;
  return /[.!?]$/.test(full) ? full : `${full}.`;
};

async function send(path, body, button, alert) {
  if (button.getAttribute("aria-disabled")) return;
  const asked = game;
  const { index, stage } = game;
  const label = button.textContent;
  const hand = button.closest(".hand");
  const isCard = "card" in button.dataset;
  const stillHere = () => view === "round" && game === asked && game.index === index && game.stage === stage;
  button.setAttribute("aria-disabled", "true");
  if (isCard) hand.inert = true; // only one card can be played
  else button.textContent = t("Checking…");
  const said = root.querySelector("#reading");
  if (said && body.text) said.textContent = t("Checking…");
  alert.textContent = "";
  try {
    const reply = game.local ? await localReply({ index, ...body }) : await post(`/api/quest/${game.quest.quest_id}/${path}`, { index, ...body });
    if (stillHere()) receive(reply);
  } catch (error) {
    if (!stillHere()) return;
    if (error.status === 404) {
      store.forgetGame(game);
      return leave(error.message);
    }
    button.removeAttribute("aria-disabled");
    if (isCard) {
      hand.inert = false;
      button.focus();
    } else button.textContent = label;
    alert.textContent = error.message;
  }
}

const choose = (choice, button, alert) => {
  game.choice = choice;
  warmUp();
  // Where every card was, so that the one played can fly from there.
  game.spots = [...document.querySelectorAll(".hand [data-card]")].map((card) => {
    const { left, top, width, height } = card.getBoundingClientRect();
    return { left, top: top + scrollY, width, height };
  });
  send("answer", { step: game.stage, choice, write: game.tutorial || writes(game.index) }, button, alert);
};

const UNREAD = "The AI can't read your reason right now. Pick one instead.";

function receive(reply) {
  if (!game.tutorial) store.addTime((Date.now() - game.since) / 1000);
  game.since = game.moved = game.drawn = Date.now();
  // `given` is what the server got the first time, when its reply was lost and the student tried again.
  if (game.stage === "answer") {
    game.first = reply;
    game.played = reply.given ?? game.choice;
    game.reasons = reply.reasons;
    game.stage = reply.reasons ? "why" : "explain";
    // Most reasons are picked on purpose. Only when this one should be written did the AI fail or run out.
    const unread = reply.reasons && !game.tutorial && writes(game.index);
    const ranOut = unread && !game.local;
    game.notice = ranOut && !game.told ? "The AI can't read any more reasons today, so from now on you pick one." : unread && game.local ? UNREAD : "";
    game.told ||= ranOut;
    game.mood = reply.correct ? "nod" : "wince";
    game.landed = { step: 0, ...reply };
  } else if (!reply.quote) {
    // The AI could not read the written reason, so the student picks one instead.
    game.reasons = reply.reasons;
    game.notice = UNREAD;
    game.stage = "why";
    game.mood = "idle";
  } else {
    const why = reply.verdict ? VERDICTS[reply.verdict] : reply.correct ? "got" : "missed";
    if (reply.verdict) game.text = reply.given ?? game.text;
    game.end = { ...reply, why, picked: reply.verdict ? null : (reply.given ?? game.choice), points: store.grade(game.first.correct, why).points };
    // `shown` is kept as plain data, so that a saved game can be read back.
    game.log.push({ ...game.end, right: game.first.correct, solved: solvedText(), shown: solved((bold, ours) => ({ bold, ours })), language: tongue(), said: reply.verdict ? game.text.trim() : reply.reasons?.[game.end.picked] ?? game.reasons[game.end.picked] });
    game.reasons = reply.reasons ?? game.reasons;
    game.end.earned = remember();
    game.notice = "";
    game.stage = "done";
    game.mood = { got: "happy", partly: "nod", missed: "sad" }[why];
    game.landed = { step: 1, ...reply };
  }
  if (game.stage !== "done") game.choice = null;
  game.shown = 0;
  keepGame();
  const { mood } = game;
  const flies = game.landed && !inFocus();
  if (flies && moves()) game.mood = "idle"; // the face changes when the card lands
  render();
  if (game.landed) land(mood);
  Object.assign(game, { mood, landed: null });
}

// The whole question, with its solution, as it is kept to play it again.
function solvedQuestion() {
  const { kind, prompt, options } = current();
  const { reason, quote, before, after, error_type } = game.end;
  const number = game.local ? current().number : game.quest.numbers?.[game.index];
  const { topicKey, topic, isSample } = { topicKey: game.topicKey, topic: game.isSample ? game.quest.topic : notes.title, isSample: game.isSample, ...(game.local && current()) };
  return { topicKey, topic, isSample, number, language: tongue(), kind, prompt, options, answer: rightAnswer(), reasons: game.reasons, reason, quote, before, after, error_type };
}

// Saves the points, and the question in case it has to be reviewed. Returns what counts for the total.
const remember = () => store.record(solvedQuestion(), { right: game.first.correct, why: game.end.why, points: game.end.points });

function likeButton() {
  if (game.tutorial) return null;
  const question = solvedQuestion();
  const label = () => t(store.isLiked(question) ? "Saved in My decks. Undo" : "Save this question");
  const button = link(label(), () => {
    store.setLiked(question, !store.isLiked(question));
    button.textContent = label();
  });
  button.setAttribute("aria-live", "polite");
  return button;
}

// The free AI writes a few questions a minute, so a long game asks for the next ones while you play.
const RETRY_SECONDS = 30;
const TRIES = 6;

async function writeMore(asked) {
  const { quest } = asked;
  const wanted = quest.planned;
  let failures = 0;
  while (game === asked && quest.questions.length < quest.planned) {
    let added = 0;
    try {
      // `have` brings back a part that was written while the page was reloading.
      const reply = await post(`/api/quest/${quest.quest_id}/more?have=${quest.questions.length}`, {});
      added = reply.questions.length;
      quest.questions.push(...reply.questions);
      quest.planned = reply.planned;
      if (quest.checks && reply.checks) {
        quest.checks.written += reply.checks.written;
        quest.checks.thrown += reply.checks.thrown;
        quest.checks.example ||= reply.checks.example;
      }
      if (game === asked) keepGame();
    } catch (error) {
      if (error.status === 404) failures = TRIES;
    }
    failures = added ? 0 : failures + 1;
    if (failures >= TRIES) quest.planned = quest.questions.length;
    asked.cut = quest.planned < wanted;
    if (game === asked && view === "round" && asked.waiting && (current() || asked.index >= quest.planned)) {
      if (current()) openQuestion();
      else finish();
    }
    if (!added && quest.questions.length < quest.planned) await new Promise((done) => setTimeout(done, RETRY_SECONDS * 1000));
  }
}

function finish() {
  store.forgetGame(game);
  store.finishGame();
  play("end");
  go("results");
}

function waiting() {
  game.waiting = true;
  return el(
    "div",
    { class: "round" },
    roundBar(),
    el("div", { class: "say", role: "status" }, chameleon(), el("div", { class: "bubble" }, title("Writing your next questions…"), el("p", {}, "It can take a minute when many people are playing."))),
    el(
      "div",
      { class: "actions" },
      secondary("Finish here", () => {
        game.quest.planned = game.quest.questions.length;
        finish();
      }),
    ),
  );
}

function advance() {
  if (isLast()) return finish();
  game.index += 1;
  openQuestion();
  keepGame();
}

function leave(message = "") {
  game = null;
  homeError = message;
  go("home");
}

// The reason decides: guessing the answer is not enough to win.
function verdict() {
  const { why } = game.end;
  if (why === "partly") return ["Almost!", "You are on the right track."];
  if (game.first.correct) {
    return why === "got" ? ["You got me!", "You know it, and you know why."] : ["I fooled you!", "You had the answer, but not the reason."];
  }
  return why === "got" ? ["You got me!", "You missed the answer, but you worked out why."] : ["I fooled you!", "Read what the notes say and try it again later."];
}

const pointsText = (points) => (points ? t(points === 1 ? "+{n} point" : "+{n} points", { n: points }) : t("No points this time"));
const nextButton = () => primary(isLast() ? "See my results" : "Next card", advance);

function round() {
  if (!current()) return waiting();
  game.waiting = false;
  const screens = { answer: choice, why: choice, explain, done };
  const calm = { answer: calmChoice, why: calmChoice, explain: calmExplain, done: calmDone };
  return (inFocus() ? calm : screens)[game.stage]();
}

const placeText = () => t("{topic}, card {n} of {all}", { topic: game.quest.topic, n: game.index + 1, all: total() });

function roundBar() {
  const { index, log } = game;
  const cards = total();
  const marks = Array.from({ length: cards }, (_, i) => el("li", { class: log[i] ? store.grade(log[i].right, log[i].why).tier : i === index && "now" }));
  return el(
    "header",
    { class: "table-bar" },
    link("Leave", () => leave()),
    el("div", {}, el("ul", { class: cards > 10 ? "minis many" : "minis", "aria-hidden": "true" }, marks), el("span", { class: "hidden-text" }, placeText(), log.length > 0 && t(" {n} fully right so far.", { n: log.filter(({ right, why }) => right && why === "got").length }))),
    el("div", {}, scoreBox(), musicButton(), iconButton("look", "Settings", openLook)),
  );
}

function musicButton() {
  const button = iconButton("music", "Music", () => changeLook({ music: prefs.values.music === "on" ? "off" : "on" }));
  button.classList.add("music");
  button.title = t("Music");
  return button;
}

// Counts up from the last score shown to the new one.
function scoreBox() {
  const before = game.score;
  const points = game.log.reduce((sum, entry) => sum + entry.points, 0);
  game.score = points;
  const write = (number) => t("This game: {n}", { n: number });
  const shown = el("span", { "aria-hidden": "true" }, write(points));
  if (points > before && moves()) {
    shown.textContent = write(before);
    for (let i = before + 1; i <= points; i += 1) setTimeout(() => (shown.textContent = write(i)), 250 + 180 * (i - before));
  }
  return el("strong", { class: points > before ? "score up" : "score" }, shown, el("span", { class: "hidden-text" }, write(points)));
}

// The table: the question, the answer and the reason are three cards in a row. Your hand, or the notes, go below.
const POSES = ["sit", "hang", "lie", "side"];

function board({ big, hint, below }) {
  const news = game.stage !== "answer"; // after the first step, the news is the hint and not the question
  return el(
    "div",
    { class: "round" },
    roundBar(),
    el(
      "div",
      { class: "board" },
      el(
        "div",
        { class: "first" },
        el(
          "div",
          { class: "pc ask" },
          el(news ? "p" : "h1", { class: "big", tabindex: -1 }, big),
          el(news ? "h1" : "p", { class: "hint", tabindex: -1 }, hint),
        ),
        el("div", { class: "perch" }, chameleon(game.mood, POSES[game.index % POSES.length])),
      ),
      game.first && el("div", { class: "slot" }, answerCard()),
      game.end && el("div", { class: "slot" }, reasonCard()),
    ),
    game.notice && el("p", { class: "notice", role: "status" }, game.notice),
    below,
  );
}

const mark = (kind) => el("span", { class: `mark ${kind}`, "aria-hidden": "true" }, icon({ good: "tick", half: "almost", bad: "close" }[kind]));
// "Verdadero" is longer, but it must be as big as "True".
const isShort = (text) => (text.length < 8 || TRUE_OR_FALSE.some((word) => t(word) === text)) && "short";
// The cards of a hand have all the same letter size.
const handClass = (texts) => ["pc", texts.every(isShort) && "short"].filter(Boolean).join(" ");

// A card already on the table, face up. Without a kind it is the right card that the student missed: white, and the ✗ goes with what was played.
const played = (kind, label, text, foot, said = el("b", {}, raw(text))) =>
  el("div", { class: ["pc", kind, isShort(text)].filter(Boolean).join(" ") }, el("small", {}, kind && mark(kind), label), said, foot && el("small", {}, mark("bad"), foot));

const youPlayed = (card) => el("span", {}, t("You played: {card}", { card }));
const myReason = () => game.text.trim() || t("I don't know");

function answerCard() {
  const { correct } = game.first;
  const label = {
    FIND_FALSE: correct ? "Right, it is false" : "This one was false",
    FIND_MISTAKE: correct ? "You found it" : "This part was wrong",
  }[current().kind];
  const right = rightAnswer();
  return played(correct && "good", label ?? (correct ? "Right" : "It was this one"), cardText(right), !correct && youPlayed(cardText(current().options[game.played])), face(right));
}

function reasonCard() {
  const { why, verdict: graded, reason, picked } = game.end;
  if (graded) return played({ got: "good", partly: "half", missed: "bad" }[why], { got: "You explained it", partly: "Almost", missed: "Not yet" }[why], myReason(), null, el("b", { class: "mine" }, raw(myReason())));
  return played(why === "got" && "good", why === "got" ? "Right" : "It was this one", reason, why !== "got" && youPlayed(game.reasons[picked]), face(reason));
}


// The card played goes from the hand to its place and turns over. A wrong one falls, and then the right one comes.
async function land(mood) {
  const { step, correct, right } = game.landed;
  const cam = root.querySelector(".perch .cam");
  const picked = step === 0 ? game.played : game.end.picked;
  const slot = root.querySelectorAll(".slot")[step];
  const card = slot?.querySelector(".pc");
  if (!card || !cam || !moves()) return play(mood);
  const texts = (step === 0 ? current().options : game.reasons).map(cardText);
  const { spots } = game;
  const reason = step === 1;
  const here = () => card.isConnected;
  const react = () => {
    if (!here()) return;
    play(mood);
    setMood(cam, mood); // the same drawing changes, so that it moves from one mood to the other
  };
  const fly = async (face, text, from) => {
    const to = slot.getBoundingClientRect();
    // The deeper the view, the less a big card swells over what is around it while it turns.
    const turned = `perspective(${Math.round(to.width * 8)}px) `;
    const back = el("div", { class: ["pc flying", isShort(text)].filter(Boolean).join(" "), "aria-hidden": "true" }, el("b", {}, raw(text)));
    slot.append(back);
    // It leaves with the size that it had in the hand, and stretches to its place without squeezing the text.
    const box = (left, top, { width, height }) => ({ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    const end = box(0, 0, to);
    const start = from ? box(from.left - to.left, from.top - to.top - scrollY, from) : box(0, 240, to);
    const up = "translateY(-6px) scale(1.01) ";
    await back.animate([{ ...start, transform: turned }, { ...end, transform: turned + up, offset: 0.65 }, { ...end, transform: `${turned + up}rotateY(90deg)` }], { duration: 480, easing: "ease-in-out" }).finished;
    back.remove();
    face.style.setProperty("visibility", "visible");
    return face.animate([{ transform: `${turned + up}rotateY(-90deg)` }, { transform: turned + up, offset: 0.7 }, { transform: "none" }], { duration: 300, easing: "ease-out" }).finished;
  };
  const isPick = picked !== null && picked !== undefined;
  const wrong = isPick && !correct;
  // The next cards wait until this one is on the table.
  const delay = wrong ? 2500 : 650;
  root.querySelectorAll(".hand > *, .proof > *").forEach((node, i) => {
    const arrival = node.animate([{ transform: "translateY(60vh) rotate(8deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 380, delay: delay + i * 70, easing: "cubic-bezier(.2,.9,.3,1.1)", fill: "backwards" });
    node.addEventListener("focusin", () => arrival.finish(), { once: true }); // with the keyboard, the focus never goes to something invisible
  });
  card.style.setProperty("visibility", "hidden");
  if (wrong) {
    const miss = played("bad", "Not this one", texts[picked]);
    miss.setAttribute("aria-hidden", "true");
    miss.style.setProperty("visibility", "hidden");
    slot.append(miss);
    setTimeout(react, 480);
    await fly(miss, texts[picked], spots[picked]);
    await miss.animate([{ transform: "none" }, { transform: "none", offset: 0.75 }, { transform: "translateY(70px) rotate(-9deg)", opacity: 0 }], { duration: 1150 }).finished;
    miss.remove();
    return fly(card, texts[right], spots[right]);
  }
  setTimeout(react, 480);
  return fly(card, reason && !isPick ? myReason() : texts[picked], spots[picked]);
}

function reportLink() {
  if (game.local) return null;
  const { quest, reported, index } = game;
  const thanks = () => el("span", { role: "status", tabindex: -1 }, "Thanks. We will check it.");
  if (reported.has(index)) return thanks();
  const button = link("Report a problem", async () => {
    try {
      await post(`/api/quest/${quest.quest_id}/report`, { index });
      reported.add(index);
      const answer = thanks();
      button.replaceWith(answer);
      answer.focus();
    } catch {
      button.textContent = t("We couldn't send it. Try again");
    }
  });
  return button;
}

// What the question card says. Once the mistake is found, it shows the whole sentence with the mistake crossed out.
const asked = () => {
  const { kind, prompt } = current();
  const own = (...content) => el("span", { lang: tongue() }, content);
  if (kind === "FIND_FALSE") return "One of these cards is lying";
  if (kind !== "FIND_MISTAKE") return own(raw(prompt));
  if (!game.first) return "Part of this sentence is wrong";
  return own(...solved((piece) => el("s", {}, raw(piece))).map((piece) => (typeof piece === "string" ? raw(piece) : piece)));
};

const HINTS = {
  TRUE_FALSE: () => "True or false?",
  BEST_ANSWER: () => "Play the right card.",
  FIND_FALSE: () => "Play the false one.",
  FIND_MISTAKE: () => "Tap the part that is wrong.",
  WHAT_IF: () => "Play the right card.",
};

const askWhy = () => (game.first.correct ? "Right. But why?" : "Not quite. Why is it this one?");

function choice() {
  const first = game.stage === "answer";
  const { kind, options } = current();
  const alert = el("p", { class: "alert", role: "alert" });
  const texts = first ? options : game.reasons;
  const cards = texts.map((text, i) => {
    const card = el("button", { class: handClass(texts.map(cardText)), type: "button", "data-card": i, onclick: () => choose(i, card, alert) }, face(text));
    return card;
  });
  const pieces = first && kind === "FIND_MISTAKE";
  if (pieces) cards.forEach((card) => (card.className = ""));
  const size = texts.length > 3 ? " many" : "";
  const even = texts.length % 2 === 0 ? " even" : "";
  return board({
    big: asked(),
    hint: first ? HINTS[kind]() : askWhy(),
    below: [
      el(
        "div",
        { class: `hand${size}${even}`, role: "group", "aria-label": first ? "Answers" : "Reasons" },
        pieces ? el("p", { class: "pieces" }, cards.flatMap((card) => [card, " "])) : cards,
      ),
      alert,
    ],
  });
}

const EXPLAIN_HELP = "One or two sentences are enough, and spelling doesn't count. Groq's AI reads it, so leave out anything personal.";

function reasonBox() {
  const room = el("p", { class: "room", role: "status" });
  const box = el("textarea", {
    id: "reason",
    maxlength: MAX_REASON,
    "aria-describedby": "reason-help",
    enterkeyhint: "send",
    oninput: () => {
      game.text = box.value;
      const left = MAX_REASON - box.value.length;
      const said = left > 50 ? "" : t(left > 0 ? "Almost at the limit: {n} characters." : "That is the limit: {n} characters.", { n: MAX_REASON });
      if (room.textContent !== said) room.textContent = said;
      keepGame(); // a reason half written survives a reload, or a phone that closes the page
    },
    // On a phone the keyboard can cover the button, so its own key sends the reason.
    onkeydown: (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || !matchMedia("(pointer: coarse)").matches) return;
      event.preventDefault();
      root.querySelector("#play-reason").click();
    },
  });
  box.value = game.text;
  return [
    // The keyboard of a phone also covers the question, so there the label repeats it.
    el("label", { for: "reason" }, "Why? Say it in your own words", !inFocus() && el("span", { class: "recall", lang: tongue() }, raw(solvedText()))),
    box,
    room,
    el("p", { id: "reason-help" }, EXPLAIN_HELP),
  ];
}

function explainButtons(alert) {
  const confirm = primary("Play my reason", () => {
    if (!game.text.trim()) alert.textContent = t("Write your reason first.");
    else send("explain", { text: game.text.trim() }, confirm, alert);
  });
  confirm.id = "play-reason";
  const skip = link("I don't know", () => {
    game.text = "";
    send("explain", { text: "", skip: true }, skip, alert);
  });
  return el("div", { class: "actions" }, confirm, skip, el("span", { class: "hidden-text", id: "reading", role: "status" }));
}

function explain() {
  const alert = el("p", { class: "alert", role: "alert" });
  return board({
    big: asked(),
    hint: game.first.correct ? "Right. Now convince me: write the reason." : "Not quite. Why is it this one? Write the reason.",
    below: [
      el("div", { class: "hand" }, el("div", { class: "paper reason" }, reasonBox(), alert, explainButtons(alert))),
    ],
  });
}

// After a wrong answer, and only then, the AI can say what went wrong. A game from the server only.
function tutorLink() {
  if (game.local || game.tutorial || game.first.correct) return null;
  const answer = el("p", { class: "tutor", role: "status", tabindex: -1, lang: tongue() });
  const button = link("Explain my mistake", async () => {
    if (button.getAttribute("aria-disabled")) return;
    button.setAttribute("aria-disabled", "true");
    button.textContent = t("Reading…");
    try {
      const { explanation } = await post(`/api/quest/${game.quest.quest_id}/tutor`, { index: game.index });
      answer.textContent = explanation;
      button.remove();
      answer.focus({ preventScroll: true });
      answer.scrollIntoView({ block: "center" });
    } catch (error) {
      button.removeAttribute("aria-disabled");
      button.textContent = error.status === 429 ? error.message : t("We couldn't explain it now. Try again");
    }
  });
  return { button, answer };
}

// A heading or a bullet has no full stop: it goes on its own line, not glued to the next sentence.
const gapAfter = (sentence) => (/[.!?…:;]["'”’»)]*$/.test(sentence) ? " " : "\n");

// What the AI says about the written reason, and the kind of mistake of the question.
function corrections() {
  const { why, verdict: graded, error_type: type, understood, missing, reason } = game.end;
  const part = (name, text, lang = tongue(), kind = "") => text && el("div", { class: kind && `said ${kind}` }, el("dt", {}, kind && mark(kind), name), el("dd", { lang }, raw(text)));
  return el(
    "dl",
    {},
    graded && part("What you got right", understood, tongue(), "good"),
    graded && why !== "got" && part("What was missing", missing || reason, tongue(), "half"),
    graded && why === "got" && part("You could also say", missing), // a good reason can still leave something out
    type && part("Kind of mistake", t(ERROR_NAMES[type]), null),
  );
}

function done() {
  const { verdict: graded, why, quote, before, after, points, earned } = game.end;
  const tutor = tutorLink();
  return board({
    big: asked(),
    hint: verdict().map((text) => t(text)).join(" "),
    below: [
      el(
        "div",
        { class: "proof" },
        el(
          "div",
          { class: "paper" },
          graded && corrections(), // the part that nobody else can tell you goes first
          el("h2", {}, fromSample() ? "In the notes" : "In your notes"),
          el("p", { class: graded && why !== "got" ? "source calmer" : "source", lang: tongue() }, before && el("span", { class: "around" }, raw(before + gapAfter(before))), el("mark", {}, raw(quote)), after && el("span", { class: "around" }, raw(gapAfter(quote) + after))),
          !graded && corrections(),
          tutor?.answer,
          el("p", { class: "links" }, likeButton(), tutor?.button, reportLink()),
        ),
        el("div", { class: "next" }, el("strong", {}, pointsText(points)), earned < points && el("small", {}, "Today's points for this card were already in your total."), nextButton()),
      ),
    ],
  });
}

// --- Round in Focus mode --------------------------------------------------------

const VOICES = { en: "en-US", es: "es-ES", fr: "fr-FR", it: "it-IT", pt: "pt-PT", de: "de-DE" };

// Each part is [text, language], because the page and the notes can be in two languages. The same button stops it.
function listenButton(...parts) {
  if (!window.speechSynthesis) return null;
  const button = secondary("Listen", () => {
    const wasOn = speechSynthesis.speaking || speechSynthesis.pending;
    speechSynthesis.cancel();
    button.textContent = t(wasOn ? "Listen" : "Stop");
    if (wasOn) return;
    const speeches = parts.filter(([text]) => text).map(([text, lang]) => Object.assign(new SpeechSynthesisUtterance(text), { lang: VOICES[lang] ?? VOICES.en }));
    speeches.at(-1).onend = speeches.at(-1).onerror = () => (button.textContent = t("Listen"));
    speeches.forEach((speech) => speechSynthesis.speak(speech));
  });
  return button;
}

const calmScreen = (...content) =>
  el(
    "div",
    { class: "calm" },
    el("header", { class: "bar" }, iconButton("close", "Leave this game", () => leave()), el("p", {}, raw(placeText())), iconButton("look", "Settings", openLook)),
    el("div", { class: "stage" }, content),
  );

function calmChoice() {
  const q = asking();
  const alert = el("p", { class: "alert", role: "alert" });
  const notice = game.notice && el("p", { class: "notice", role: "status" }, game.notice);
  if (game.stage === "answer" && current().kind === "TRUE_FALSE") {
    const { prompt, options } = current();
    const buttons = options.map((text, i) => secondary(text, () => choose(i, buttons[i], alert)));
    return calmScreen(title("True or false?"), el("p", { class: "big", lang: tongue() }, raw(prompt)), notice, el("div", { class: "actions" }, buttons, listenButton([t("True or false?"), language()], [prompt, tongue()])), alert);
  }
  const text = q.options[game.shown];
  const lead = game.stage === "why" ? t(askWhy()) : "";
  const context = game.stage === "why" ? solvedText() : current().prompt;
  const move = (step) => () => {
    game.shown = (game.shown + step) % q.options.length;
    render();
    root.querySelector(".big").focus({ preventScroll: true }); // the option is what changes, and not the question
  };
  const confirm = primary(q.confirm, () => choose(game.shown, confirm, alert));
  return calmScreen(
    el("h1", { tabindex: -1 }, raw(lead && `${lead} `), context && inNotes(`${context} `), q.calm),
    el("p", { class: "big", tabindex: -1 }, inNotes(text), el("small", {}, t("{n} of {all}", { n: game.shown + 1, all: q.options.length }))),
    notice,
    el(
      "div",
      { class: "actions" },
      confirm,
      secondary(q.next, move(1)),
      game.shown > 0 && secondary("Back", move(-1)),
      game.shown === 0 ? listenButton([lead, language()], [context, tongue()], [t(q.calm), language()], [text, tongue()]) : listenButton([text, tongue()]),
    ),
    alert,
  );
}

function calmExplain() {
  const alert = el("p", { class: "alert", role: "alert" });
  const buttons = explainButtons(alert);
  buttons.append(listenButton([t(askWhy()), language()], [solvedText(), tongue()]) ?? "");
  return calmScreen(el("h1", { tabindex: -1 }, askWhy(), " ", inNotes(solvedText())), el("div", { class: "reason" }, reasonBox()), buttons, alert);
}

function calmDone() {
  const { verdict: graded, quote, reason, understood, missing, points } = game.end;
  const said = `${verdict().map((text) => t(text)).join(" ")} ${pointsText(points)}.`;
  const tutor = tutorLink();
  return calmScreen(
    title(said),
    el("q", { class: "big", lang: tongue() }, raw(quote)),
    !graded && el("p", { class: "why", lang: tongue() }, raw(reason)),
    corrections(),
    tutor?.answer,
    el("div", { class: "actions" }, nextButton(), listenButton([said, language()], [`${quote} ${graded ? `${understood} ${missing || reason}` : reason}`, tongue()])),
    el("p", { class: "links" }, likeButton(), tutor?.button, reportLink()),
  );
}

// --- Results ----------------------------------------------------------------------

function results() {
  const { log } = game;
  const total = log.length;
  const explained = log.filter(({ why }) => why === "got").length;
  const answered = log.filter(({ right }) => right).length;
  const points = log.reduce((sum, entry) => sum + entry.points, 0);
  const both = log.filter(({ right, why }) => right && why === "got").length;
  const part = (name, got, of) => el("div", {}, el("dt", {}, name), el("dd", {}, t("{n} of {all}", { n: got, all: of })));
  const tag = (kind, text) => el("span", { class: `tag ${kind}` }, text);
  const weak = store.weakSpot(log);
  const unlocked = Object.values(BACKS).findLast(([, need]) => need > game.cardsBefore && need <= store.read().cards.length);
  const rows = log.map(({ shown, right, why, quote, language: lang }) =>
    el(
      "li",
      {},
      el("span", { lang }, shown.map((part) => (typeof part === "string" ? raw(part) : el("strong", { lang: part.ours ? language() : null }, raw(part.ours ? t(part.bold) : part.bold))))),
      el("span", { class: "tags" }, tag(right ? "got" : "missed", right ? "✓ Answer" : "✗ Answer"), tag(why, WHY_TAGS[why])),
      why !== "got" && !weak?.quotes.includes(quote) && el("p", {}, "Read this again: ", el("q", { lang }, raw(quote))),
    ),
  );
  return el(
    "div",
    { class: "page" },
    topBar(),
    el(
      "div",
      { class: "hello" },
      el(
        "div",
        {},
        title(t("You got {n} of {all} fully right.", { n: both, all: total })),
        game.cut && el("p", {}, "We could not write all the questions this time."),
        !game.tutorial && profile()?.daily && store.playedToday() >= profile().daily * 60 && el("p", {}, t("That is your {minutes} for today. Well done.", { minutes: count(profile().daily, "minute") })),
        unlocked && el("p", {}, t("You unlocked a new card back: {name}. You can put it on in Settings.", { name: t(unlocked[0]) })),
        stats(),
      ),
      chameleon(both === total ? "happy" : "idle", "sit"),
    ),
    el("dl", { class: "split" }, part("Answered right", answered, total), part("Explained why", explained, total), part("Points", points, total * store.BOTH_POINTS)),
    weak &&
      el(
        "section",
        { class: "weak" },
        el("h2", {}, t("Your weak spot: {name}", { name: t(ERROR_NAMES[weak.type]) })),
        el("p", {}, `${t("You missed it {n} of {all} times.", { n: weak.missed, all: weak.seen })} ${t(TIPS[weak.type])} ${t("Read these again:")}`),
        el("ul", {}, weak.quotes.map((quote) => el("li", {}, el("q", {}, raw(quote))))),
      ),
    el("ul", { class: "rows log" }, rows),
    behindTheGame(),
    keepDeck(),
    chatPanel(),
    el(
      "div",
      { class: "actions" },
      game.tutorial
        ? primary("Next", () => {
            game = null;
            openTutorial(1);
          })
        : [primary("Back to home", () => leave()), explained < total && secondary("Review what I missed", () => startReview(howMany(), true)), secondary("Download a summary", downloadSummary)],
    ),
  );
}

// Keep the deck under a name, and give it to a friend with a link. The link needs an account to be made, not to be played.
function keepDeck() {
  if (game.tutorial || game.isSample || !game.topicKey) return null;
  const note = store.read().notes.find(({ id }) => id === game.topicKey);
  if (!note) return null;
  const alert = el("p", { class: "alert", role: "alert" });
  const name = el("input", { id: "deck-name", type: "text", maxlength: 60, "aria-label": "Name of the deck" });
  name.value = note.title;
  const label = () => t("Save as “{name}”", { name: name.value.trim() || note.title });
  const status = el("p", { class: "privacy", role: "status" });
  const save = secondary(label(), () => {
    store.saveNote({ ...store.read().notes.find(({ id }) => id === note.id), title: name.value.trim() || note.title });
    status.textContent = t("Saved in My decks.");
    drawMenus();
  });
  name.addEventListener("input", () => (save.textContent = label()));
  const shareBox = el("div", { class: "share" });
  const share = async () => {
    const questions = (store.read().notes.find(({ id }) => id === note.id)?.questions ?? []).map((q) => store.cleanQuestion(q, Object.keys(ERROR_NAMES))).filter(Boolean).slice(-MAX_QUESTIONS);
    if (questions.length < MIN_QUESTIONS) return (alert.textContent = "Play a few more questions of this deck first.");
    try {
      const id = await accounts.share(name.value.trim() || note.title, questions);
      const link = el("input", { id: "share-link", type: "text", readonly: true, "aria-label": "Link to this deck" });
      link.value = `${location.origin}/#deck/${id}`;
      const copy = secondary("Copy", async () => {
        link.select();
        try {
          await navigator.clipboard.writeText(link.value);
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Press Ctrl+C";
        }
      });
      shareBox.replaceChildren(
        el("div", { class: "copy" }, link, copy),
        el("p", { class: "privacy" }, `Anyone with the link can play these ${questions.length} questions, with or without an account. The sentences from your notes that prove them go with it. It works for 30 days.`),
      );
      alert.textContent = "";
    } catch (error) {
      alert.textContent = error.message;
    }
  };
  if (account.enabled) shareBox.append(account.user ? secondary("Share a link", share) : link("Create a free account to share it", () => openAccount("create")));
  return el("section", { class: "keep" }, el("h2", {}, "Keep this deck"), el("div", { class: "naming" }, name, save), status, shareBox, alert);
}

// Questions about the notes of the game you have just finished. Every answer shows the sentences it comes from.
function chatPanel() {
  if (!account.user || game.local || game.tutorial || !game.quest.quest_id) return null;
  const url = `/api/quest/${game.quest.quest_id}/chat`;
  const topic = game.isSample ? game.quest.topic : notes.title || game.quest.topic;
  const earlier = [];
  const thread = el("ul", { class: "thread", role: "log" });
  const status = el("p", { class: "privacy", id: "chat-status", role: "status" }, "10 questions a day. I only answer with what is in your notes.");
  const input = el("input", { id: "chat-question", type: "text", maxlength: 300, autocomplete: "off", "aria-describedby": "chat-status" });
  const alert = el("p", { class: "alert", role: "alert" });
  const send = primary("Ask", null);
  send.type = "submit";
  const ask = async (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || send.getAttribute("aria-disabled")) return;
    send.setAttribute("aria-disabled", "true");
    alert.textContent = "";
    try {
      const reply = await request(url, { method: "POST", headers: { "Content-Type": "application/json", ...(await accounts.headers()) }, body: JSON.stringify({ question, earlier: earlier.slice(-6) }) });
      earlier.push(`Student: ${question}`, `Answer: ${reply.answer}`);
      thread.append(
        el("li", { class: "you" }, raw(question)),
        el("li", { class: "bot" }, el("p", {}, raw(reply.answer)), reply.sources.length > 0 && el("ul", { class: "sources" }, reply.sources.map(({ n, text }) => el("li", {}, el("b", {}, `S${n}`), " ", el("q", {}, raw(text)))))),
      );
      status.textContent = `${reply.left} of 10 left today.`;
      input.value = "";
    } catch (error) {
      alert.textContent = error.message;
    }
    send.removeAttribute("aria-disabled");
  };
  return el("section", { class: "chat" }, el("h2", {}, `Ask about ${topic}`), thread, el("form", { class: "ask-row", onsubmit: ask }, el("label", { for: "chat-question", class: "hidden-text" }, "Your question"), input, send), status, alert);
}

function downloadSummary() {
  const line = (name, text) => `- ${t(name)}${language() === "fr" ? "\u00a0" : ""}: ${text}\n`;
  const parts = game.log.map(
    ({ solved: text, right, why, reason, quote, error_type: type, said }) =>
      `## ${text}\n\n${line("Your answer", t(right ? "✓ Right" : "✗ Missed"))}${line("Your reason", t({ got: "✓ Right", partly: "Almost", missed: "✗ Missed" }[why]))}${said ? line("What you said", said) : ""}${line("Why", reason)}${line("In the notes", quote)}${type ? line("Kind of mistake", t(ERROR_NAMES[type])) : ""}`,
  );
  const file = new Blob([`# ${game.quest.topic}\n\n${parts.join("\n")}`], { type: "text/markdown" });
  const url = URL.createObjectURL(file);
  el("a", { href: url, download: "trialquest-summary.md" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Appearance -------------------------------------------------------------------

function fillLook() {
  for (const input of look.querySelectorAll("input")) input.checked = prefs.values[input.name] === input.value;
  look.querySelector("#volume").value = prefs.values.volume;
  look.querySelector("#outfit").replaceChildren(...outfit());
}

// The back of the cards and the scarf. They are part of the progress, so an account keeps them too.
function outfit() {
  const { back, scarf, cards } = store.read();
  const choose = (change) => {
    store.update(change);
    wear();
  };
  const option = (name, value, checked, onchange, disabled, ...content) => {
    const input = el("input", { type: "radio", name, value, disabled, onchange });
    input.checked = checked;
    return el("label", {}, input, content);
  };
  return [
    el(
      "fieldset",
      { class: "backs" },
      el("legend", {}, "The back of your cards"),
      Object.entries(BACKS).map(([id, [name, need]]) => {
        const locked = cards.length < need;
        const sample = el("i", { class: "back", "data-back": id, "aria-hidden": "true" });
        return option("back", id, back === id, () => choose((state) => (state.back = id)), locked, sample, el("strong", {}, name), locked && el("span", {}, t("Win {cards}", { cards: count(need - cards.length, "more card") })));
      }),
    ),
    el(
      "fieldset",
      { class: "pills" },
      el("legend", {}, "The chameleon's scarf"),
      option("scarf", "on", scarf, () => choose((state) => (state.scarf = true)), false, "On"),
      option("scarf", "off", !scarf, () => choose((state) => (state.scarf = false)), false, "Off"),
    ),
  ];
}

async function speak() {
  await setLanguage(prefs.values.lang);
  look.querySelector("#outfit").replaceChildren(); // already translated: it is drawn again below
  translatePage(look, menu, document.querySelector("#tabs"));
  if (look.open) fillLook();
}

async function changeLook(changes) {
  const wasFocus = inFocus();
  const { lang } = prefs.values;
  if (changes) prefs.set(changes);
  else prefs.reset();
  if (prefs.values.lang !== lang) {
    await speak();
    homeError = notes.error = ""; // they were written in the other language
    // What was chosen in "about you" stays.
    const about = root.querySelector("form.about");
    const chosen = about && new FormData(about);
    render({ keepFocus: true });
    if (chosen) for (const input of root.querySelectorAll("form.about input")) {
      if (input.type === "radio") input.checked = chosen.get(input.name) === input.value;
      else input.value = chosen.get(input.name);
    }
  }
  if (game && inFocus() !== wasFocus) {
    game.shown = game.choice ?? 0;
    render({ keepFocus: true });
  }
  setVolume();
  updateMusic();
}

look.addEventListener("change", ({ target }) => {
  if (target.id === "volume") play("nod"); // to hear how loud it is now
  else if (!target.closest("#outfit")) changeLook({ [target.name]: target.value });
});
look.querySelector("#volume").addEventListener("input", ({ target }) => changeLook({ volume: Number(target.value) }));
look.querySelector("#look-reset").addEventListener("click", () => {
  changeLook();
  fillLook();
});
// A click on the dialog itself, and not on its content, is a click outside.
for (const dialog of [look, menu]) {
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close());
}

// --- A deck that somebody shared ----------------------------------------------------

let sharedNow = { id: "", status: "loading", deck: null };

async function fetchShared(id) {
  await accountsReady;
  let status = "missing";
  let deck = null;
  try {
    if (!account.enabled) status = "off";
    else {
      const found = await accounts.sharedDeck(id);
      const questions = (found?.questions ?? []).slice(0, MAX_QUESTIONS).map((q) => store.cleanQuestion(q, Object.keys(ERROR_NAMES))).filter(Boolean);
      if (questions.length > 0) [status, deck] = ["ready", { title: String(found.title).slice(0, 60), questions }];
    }
  } catch {
    status = "offline";
  }
  if (sharedNow.id !== id) return;
  sharedNow = { id, status, deck };
  if (view === "shared") render({ keepFocus: true });
}

function playShared() {
  const { id, deck } = sharedNow;
  const questions = shuffled(mix(deck.questions).slice(0, howMany())).map((q) => ({ ...q, topicKey: `shared-${id}`, topic: deck.title, isSample: false }));
  startGame({ topic: deck.title, questions }, { isSample: false, topicKey: `shared-${id}`, local: true });
}

function shared() {
  const id = location.hash.match(DECK)?.[1];
  if (sharedNow.id !== id) {
    sharedNow = { id, status: "loading", deck: null };
    fetchShared(id);
  }
  const { status, deck } = sharedNow;
  const home = primary("Go to TrialQuest", () => go("home"));
  if (status === "loading") return el("div", { class: "page", role: "status" }, topBar(), title("Opening the deck…"));
  if (status !== "ready") {
    const text = { off: "Shared decks are not available right now.", offline: "We can't reach the decks right now. Try again in a moment.", missing: "This link does not work. The deck may be older than 30 days, or its owner stopped sharing it." }[status];
    return el("div", { class: "page" }, topBar(), title("This deck is not here"), el("p", { class: "intro" }, text), home);
  }
  return el(
    "div",
    { class: "page" },
    topBar(),
    title(raw(deck.title)),
    el("p", { class: "intro" }, `${count(deck.questions.length, "question")}, shared by another student. You play them here, without an account and without AI. Each answer comes with the sentence of their notes that proves it.`),
    lengthPicker(),
    el("div", { class: "actions" }, primary("Play this deck", playShared), secondary("Go to TrialQuest", () => go("home"))),
    el("p", { class: "privacy" }, "We do not show who made it. ", el("a", { href: `https://github.com/NormalGuy749/trialquest/issues/new?title=${encodeURIComponent("Report a shared deck")}&body=${encodeURIComponent(id)}`, target: "_blank", rel: "noopener" }, "Report this deck")),
  );
}

// --- Start ------------------------------------------------------------------------

function loadSamples() {
  return request("/api/samples")
    .then((list) => ([samples, samplesError] = [list, ""]))
    .catch((error) => (samplesError = error.message))
    .finally(() => view === "home" && redraw());
}

// The same page drawn again. A notes form that somebody is typing in is kept as it is, with its cursor.
function redraw() {
  const form = root.querySelector(".notes-form");
  const typing = form?.contains(document.activeElement) && document.activeElement;
  render({ keepFocus: true });
  if (!typing) return;
  root.querySelector(".notes-form")?.replaceWith(form);
  typing.focus({ preventScroll: true });
}

const screens = { shared, privacy, account: accountPage, tutorial, home, library, notes: notesPage, review, progress, loading, round, results };
// Asked before the first page is drawn, because a link to a shared deck needs to know if there are accounts.
const accountsReady = request("/api/config")
  .then((config) => accounts.start(config, progressArrived, progressSaved))
  .catch(() => {}) // without accounts, everybody plays as a guest
  .finally(() => {
    // Nothing links to these two without accounts: whoever types their address goes home.
    accountsRead = true;
    if (["account", "shared"].includes(view) && !account.enabled) render();
  });
await speak();
render();
loadSamples();
// The pages that show the progress are drawn again when it arrives from the account.
function progressArrived() {
  const shows = ["home", "library", "review", "progress"].includes(view) || (view === "account" && form.step !== "password");
  if (shows) redraw();
  else drawMenus();
}

function progressSaved(saved) {
  const status = root.querySelector("#saved");
  if (status) status.textContent = SAVED[saved];
}

