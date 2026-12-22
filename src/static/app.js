// The browser only draws what the server has already decided to reveal.
import * as accounts from "./account.js?v=9";
import { count, language, raw, setLanguage, t, translatePage } from "./i18n.js?v=9";
import * as store from "./store.js?v=9";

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
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const FILE_TYPES = ".pdf,.docx,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation";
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
const viewAt = (hash) => (DECK.test(hash) ? "shared" : Object.keys(ADDRESSES).find((name) => ADDRESSES[name] === hash) ?? "home");
const SAMPLE_ICONS = { "dns-tcp": "net", photosynthesis: "leaf", phishing: "lock" };

// The website has links to these two, which are not pages of their own.
let view = location.hash === "#new" ? "notes" : viewAt(location.hash);
let samples = [];
// The ready-made decks in the language of the page.
const decksHere = () => samples.filter((sample) => sample.language === language());
const blankNotes = () => ({ id: null, title: "", text: "", file: null, error: "" });
let notes = blankNotes();
let tutorialStep = 0;
let homeError = "";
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
  end: [[523, 0], [659, 0.1], [784, 0.2], [262, 0.34], [659, 0.34], [1047, 0.34]], // a run up and a chord
};
let audio = null;
let room = null; // a short echo, so that the notes do not sound dry

function echo() {
  const length = Math.round(audio.sampleRate * 1.2);
  const tail = audio.createBuffer(2, length, audio.sampleRate);
  for (const channel of [0, 1]) {
    tail.getChannelData(channel).set(Array.from({ length }, (_, i) => (Math.random() * 2 - 1) * (1 - i / length) ** 3));
  }
  const reverb = audio.createConvolver();
  reverb.buffer = tail;
  const level = audio.createGain();
  level.gain.value = 0.25;
  reverb.connect(level).connect(audio.destination);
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
  volume.connect(audio.destination);
  volume.connect(room);
  note.start(at);
  note.stop(at + length);
}

function play(name) {
  if (prefs.values.sound !== "on" || inFocus() || !window.AudioContext) return;
  audio ??= new AudioContext();
  room ??= echo();
  const length = name === "end" ? 1.6 : 0.45;
  for (const [pitch, start] of SOUNDS[name]) {
    const at = audio.currentTime + start;
    strike(pitch, at, length, 0.13);
    strike(pitch * 4, at, length * 0.2, 0.025);
  }
}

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

const post = (url, body) =>
  request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// --- Shell ------------------------------------------------------------------

function go(next) {
  const hash = ADDRESSES[next] ?? (location.hash || ADDRESSES.home);
  if (location.hash !== hash) history.pushState(null, "", hash || "/");
  view = next;
  render();
}

// The browser's own Back button moves between the pages.
addEventListener("popstate", () => {
  game = null;
  view = viewAt(location.hash);
  render();
});

function render({ keepFocus = false } = {}) {
  window.speechSynthesis?.cancel();
  if (view === "home" && !store.read().tutorial) view = "tutorial";
  document.body.dataset.menu = view === "round" && inFocus() ? "none" : "full";
  wear();
  drawMenus();
  root.replaceChildren(screens[view]());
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
  const { misses } = store.read();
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
      el("div", { class: "nav-end" }, stats(), el("ul", {}, item("help", "How to play", showTutorial, view === "tutorial"), item("lock", "Privacy", open("privacy"), view === "privacy"), item("look", "Appearance", openLook, false))),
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
  const { misses } = store.read();
  const tab = (name, text, onclick, current, waiting) =>
    el("button", { type: "button", "aria-current": current && "page", onclick }, icon(name), el("span", {}, text), waiting > 0 && el("span", { class: "count" }, String(waiting), el("span", { class: "hidden-text" }, " to review")));
  const open = (next) => () => {
    homeError = "";
    go(next);
  };
  const more = () => {
    drawMenu(menu);
    menu.showModal();
  };
  document.querySelector("#tabs").replaceChildren(
    tab("home", "Home", open("home"), ["home", "results"].includes(view)),
    tab("again", "Review", open("review"), view === "review", misses.length),
    tab("notes", "Notes", open("library"), ["library", "notes", "loading"].includes(view)),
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
  const missing = topic.cards ? topic.cards - won.length : store.read().misses.filter(({ topicKey }) => topicKey === topic.id).length;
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
  const { topics, notes: saved, misses } = store.read();
  const picture = ({ id, base, title: name, cards }) => ({ id, name, cards, picture: SAMPLE_ICONS[base] ?? "notes", onclick: () => startSample(id) });
  const ready = decksHere().map(picture);
  const own = saved.map((note) => ({ id: note.id, name: note.title, picture: "notes", onclick: () => playNote(note) }));
  const played = [...samples.map(picture), ...own].filter(({ id }) => topics[id]).sort((a, b) => topics[b.id].when - topics[a.id].when);
  const paused = store.savedGame();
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
        title("Pick a deck"),
        played.length === 0 && !paused && el("p", {}, "Play your answer, then say why in your own words. You keep the card only if you know why."),
        stats(),
        // Grey: the one green button of this page makes a game from your notes.
        paused
          ? secondary(t("Keep going with {name}", { name: paused.name }), () => resume(paused))
          : played.length > 0 && secondary(t("Play {name} again", { name: played[0].name }), played[0].onclick),
        el("p", { class: "alert", role: "alert" }, homeError),
      ),
      chameleon("idle", "sit"),
    ),
    el(
      "section",
      { class: "write-notes" },
      el("h2", {}, "Turn your notes into a game"),
      el("p", { class: "pitch" }, "One AI writes the questions and another checks them. Every answer comes with the sentence of your notes that proves it."),
      notesForm("home"),
    ),
    el(
      "div",
      { class: "pick" },
      own.length > 0 && el("section", {}, el("h2", {}, "Your decks"), el("ul", { class: "decks" }, own.map((topic) => deck({ ...topic, text: wonText(topic) })))),
      el("section", {}, el("h2", {}, "Ready-made decks"), el("ul", { class: "decks" }, ready.map((topic) => deck({ ...topic, text: wonText(topic) })))),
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
    played.length > 0 && el("section", { class: "shelves" }, el("h2", {}, "Your cards"), played.map((topic, i) => shelf(topic, i === 0))),
  );
}

// The first click asks, and the second one deletes.
function deleteButton(text, remove) {
  const button = link(text, () => {
    if (button.dataset.sure) return remove();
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

// So that anybody can see the AI at work without having notes at hand.
// The server has the questions of these notes ready, so the example opens at once and works on a day without AI left.
async function playExample() {
  const from = view;
  let example;
  try {
    example = await request(`/api/example?language=${language()}`);
  } catch (error) {
    homeError = error.message;
    if (view === from) go(from);
    return;
  }
  if (view !== from) return;
  notes = { ...blankNotes(), ...example, ...store.read().notes.find(({ text }) => text === example.text) };
  startOwnNotes({ notice: "The questions of this example were ready. With your own notes, the AI writes them in about 10 seconds." });
}

// Once you have played your notes, their questions are saved and playing them again needs no AI.
function playNote(note, length = howMany()) {
  if ((note.questions?.length ?? 0) < length) return newQuestions(note, length);
  replay(note, length);
}

function replay(note, length, notice) {
  const chosen = mix(store.missedFirst(mix(note.questions), note.id).slice(0, length));
  const questions = shuffled(chosen).map((q) => ({ ...q, topicKey: note.id, topic: note.title, isSample: false }));
  startGame({ topic: note.title, questions }, { isSample: false, topicKey: note.id, local: true, notice });
}

function newQuestions(note, length = howMany()) {
  notes = { ...blankNotes(), ...note };
  startOwnNotes({ length, spare: note });
}

// On a big screen, a page with little on it keeps the chameleon company at the bottom.
const rest = () => el("div", { class: "rest" }, chameleon("idle", "lie"));

function library() {
  const { notes: saved, topics } = store.read();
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
            notes = { ...blankNotes(), ...note };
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
        el("button", { class: "secondary", type: "button", "aria-label": t("Play {name}", { name: note.title }), onclick: () => playNote(note) }, "Play"),
        note.questions?.length >= MIN_QUESTIONS && link("New questions", () => newQuestions(note)),
      ),
    ),
  );
  return el(
    "div",
    { class: "page wide library" },
    topBar(),
    el("div", { class: "head" }, title("My decks"), rows.length > 0 && primary("Add notes", newNotes)),
    rows.length > 0
      ? [el("ul", { class: "rows" }, rows), el("p", { class: "privacy" }, t("They are saved {where}. Playing again repeats your saved questions. The AI only writes new ones if you choose a longer game.", { where: t(where()) }))]
      : blank("You have no notes yet", "Add what you are studying and I will keep it here, ready to play again.", primary("Add your notes", newNotes)),
    rest(),
  );
}

// What happens to the notes and the progress, in the order a student asks. The ones with `true` are only about accounts.
const PRIVACY = [
  ["What stays in your browser", "Your notes with their questions, your points, streak, cards, the questions you missed and the game you left half way. You can delete them from My decks and Progress. Nothing else is saved in your browser, and there are no ads, no analytics and no tracking."],
  ["What goes to the AI", "To write and check your game, TrialQuest sends your notes to Groq, a company in the United States. It also sends the reasons you write, and your answer when you ask it to explain a mistake. Groq says it does not train on it, but leave out anything personal. The ready-made topics only send the reasons that you write."],
  ["What our server keeps", "A game lives in the server's memory for one hour and then disappears. To apply the daily limits, the server keeps your IP address in memory until the next day or until it restarts. Its logs never include your notes or what you write."],
  ["What an account keeps", "With an account, Supabase (in the European Union) stores your email and your progress, and the decks you share. Passwords go straight to Supabase, which only keeps a hash: our server never sees them. What you ask the chat goes to Groq too. Accounts are for people aged 14 or older.", true],
  ["Shared decks", "A link gives anybody who has it the questions of that deck, their answers and the sentences of your notes that prove them. It stops working after 30 days, and you can stop sharing it earlier from your Account page. Do not share notes with personal data.", true],
  ["Delete everything", "Signing out removes your progress from this browser. Delete my account, on the Account page, removes your email, your progress and your shared decks from Supabase at once.", true],
  ["Questions", "Open an issue at github.com/NormalGuy749/trialquest."],
];

function privacy() {
  return el(
    "div",
    { class: "page privacy-page" },
    topBar(),
    title("Privacy"),
    el("p", { class: "intro" }, "Short and plain: what TrialQuest does with what you give it."),
    PRIVACY.filter(([, , needsAccounts]) => !needsAccounts || account.enabled).map(([heading, text]) => el("section", {}, el("h2", {}, heading), el("p", {}, text))),
  );
}

// An empty page always says what to do next.
const blank = (heading, text, button) =>
  el("div", { class: "blank" }, el("div", { class: "say" }, chameleon(), el("div", { class: "bubble" }, el("h2", {}, heading), el("p", {}, text))), button);

// --- Review and progress ------------------------------------------------------

function review() {
  const { misses } = store.read();
  const topics = Object.groupBy ? Object.groupBy(misses, ({ topic }) => topic) : { [t("All topics")]: misses };
  return el(
    "div",
    { class: "page wide review" },
    topBar(),
    title("Review your misses"),
    misses.length > 0
      ? [
          el("p", { class: "privacy" }, "These are the questions whose reason you missed. Get the reason right and they leave this list."),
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
            el("section", { class: "panel" }, lengthPicker(), el("div", { class: "actions" }, primary("Start the review", startReview))),
          ),
        ]
      : blank("Nothing to review", "When you miss a reason, the question waits for you here.", primary("Play a game", () => go("home"))),
    rest(),
  );
}

function progress() {
  const { topics, mistakes, points } = store.read();
  const rows = Object.values(topics).sort((a, b) => b.when - a.when);
  // A bar from one or two questions would look like a pattern and say nothing.
  const fooled = Object.entries(mistakes).filter(([, { seen }]) => seen >= 3).sort(([, a], [, b]) => b.missed / b.seen - a.missed / a.seen);
  const row = (name, share, text) => el("li", {}, el("span", {}, name), meter(share), el("small", {}, text));
  return el(
    "div",
    { class: "page wide" },
    topBar(),
    el("div", { class: "head" }, title("Your progress"), stats()),
    rows.length === 0 && blank("Nothing here yet", "Play your first game and I will remember what you know.", primary("Play a game", () => go("home"))),
    el(
      "div",
      { class: "cols" },
      rows.length > 0 &&
        el(
          "section",
          { class: "panel" },
          el("h2", {}, "Topics you can explain"),
          el("ul", { class: "bars" }, rows.map((topic) => row(raw(topic.title), known(topic) / topic.recent.length, t("{n} of your last {all}", { n: known(topic), all: topic.recent.length })))),
        ),
      rows.length > 0 &&
        el(
          "section",
          { class: "panel" },
          el("h2", {}, "Mistakes that fool you"),
          fooled.length > 0
            ? el("ul", { class: "bars fooled" }, fooled.map(([type, { seen, missed }]) => row(ERROR_NAMES[type], missed / seen, missed ? t("{n} of {times}", { n: missed, times: count(seen, "time") }) : "Never")))
            : el("p", {}, "Play more to find your weak spot."),
        ),
    ),
    (points > 0 || rows.length > 0) &&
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
  focus: ["Calm: one thing at a time", { focus: "on" }],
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
  const { topics, misses, notes: saved } = store.read();
  const decks = [...saved.map((note) => ({ id: note.id, name: note.title, note })), ...decksHere().map(({ id, title: name }) => ({ id, name }))];
  const { left, pick, id, count: questions } = store.studyPlan({
    daily: me.daily || 10,
    examIn,
    seconds: store.playedToday(),
    misses: misses.length,
    decks: decks.map((deck) => ({ ...deck, share: topics[deck.id] ? known(topics[deck.id]) / topics[deck.id].recent.length : null })),
  });
  const deck = decks.find((other) => other.id === id);
  const when = examIn === null ? "" : examIn === 0 ? t("Your exam is today. ") : t("Your exam is in {days}. ", { days: count(examIn, "day") });
  const time = left ? t("{minutes} left of your {all} for today.", { minutes: count(left, "minute"), all: me.daily || 10 }) : t("You have played your {minutes} for today.", { minutes: count(me.daily || 10, "minute") });
  const play = () => (pick === "review" ? startReview(questions) : deck.note ? playNote(deck.note, questions) : startSample(deck.id, questions));
  const what = pick === "review" ? t("Win back {cards}", { cards: count(questions, "missed card") }) : deck && t("Play {n} questions of {name}", { n: questions, name: deck.name });
  return el(
    "section",
    { class: "strip plan", "data-pick": pick || "" },
    el("span", { class: "mark good", "aria-hidden": "true" }, icon(left ? "flame" : "tick")),
    el("div", {}, el("h2", {}, left ? "Today" : "Done for today"), el("p", {}, `${when}${time} `, link("Change", () => openTutorial(1)))),
    left > 0 && what && secondary(what, play),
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
  const box = el("div", { class: "demo" }, el("span", { class: "tag" }, "Example: just watch"), caption, stage);
  const areas = { question, answer: slots[0], why: slots[1], hand };
  const cards = (texts) =>
    texts.map((text, i) => {
      const card = el("button", { class: ["pc", isShort(text)].filter(Boolean).join(" "), type: "button", tabindex: -1 }, el("b", {}, text));
      return card;
    });
  const alive = () => run === demoRun && box.isConnected;
  const pause = (ms) => (moves() ? wait(ms) : Promise.resolve());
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
    if (!moves()) return;
    // On a phone, the card can be under the menu.
    const hidden = card.getBoundingClientRect().bottom - (innerHeight - 90);
    if (hidden > 0) scrollBy({ top: hidden + 110, behavior: "smooth" });
    const [from, to] = [stage.getBoundingClientRect(), card.getBoundingClientRect()];
    pointer.style.translate = `${to.left - from.left + to.width * 0.55 - 10}px ${to.top - from.top + to.height * 0.82 - 5}px`;
    pointer.classList.add("on");
    await wait(900);
    pointer.classList.add("tap");
    await wait(300);
    card.classList.add("lift");
    await wait(300);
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
    const answers = cards(["True", "False"]);
    hand.replaceChildren(...answers);
    step(1, "I ask a question.", "question");
    await pause(2600);
    if (!alive()) return;
    step(2, "You play your answer: this card.", "hand");
    await pause(600);
    await tap(answers[1]);
    if (!alive()) return;
    await place(slots[0], t("False"), "Right, it is false");
    if (!alive()) return;
    const reasons = cards(["The Moon is too cold to shine", "The Moon only reflects the light of the Sun", "The stars light it up at night"]);
    hand.replaceChildren(...reasons);
    step(3, "Then comes the reason. That is the part that counts. In a real game, you write it in your own words.", "hand", "answer");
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
  })();
  return box;
}

function tutorial() {
  return tutorialStep === 0 ? watchPage() : aboutYouPage();
}

function watchPage() {
  const start = async (button) => {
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
  return el(
    "div",
    { class: "page tutorial watch" },
    topBar(),
    el("p", { class: "steps-left" }, t("{n} of {all}", { n: 1, all: TUTORIAL_PARTS })),
    title("Watch an example"),
    el("p", {}, "It plays by itself: just watch. Then you play a real one."),
    // Above the example, which grows while it plays and would move the buttons.
    el("div", { class: "actions" }, play, secondary("Watch again", () => render({ keepFocus: true })), link("Skip", finishTutorial)),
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
  const exam = el("input", { id: "exam", name: "exam", type: "date", min: new Date().toLocaleDateString("en-CA") });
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
  return el("div", { class: "length" }, el("label", { for: "count" }, "Number of questions: ", shown), input);
}

const makeLabel = () => t("Make {n} questions", { n: howMany() });

// The form where notes become a game. It is the center of the home page, and also the page to edit a deck.
function notesForm(back) {
  const alert = el("p", { class: "alert", role: "alert" }, notes.error);
  const change = (changes) => {
    Object.assign(notes, { error: "" }, changes);
    go(back);
  };
  const picker = el("input", {
    type: "file",
    accept: FILE_TYPES,
    hidden: true,
    onchange: () => picker.files[0] && change({ file: picker.files[0] }),
  });
  const submit = (event) => {
    event.preventDefault();
    if (!notes.file && !notes.text.trim()) alert.textContent = t("Paste your notes first.");
    else if (!notes.file && notes.text.length > MAX_CHARS) alert.textContent = t(TOO_LONG);
    else if (notes.file?.size > MAX_FILE_BYTES) {
      alert.textContent = t("This file is too big. Use one up to 2 MB and 10 pages.");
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
      counter.textContent = written();
      alert.textContent = textarea.value.length > MAX_CHARS ? t(TOO_LONG) : "";
    },
  });
  textarea.value = notes.text;
  const written = () => t("{n} of {all} characters", { n: textarea.value.length.toLocaleString(language()), all: MAX_CHARS.toLocaleString(language()) });
  const counter = el("p", {}, written());
  const name = el("input", { id: "note-title", type: "text", maxlength: 60, placeholder: "For example: Biology, unit 3", oninput: () => (notes.title = name.value) });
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
    { class: "notes-form", onsubmit: submit },
    el("div", {}, source),
    picker,
    alert,
    el(
      "div",
      { class: "actions" },
      el("button", { class: "primary make" }, makeLabel()),
      !notes.file && secondary("Upload a file", () => picker.click()),
      back === "home" && !notes.file && secondary("Try an example", playExample),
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
      el("p", {}, "Notes in English, Spanish, French, Italian, Portuguese or German, with at least 8 full sentences and up to 50,000 characters. Files in PDF, Word or PowerPoint, up to 2 MB and 10 pages."),
    ),
  );
}

function notesPage() {
  return el("div", { class: "page" }, topBar(), title(notes.id ? "Edit your notes" : notes.file ? "Use your file" : "Add your notes"), notesForm("notes"));
}

const loading = () =>
  el(
    "div",
    { class: "page loading", role: "status" },
    el(
      "div",
      { class: "say" },
      chameleon(),
      el("div", { class: "bubble" }, title("Thinking of hard questions…"), el("p", {}, "Writing and checking your game takes about 10 seconds. If many people are playing, it can take a minute.")),
    ),
  );

// `topicKey` is the id of the ready-made topic or of the saved note.
function startGame(quest, { isSample, topicKey, local = false, tutorial = false, notice = "" }) {
  if (!tutorial) store.update((state) => (state.tutorial = true));
  game = { quest, isSample, topicKey, local, tutorial, index: 0, log: [], reported: new Set(), score: 0, started: Date.now() };
  openQuestion(notice);
  keepGame();
}

// Only games with a server behind them: a review or a replay is rebuilt from what is already saved.
function keepGame() {
  if (game.local || game.tutorial) return;
  const { quest, isSample, topicKey, index, log, stage, first, played, reasons, text, started: at } = game;
  const name = isSample ? quest.topic : notes.title;
  store.saveGame({ at, name, quest, isSample, topicKey, index, log, stage, first, played, reasons, text });
}

// A reason half written survives a reload, or a phone that closes the page.
document.addEventListener("visibilitychange", () => document.hidden && view === "round" && keepGame());

function resume({ at, name, quest, isSample, topicKey, index, log, stage, first, played, reasons, text = "" }) {
  if (!isSample) notes = { ...blankNotes(), ...(store.read().notes.find(({ id }) => id === topicKey) ?? { id: topicKey, title: name }) };
  const score = log.reduce((sum, entry) => sum + entry.points, 0);
  game = { quest, isSample, topicKey, local: false, tutorial: false, index, log, reported: new Set(), score, started: at };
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
  writeMore(game);
}

function openQuestion(notice = "") {
  game.since = Date.now();
  Object.assign(game, { stage: "answer", mood: "idle", choice: null, shown: 0, first: null, reasons: null, text: "", notice, end: null, spots: [], landed: null });
  go("round");
}

async function startSample(id, length = howMany()) {
  const from = view;
  try {
    const quest = await request(`/api/samples/${id}?count=${length}&seen=${store.toRepeat(id)}`, { method: "POST" });
    if (view === from) startGame(quest, { isSample: true, topicKey: id });
  } catch (error) {
    homeError = error.message;
    if (view === from) go(from);
  }
}

const NOT_SAVED = "This browser did not let us save your notes.";

function keepNote(name) {
  notes.id ??= `note-${Date.now()}`;
  notes.title = name;
  return store.saveNote({ id: notes.id, title: name, text: notes.text });
}

const mix = (list) => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

// The browser already knows these answers, so a review needs neither the server nor the AI.
// Buttons call it with their click event, so only a number is a length.
function startReview(length) {
  const chosen = store.read().misses.slice(0, typeof length === "number" ? length : howMany());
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

function localReply({ index, step, choice }) {
  const { options, reasons, answer, reason, quote, before = "", after = "", error_type } = game.quest.questions[index];
  const right = step === "answer" ? options.indexOf(answer) : reasons.indexOf(reason);
  const told = step === "answer" ? { reasons } : { reason, quote, before, after, error_type };
  return { ...told, right, correct: choice === right };
}

let latestAttempt = null;

// `spare` is the saved note, whose questions are played again if the AI cannot write new ones.
async function startOwnNotes({ length = howMany(), spare = null, notice = "" } = {}) {
  const body = new FormData();
  if (notes.file) body.append("file", notes.file);
  else body.append("text", notes.text);
  body.append("count", length);
  // The student may leave, or start again, before the answer arrives.
  const attempt = (latestAttempt = Symbol("attempt"));
  const stillWaiting = () => view === "loading" && latestAttempt === attempt;
  notes.error = "";
  go("loading");
  try {
    const quest = await request("/api/quest", { method: "POST", body, headers: await accounts.headers() });
    if (!stillWaiting()) return;
    if (quest.notes) Object.assign(notes, { text: quest.notes, file: null });
    const saved = keepNote(notes.title.trim() || quest.topic);
    if (quest.planned < length) notice = t("The free AI of today only has room for {n} questions.", { n: quest.planned });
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

// Focus mode shows one option at a time, so it asks about each one.
const CALM = {
  TRUE_FALSE: {},
  BEST_ANSWER: { calm: "Is this the right answer?", confirm: "This is the answer" },
  FIND_FALSE: { calm: "Is this sentence false?", confirm: "This one is false", next: "Next sentence" },
  FIND_MISTAKE: { calm: "Is the mistake in this part?", confirm: "The mistake is here", next: "Next part" },
  WHAT_IF: { calm: "Is this what happens?", confirm: "This is what happens" },
};

const asking = () =>
  game.stage === "answer"
    ? { options: current().options, next: "Next answer", ...CALM[current().kind] }
    : { options: game.reasons, calm: "Is this why?", confirm: "This is why", next: "Next reason" };

// The solved question, shown while the student thinks about why. `mark` highlights the answer.
function solved(mark = (text) => el("mark", {}, raw(text))) {
  const { kind, prompt, options } = current();
  const answer = cardText(rightAnswer());
  if (kind === "FIND_FALSE") return [`${answer} `, mark(t("False"))];
  if (kind !== "FIND_MISTAKE") return [`${prompt} `, mark(answer)];
  return options.flatMap((piece, i) => [i === game.first.right ? mark(piece) : piece, " "]);
}

const solvedText = () => {
  const text = solved((part) => part).join("").trim();
  const full = current().kind === "FIND_MISTAKE" ? t("{text} The mistake: {part}", { text, part: rightAnswer() }) : text;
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
  alert.textContent = "";
  try {
    const reply = game.local ? localReply({ index, ...body }) : await post(`/api/quest/${game.quest.quest_id}/${path}`, { index, ...body });
    if (stillHere()) receive(reply);
  } catch (error) {
    if (!stillHere()) return;
    if (error.status === 404) {
      store.forgetGame();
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
  // Where every card was, so that the one played can fly from there.
  game.spots = [...document.querySelectorAll(".hand [data-card]")].map((card) => {
    const { left, top, width, height } = card.getBoundingClientRect();
    return { left, top: top + scrollY, width, height };
  });
  send("answer", { step: game.stage, choice }, button, alert);
};

function receive(reply) {
  if (!game.tutorial) {
    store.addTime((Date.now() - game.since) / 1000);
    game.since = Date.now();
  }
  // `given` is what the server got the first time, when its reply was lost and the student tried again.
  if (game.stage === "answer") {
    game.first = reply;
    game.played = reply.given ?? game.choice;
    game.reasons = reply.reasons;
    game.stage = reply.reasons ? "why" : "explain";
    // Reviews and the tutorial always pick the reason: there is no AI in them.
    const ranOut = reply.reasons && !game.local && !game.tutorial;
    game.notice = ranOut && !game.told ? "The AI has read all the reasons it can today, so now you pick them." : "";
    game.told ||= ranOut;
    game.mood = reply.correct ? "nod" : "wince";
    game.landed = { step: 0, ...reply };
  } else if (!reply.quote) {
    // The AI could not read the written reason, so the student picks one instead.
    game.reasons = reply.reasons;
    game.notice = "The AI can't read your reason right now. Pick one instead.";
    game.stage = "why";
    game.mood = "idle";
  } else {
    const why = reply.verdict ? VERDICTS[reply.verdict] : reply.correct ? "got" : "missed";
    if (reply.verdict) game.text = reply.given ?? game.text;
    game.end = { ...reply, why, picked: reply.verdict ? null : (reply.given ?? game.choice), points: store.grade(game.first.correct, why).points };
    // `shown` is kept as plain data, so that a saved game can be read back.
    game.log.push({ ...game.end, right: game.first.correct, solved: solvedText(), shown: solved((bold) => ({ bold })) });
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

// Saves the points, and the whole question in case it has to be reviewed. Returns what counts for the total.
function remember() {
  const { kind, prompt, options } = current();
  const { reason, quote, before, after, error_type, why, points } = game.end;
  const number = game.local ? current().number : game.quest.numbers?.[game.index];
  const { topicKey, topic, isSample } = { topicKey: game.topicKey, topic: game.isSample ? game.quest.topic : notes.title, isSample: game.isSample, ...(game.local && current()) };
  return store.record({ topicKey, topic, isSample, number, language: tongue(), kind, prompt, options, answer: rightAnswer(), reasons: game.reasons, reason, quote, before, after, error_type }, { right: game.first.correct, why, points });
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
  if (!game.local && !game.tutorial) store.forgetGame();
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

function roundBar() {
  const { index, log, quest } = game;
  const cards = total();
  const marks = Array.from({ length: cards }, (_, i) => el("li", { class: log[i] ? store.grade(log[i].right, log[i].why).tier : i === index && "now" }));
  return el(
    "header",
    { class: "table-bar" },
    link("Leave", () => leave()),
    el("div", {}, el("ul", { class: cards > 10 ? "minis many" : "minis", "aria-hidden": "true" }, marks), el("span", { class: "hidden-text" }, t("{topic}, card {n} of {all}", { topic: quest.topic, n: index + 1, all: cards }))),
    el("div", {}, scoreBox(), iconButton("look", "Appearance", openLook)),
  );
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
const isShort = (text) => text.length < 8 && "short";

// A card already on the table, face up.
const played = (kind, label, text, foot, said = el("b", {}, raw(text))) =>
  el("div", { class: ["pc", kind, isShort(text)].filter(Boolean).join(" ") }, el("small", {}, mark(kind), label), said, foot && el("small", {}, foot));

const youPlayed = (card) => t("You played: {card}", { card });
const myReason = () => game.text.trim() || t("I don't know");

function answerCard() {
  const { correct } = game.first;
  const label = {
    FIND_FALSE: correct ? "Right, it is false" : "This one was false",
    FIND_MISTAKE: correct ? "You found it" : "This part was wrong",
  }[current().kind];
  const right = rightAnswer();
  return played(correct ? "good" : "bad", label ?? (correct ? "Right" : "It was this one"), cardText(right), !correct && youPlayed(cardText(current().options[game.played])), face(right));
}

function reasonCard() {
  const { why, verdict: graded, reason, picked } = game.end;
  if (graded) return played({ got: "good", partly: "half", missed: "bad" }[why], { got: "You explained it", partly: "Almost", missed: "Not yet" }[why], myReason());
  return played(why === "got" ? "good" : "bad", why === "got" ? "Right" : "It was this one", reason, why !== "got" && youPlayed(game.reasons[picked]), face(reason));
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
  root.querySelectorAll(".hand > *, .proof > *").forEach((node, i) =>
    node.animate([{ transform: "translateY(60vh) rotate(8deg)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 380, delay: delay + i * 70, easing: "cubic-bezier(.2,.9,.3,1.1)", fill: "backwards" }),
  );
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
  const thanks = () => el("span", { role: "status" }, "Thanks. We will check it.");
  if (reported.has(index)) return thanks();
  const button = link("Report a problem", async () => {
    try {
      await post(`/api/quest/${quest.quest_id}/report`, { index });
      reported.add(index);
      button.replaceWith(thanks());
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
  if (kind === "TRUE_FALSE") return own(raw(`“${prompt}”`));
  if (kind === "FIND_FALSE") return "One of these cards is lying";
  if (kind !== "FIND_MISTAKE") return own(raw(prompt));
  if (!game.first) return "Part of this sentence is wrong";
  return own(...solved((piece) => el("s", {}, raw(piece))).map((piece) => (typeof piece === "string" ? raw(piece) : piece)));
};

const HINTS = {
  TRUE_FALSE: () => "True or false?",
  BEST_ANSWER: () => "Play the right card.",
  FIND_FALSE: () => "Play the false one.",
  FIND_MISTAKE: () => "Touch the part that is wrong.",
  WHAT_IF: () => "Play what would happen.",
};

const askWhy = () => (game.first.correct ? "Right. But why?" : "Not quite. Why is it this one?");

function choice() {
  const first = game.stage === "answer";
  const { kind, options } = current();
  const alert = el("p", { class: "alert", role: "alert" });
  const texts = first ? options : game.reasons;
  const cards = texts.map((text, i) => {
    const card = el("button", { class: ["pc", isShort(text)].filter(Boolean).join(" "), type: "button", "data-card": i, onclick: () => choose(i, card, alert) }, face(text));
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

const EXPLAIN_HELP = "One or two sentences are enough. Groq's AI reads it, so leave out anything personal.";

function reasonBox() {
  const box = el("textarea", {
    id: "reason",
    maxlength: MAX_REASON,
    "aria-describedby": "reason-help",
    oninput: () => (game.text = box.value),
  });
  box.value = game.text;
  return [
    el("label", { for: "reason" }, "Why? Say it in your own words"),
    box,
    el("p", { id: "reason-help" }, EXPLAIN_HELP),
  ];
}

function explainButtons(alert) {
  const confirm = primary("Play my reason", () => {
    if (!game.text.trim()) alert.textContent = t("Write your reason first.");
    else send("explain", { text: game.text.trim() }, confirm, alert);
  });
  const skip = link("I don't know", () => {
    game.text = "";
    send("explain", { text: "", skip: true }, skip, alert);
  });
  return el("div", { class: "actions" }, confirm, skip);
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
  const answer = el("p", { class: "tutor", role: "status" });
  const button = link("Explain my mistake", async () => {
    button.textContent = t("Reading…");
    try {
      const { explanation } = await post(`/api/quest/${game.quest.quest_id}/tutor`, { index: game.index });
      answer.textContent = explanation;
      button.remove();
    } catch (error) {
      button.textContent = error.status === 429 ? error.message : t("We couldn't explain it now. Try again");
    }
  });
  return { button, answer };
}

// A heading or a bullet has no full stop: it goes on its own line, not glued to the next sentence.
const gapAfter = (sentence) => (/[.!?…:;]["'”’»)]*$/.test(sentence) ? " " : "\n");

function done() {
  const { why, verdict: graded, quote, before, after, points, earned, error_type: type, understood, missing, reason } = game.end;
  const part = (name, text) => text && el("div", {}, el("dt", {}, name), el("dd", {}, raw(text)));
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
          el("h2", {}, fromSample() ? "In the notes" : "In your notes"),
          el("p", { class: "source", lang: tongue() }, before && el("span", { class: "around" }, raw(before + gapAfter(before))), el("mark", {}, raw(quote)), after && el("span", { class: "around" }, raw(gapAfter(quote) + after))),
          el(
            "dl",
            {},
            graded && part("What you got", understood),
            graded && why !== "got" && part("What was missing", missing || reason),
            type && part("Kind of mistake", t(ERROR_NAMES[type])),
          ),
          tutor?.answer,
          el("p", { class: "links" }, tutor?.button, reportLink()),
        ),
        el("div", { class: "next" }, el("strong", {}, pointsText(points)), earned < points && el("small", {}, "Today's points for this card were already in your total."), nextButton()),
      ),
    ],
  });
}

// --- Round in Focus mode --------------------------------------------------------

const VOICES = { en: "en-US", es: "es-ES", fr: "fr-FR", it: "it-IT", pt: "pt-PT", de: "de-DE" };

function listenButton(text) {
  if (!window.speechSynthesis) return null;
  return secondary("Listen", () => {
    speechSynthesis.cancel();
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = VOICES[tongue()] ?? VOICES.en;
    speechSynthesis.speak(speech);
  });
}

const calmScreen = (...content) =>
  el(
    "div",
    { class: "calm" },
    el("header", { class: "bar" }, iconButton("close", "Leave this game", () => leave()), iconButton("look", "Appearance", openLook)),
    el("div", { class: "stage" }, content),
  );

function calmChoice() {
  const q = asking();
  const alert = el("p", { class: "alert", role: "alert" });
  const notice = game.notice && el("p", { class: "notice", role: "status" }, game.notice);
  if (game.stage === "answer" && current().kind === "TRUE_FALSE") {
    const { prompt, options } = current();
    const buttons = options.map((text, i) => secondary(text, () => choose(i, buttons[i], alert)));
    return calmScreen(title("True or false?"), el("p", { class: "big", lang: tongue() }, raw(prompt)), notice, el("div", { class: "actions" }, buttons, listenButton(prompt)), alert);
  }
  const text = q.options[game.shown];
  const context = game.stage === "why" ? solvedText() : current().prompt;
  const move = (step) => () => {
    game.shown = (game.shown + step) % q.options.length;
    render();
  };
  const confirm = primary(q.confirm, () => choose(game.shown, confirm, alert));
  return calmScreen(
    title(`${context} ${t(q.calm)}`.trim()),
    el("p", { class: "big", lang: tongue() }, raw(text)),
    notice,
    el(
      "div",
      { class: "actions" },
      confirm,
      secondary(q.next, move(1)),
      game.shown > 0 && secondary("Back", move(-1)),
      listenButton(text),
    ),
    alert,
  );
}

function calmExplain() {
  const alert = el("p", { class: "alert", role: "alert" });
  return calmScreen(title(solvedText()), el("div", { class: "reason" }, reasonBox()), explainButtons(alert), alert);
}

function calmDone() {
  const { quote, reason, missing, points } = game.end;
  const [heading, lead] = verdict();
  return calmScreen(
    title(`${t(heading)} ${t(lead)} ${pointsText(points)}.`),
    el("q", { class: "big", lang: tongue() }, raw(quote)),
    el("p", { class: "why", lang: tongue() }, raw(missing || reason)),
    el("div", { class: "actions" }, nextButton(), listenButton(`${quote} ${missing || reason}`)),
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
  const rows = log.map(({ shown, right, why, quote }) =>
    el(
      "li",
      {},
      el("span", {}, shown.map((part) => (typeof part === "string" ? raw(part) : el("strong", {}, raw(part.bold))))),
      el("span", { class: "tags" }, tag(right ? "got" : "missed", right ? "✓ Answer" : "✗ Answer"), tag(why, WHY_TAGS[why])),
      why !== "got" && !weak?.quotes.includes(quote) && el("p", {}, "Read this again: ", el("q", {}, raw(quote))),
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
        el("p", {}, `${t("You missed it {n} of {times}.", { n: weak.missed, times: count(weak.seen, "time") })} ${t(TIPS[weak.type])} ${t("Read these again:")}`),
        el("ul", {}, weak.quotes.map((quote) => el("li", {}, el("q", {}, raw(quote))))),
      ),
    el("ul", { class: "rows log" }, rows),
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
        : [primary("Back to home", () => leave()), explained < total && secondary("Review what I missed", startReview), secondary("Download a summary", downloadSummary)],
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
    const questions = (store.read().notes.find(({ id }) => id === note.id)?.questions ?? []).map((q) => store.cleanQuestion(q, Object.keys(ERROR_NAMES))).filter(Boolean);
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
        el("p", { class: "privacy" }, `Anyone with the link can play these ${questions.length} questions, with or without an account. The sentences of your notes that prove them go with it. It works for 30 days.`),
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
  const line = (name, text) => `- ${t(name)}: ${text}\n`;
  const parts = game.log.map(
    ({ solved: text, right, why, reason, quote, error_type: type }) =>
      `## ${text}\n\n${line("Your answer", t(right ? "✓ Right" : "✗ Missed"))}${line("Your reason", t({ got: "✓ Right", partly: "Almost", missed: "✗ Missed" }[why]))}${line("Why", reason)}${line("In the notes", quote)}${type ? line("Kind of mistake", t(ERROR_NAMES[type])) : ""}`,
  );
  const file = new Blob([`# ${game.quest.topic}\n\n${parts.join("\n")}`], { type: "text/markdown" });
  const url = URL.createObjectURL(file);
  el("a", { href: url, download: "trialquest-summary.md" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Appearance -------------------------------------------------------------------

function fillLook() {
  for (const input of look.querySelectorAll("input")) input.checked = prefs.values[input.name] === input.value;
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
        return option("back", id, back === id, () => choose((state) => (state.back = id)), locked, sample, el("strong", {}, name), locked && el("span", {}, t("Win {n} more", { n: need - cards.length })));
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
    render({ keepFocus: true });
  }
  if (game && inFocus() !== wasFocus) {
    game.shown = game.choice ?? 0;
    render({ keepFocus: true });
  }
}

look.addEventListener("change", ({ target }) => target.closest("#outfit") || changeLook({ [target.name]: target.value }));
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

const screens = { shared, privacy, account: accountPage, tutorial, home, library, notes: notesPage, review, progress, loading, round, results };
// Asked before the first page is drawn, because a link to a shared deck needs to know if there are accounts.
const accountsReady = request("/api/config")
  .then((config) => accounts.start(config, progressArrived, progressSaved))
  .catch(() => {}); // without accounts, everybody plays as a guest
await speak();
render();
request("/api/samples")
  .then((list) => (samples = list))
  .catch((error) => (homeError = error.message))
  .finally(() => view === "home" && render({ keepFocus: true }));
// The pages that show the progress are drawn again when it arrives from the account.
function progressArrived() {
  const shows = ["home", "library", "review", "progress"].includes(view) || (view === "account" && form.step !== "password");
  if (shows) render({ keepFocus: true });
  else drawMenus();
}

function progressSaved(saved) {
  const status = root.querySelector("#saved");
  if (status) status.textContent = SAVED[saved];
}

