// The browser only draws what the server has already decided to reveal.
import * as store from "./store.js";

const ERROR_NAMES = {
  WRONG_FACT: "Wrong fact",
  TERM_CONFUSION: "Mixed-up terms",
  CORRELATION_VS_CAUSATION: "Coincidence, not cause",
  INVERTED_DIRECTION: "Reversed order",
  OVER_SCOPE: "Overgeneralized",
  MISSING_CONDITION: "Missing condition",
  FALSE_ANALOGY: "False comparison",
};
// Saying why is worth more than the answer.
const ANSWER_POINTS = 1;
const WHY_POINTS = { got: 2, partly: 1, missed: 0 };
const WHY_TAGS = { got: "✓ Why", partly: "Why: almost", missed: "✗ Why" };
const VERDICTS = { GOT_IT: "got", PARTLY: "partly", NOT_YET: "missed" };
const MAX_REASON = 400;
const MAX_PDF_BYTES = 2 * 1024 * 1024;
const GENERIC_ERROR = "That didn't work. Check your connection and try again.";

const root = document.querySelector("#view");
const menu = document.querySelector("#menu");
const look = document.querySelector("#look");

// landing, tutorial, home, library, notes, review, progress, loading, round or results
const ADDRESSES = { landing: "", home: "#play", library: "#notes", review: "#review", progress: "#progress" };
const viewAt = (hash) => Object.keys(ADDRESSES).find((name) => ADDRESSES[name] === hash) ?? "landing";
const SAMPLE_ICONS = { "dns-tcp": "net", photosynthesis: "leaf", phishing: "lock" };

let view = viewAt(location.hash);
let samples = [];
const blankNotes = () => ({ id: null, title: "", text: "", file: null, error: "" });
let notes = blankNotes();
let tutorialStep = 0;
let homeError = "";
let game = null;

// --- Helpers ----------------------------------------------------------------

// Children are added as text nodes, so nothing from the notes or the AI can become HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (value !== false && value != null) node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child != null && child !== false));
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
function chameleon(mood = "idle") {
  const svg = drawing("cam", "cam");
  const original = document.querySelector("#cam");
  svg.setAttribute("viewBox", original.getAttribute("viewBox"));
  svg.replaceChildren(...original.cloneNode(true).children);
  setMood(svg, mood);
  return svg;
}

let lastMove = "";

function setMood(svg, mood) {
  svg.dataset.mood = mood;
  if (mood === "happy") svg.dataset.move = lastMove = pick(["jump", "tongue", "flip"].filter((move) => move !== lastMove));
  if (mood === "nod" || mood === "wince") setTimeout(() => svg.dataset.mood === mood && (svg.dataset.mood = "idle"), 1800);
}

// The eyes follow the pointer.
addEventListener("pointermove", ({ clientX, clientY }) => {
  if (!moves()) return;
  for (const svg of document.querySelectorAll(".cam[data-mood]")) {
    const box = svg.getBoundingClientRect();
    const [x, y] = [clientX - box.left - box.width * 0.7, clientY - box.top - box.height * 0.33];
    const reach = 5 / Math.max(60, Math.hypot(x, y));
    svg.style.setProperty("--look-x", `${x * reach}px`);
    svg.style.setProperty("--look-y", `${y * reach}px`);
  }
});

// Short notes made by the browser, so there are no files to download: [pitch in Hz, start in seconds].
const SOUNDS = {
  nod: [[523, 0], [659, 0.09]],
  happy: [[523, 0], [659, 0.09], [784, 0.18], [1047, 0.27]],
  wince: [[311, 0]],
  sad: [[330, 0], [262, 0.17]],
  end: [[523, 0], [523, 0.14], [784, 0.28], [1047, 0.46]],
};
let audio = null;

function play(name) {
  if (prefs.values.sound !== "on" || inFocus() || !window.AudioContext) return;
  audio ??= new AudioContext();
  for (const [pitch, start] of SOUNDS[name]) {
    const at = audio.currentTime + start;
    const note = audio.createOscillator();
    const volume = audio.createGain();
    note.type = "triangle";
    note.frequency.value = pitch;
    volume.gain.setValueAtTime(0.14, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.28);
    note.connect(volume).connect(audio.destination);
    note.start(at);
    note.stop(at + 0.3);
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
const inFocus = () => prefs.values.focus === "on";

async function request(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error(GENERIC_ERROR);
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (response.ok && data) return data;
  const error = new Error(typeof data?.detail === "string" ? data.detail : GENERIC_ERROR);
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
  document.body.dataset.menu = ["landing", "round"].includes(view) ? "none" : "full";
  drawMenu(document.querySelector("#side"));
  root.replaceChildren(screens[view]());
  if (keepFocus) return;
  window.scrollTo(0, 0);
  root.querySelector("h1").focus({ preventScroll: true });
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
  const showTutorial = () => {
    tutorialStep = 0;
    open("tutorial")();
  };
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
      group("Study", item("notes", "My notes", open("library"), ["library", "notes", "loading"].includes(view))),
      group("You", item("chart", "Progress", open("progress"), view === "progress")),
      el("div", { class: "nav-end" }, stats(), el("ul", {}, item("help", "How to play", showTutorial, view === "tutorial"), item("look", "Appearance", openLook, false))),
    ),
  );
}

const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;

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

function topBar() {
  const open = () => {
    drawMenu(menu);
    menu.showModal();
  };
  return el("header", { class: "bar-top" }, brand(), secondary("Menu", open));
}

// --- Home and notes ---------------------------------------------------------

function landing() {
  const page = document.querySelector("#landing").content.cloneNode(true).firstElementChild;
  const demo = page.querySelector(".demo");
  const places = { look: openLook, home: () => go("home"), notes: newNotes, example: () => startSample("phishing") };
  page.querySelector(".alert").textContent = homeError;
  for (const button of page.querySelectorAll("[data-go]")) button.addEventListener("click", places[button.dataset.go]);
  for (const anchor of page.querySelectorAll('a[href^="#"]')) {
    anchor.addEventListener("click", (event) => {
      event.preventDefault();
      page.querySelector(anchor.getAttribute("href")).scrollIntoView();
    });
  }
  const cam = chameleon();
  demo.querySelector(".cam").replaceWith(cam);
  const say = (heading, text) => demo.querySelector(".up p").replaceChildren(el("strong", {}, heading), el("span", {}, text));
  const [answers, reasons] = demo.querySelectorAll(".answers");
  for (const button of demo.querySelectorAll("button")) {
    button.addEventListener("click", () => {
      const list = button.closest(".answers");
      if (list.querySelector(".good")) return;
      const right = "right" in button.dataset;
      button.classList.add(right ? "good" : "bad");
      react(cam, right ? (list === answers ? "nod" : "happy") : list === answers ? "wince" : "sad");
      if (!right) return say("Not quite", list === answers ? "Look at the sentence again." : "That is not the reason. Try another.");
      if (list === answers) {
        reasons.hidden = false;
        return say("Right. But why?", "Anyone can guess. Now explain it.");
      }
      say("You got me!", "You know it, and you know why.");
    });
  }
  return page;
}

// How well you know a topic: the reasons you got right in your last questions.
const known = (topic) => topic.recent.reduce((sum, right) => sum + right, 0);
const knownText = (topic) => `You explained ${known(topic)} of your last ${topic.recent.length}.`;

function meter(share) {
  const fill = el("i");
  fill.style.setProperty("--before", "0%");
  fill.style.setProperty("--done", `${share * 100}%`);
  return el("span", { class: "progress", "aria-hidden": "true" }, fill);
}

function topicCard({ name, picture, topic, onclick }) {
  return el(
    "li",
    {},
    el(
      "button",
      { class: "card", type: "button", onclick },
      el("span", { class: "tile" }, icon(picture)),
      el("strong", {}, name),
      meter(topic ? known(topic) / topic.recent.length : 0),
      el("span", {}, topic ? knownText(topic) : "Not played yet."),
    ),
  );
}

// What to do now: the last topic played or, the first time, your own notes.
function todayCard() {
  const { topics, notes: saved } = store.read();
  const options = [
    ...samples.map(({ id, title: name }) => ({ id, name, play: () => startSample(id) })),
    ...saved.map((note) => ({ id: note.id, name: note.title, play: () => playNote(note) })),
  ].filter(({ id }) => topics[id]);
  const last = options.sort((a, b) => topics[b.id].when - topics[a.id].when)[0];
  return el(
    "section",
    { class: "today" },
    last
      ? [el("h2", {}, `Keep going with ${last.name}`), el("p", {}, knownText(topics[last.id])), primary("Play again", last.play)]
      : [
          el("h2", {}, "Your own notes"),
          el("p", {}, "Paste them or upload a PDF, and get questions made from them."),
          primary("Add your notes", newNotes),
        ],
    chameleon(),
  );
}

function home() {
  const { topics, notes: saved, misses } = store.read();
  return el(
    "div",
    { class: "page" },
    topBar(),
    el("div", { class: "head" }, title("What do you want to study?"), stats()),
    el("p", { class: "alert", role: "alert" }, homeError),
    todayCard(),
    misses.length > 0 &&
      el(
        "section",
        { class: "strip" },
        el("div", {}, el("h2", {}, `${count(misses.length, "question")} to review`), el("p", {}, "You missed the reason. Try again without spending time on the rest.")),
        secondary("Review now", startReview),
      ),
    el("h2", {}, "Your notes"),
    el(
      "ul",
      { class: "cards" },
      saved.map((note) => topicCard({ name: note.title, picture: "notes", topic: topics[note.id], onclick: () => playNote(note) })),
      el("li", {}, el("button", { class: "card add", type: "button", onclick: newNotes }, el("span", { class: "tile" }, icon("plus")), el("strong", {}, "Add your notes"), el("span", {}, "Text or PDF, in English."))),
    ),
    samples.length > 0 && [
      el("h2", {}, "Ready-made topics"),
      el(
        "ul",
        { class: "cards" },
        samples.map(({ id, title: name }) => topicCard({ name, picture: SAMPLE_ICONS[id] ?? "notes", topic: topics[id], onclick: () => startSample(id) })),
      ),
    ],
    lengthPicker(),
  );
}

// The first click asks, and the second one deletes.
function deleteButton(text, remove) {
  const button = link(text, () => {
    if (button.dataset.sure) return remove();
    button.dataset.sure = "yes";
    button.textContent = "Press again to delete it for good";
  });
  button.addEventListener("blur", () => {
    delete button.dataset.sure;
    button.textContent = text;
  });
  return button;
}

function newNotes() {
  notes = blankNotes();
  go("notes");
}

function playNote(note) {
  notes = { ...blankNotes(), ...note };
  startOwnNotes();
}

function library() {
  const { notes: saved, topics } = store.read();
  const rows = saved.map((note) =>
    el(
      "li",
      {},
      el(
        "div",
        {},
        el("h2", {}, note.title),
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
      el("button", { class: "secondary", type: "button", "aria-label": `Play ${note.title}`, onclick: () => playNote(note) }, "Play"),
    ),
  );
  return el(
    "div",
    { class: "page" },
    topBar(),
    el("div", { class: "head" }, title("My notes"), rows.length > 0 && primary("Add notes", newNotes)),
    rows.length > 0
      ? [el("ul", { class: "rows" }, rows), el("p", { class: "privacy" }, "They are saved only in this browser. Every game makes new questions.")]
      : blank("You have no notes yet", "Add what you are studying and I will keep it here, ready to play again.", primary("Add your notes", newNotes)),
  );
}

// An empty page always says what to do next.
const blank = (heading, text, button) =>
  el("div", { class: "blank" }, el("div", { class: "say" }, chameleon(), el("div", { class: "bubble" }, el("h2", {}, heading), el("p", {}, text))), button);

// --- Review and progress ------------------------------------------------------

function review() {
  const { misses } = store.read();
  const topics = Object.groupBy ? Object.groupBy(misses, ({ topic }) => topic) : { "All topics": misses };
  return el(
    "div",
    { class: "page" },
    topBar(),
    title("Review your misses"),
    misses.length > 0
      ? [
          el("p", { class: "privacy" }, "These are the questions whose reason you missed. Get the reason right and they leave this list."),
          el(
            "ul",
            { class: "rows" },
            Object.entries(topics).map(([name, list]) => el("li", {}, name, el("span", { class: "tag" }, count(list.length, "question")))),
          ),
          lengthPicker(),
          el("div", { class: "actions" }, primary("Start the review", startReview)),
        ]
      : blank("Nothing to review", "When you miss a reason, the question waits for you here.", primary("Play a game", () => go("home"))),
  );
}

function progress() {
  const { topics, mistakes, points } = store.read();
  const rows = Object.values(topics).sort((a, b) => b.when - a.when);
  const fooled = Object.entries(mistakes).sort(([, a], [, b]) => b.missed / b.seen - a.missed / a.seen);
  const row = (name, share, text) => el("li", {}, el("span", {}, name), meter(share), el("small", {}, text));
  return el(
    "div",
    { class: "page" },
    topBar(),
    el("div", { class: "head" }, title("Your progress"), stats()),
    rows.length === 0 && blank("Nothing here yet", "Play your first game and I will remember what you know.", primary("Play a game", () => go("home"))),
    rows.length > 0 && [
      el("h2", {}, "Topics you can explain"),
      el("ul", { class: "bars" }, rows.map((topic) => row(topic.title, known(topic) / topic.recent.length, `${known(topic)} of your last ${topic.recent.length}`))),
    ],
    fooled.length > 0 && [
      el("h2", {}, "Mistakes that fool you"),
      el("ul", { class: "bars fooled" }, fooled.map(([type, { seen, missed }]) => row(ERROR_NAMES[type], missed / seen, missed ? `${missed} of ${count(seen, "time")}` : "Never"))),
    ],
    (points > 0 || rows.length > 0) &&
      deleteButton("Delete my progress", () => {
        store.reset();
        render();
      }),
  );
}

// --- Tutorial -----------------------------------------------------------------

const TUTORIAL = [
  ["idle", "I hide in your notes", "I ask you five kinds of question about them: true or false, the right answer, the false sentence, the mistake, and what would happen if…"],
  ["nod", "Then I ask you why", "The answer is worth 1 point, and the reason is worth 2. If you miss the answer, I show it to you and you can still earn the reason."],
  ["sad", "I turn red when you miss it", "Don't worry. The question waits for you in Review misses until you can explain it."],
  ["happy", "I turn green when you know why", "In the last question you write the reason yourself, and the AI tells you what is missing."],
];

function tutorial() {
  const [mood, heading, text] = TUTORIAL[tutorialStep];
  const last = tutorialStep === TUTORIAL.length - 1;
  const move = (step) => () => {
    tutorialStep += step;
    render();
  };
  const finish = () => {
    store.update((state) => (state.tutorial = true));
    tutorialStep = 0;
    go("home");
  };
  const cam = chameleon();
  // "nod" only lasts a moment, and here it has to stay while the student reads.
  setTimeout(() => setMood(cam, mood === "nod" ? "happy" : mood), 250);
  return el(
    "div",
    { class: "page tutorial" },
    topBar(),
    cam,
    el("p", { class: "steps-left" }, `${tutorialStep + 1} of ${TUTORIAL.length}`),
    title(heading),
    el("p", {}, text),
    el("div", { class: "actions" }, primary(last ? "Choose a topic" : "Next", last ? finish : move(1)), tutorialStep > 0 && secondary("Back", move(-1)), !last && link("Skip", finish)),
  );
}

function lengthPicker() {
  const choices = { short: "Short: 3 questions", long: "Long: up to 5 questions" };
  return el(
    "fieldset",
    { class: "pills length" },
    el("legend", {}, "Length of the game"),
    Object.entries(choices).map(([value, text]) => {
      const input = el("input", { type: "radio", name: "length", value, onchange: () => prefs.set({ length: value }) });
      input.checked = prefs.values.length === value;
      return el("label", {}, input, text);
    }),
  );
}

function notesPage() {
  const alert = el("p", { class: "alert", role: "alert" }, notes.error);
  const change = (changes) => {
    Object.assign(notes, { error: "" }, changes);
    go("notes");
  };
  const picker = el("input", {
    type: "file",
    accept: "application/pdf,.pdf",
    hidden: true,
    onchange: () => picker.files[0] && change({ file: picker.files[0] }),
  });
  const submit = (event) => {
    event.preventDefault();
    if (!notes.file && !notes.text.trim()) alert.textContent = "Paste your notes first.";
    else if (notes.file?.size > MAX_PDF_BYTES) {
      alert.textContent = "This PDF is too big. Use one up to 2 MB and 10 pages.";
    } else startOwnNotes();
  };
  const textarea = el("textarea", {
    id: "notes",
    "aria-describedby": "notes-help",
    spellcheck: "false",
    oninput: () => (notes.text = textarea.value),
  });
  textarea.value = notes.text;
  const name = el("input", { id: "note-title", type: "text", maxlength: 60, placeholder: "For example: Biology, unit 3", oninput: () => (notes.title = name.value) });
  name.value = notes.title;
  const keep = () => {
    if (!notes.text.trim()) return (alert.textContent = "Paste your notes first.");
    if (!keepNote(notes.title.trim() || "My notes")) return (alert.textContent = NOT_SAVED);
    go("library");
  };

  const source = notes.file
    ? [
        el("p", {}, "Your PDF: ", el("strong", {}, notes.file.name)),
        link("Paste text instead", () => change({ file: null })),
      ]
    : [
        el("label", { for: "notes", class: "hidden-text" }, "Your notes"),
        el("p", { id: "notes-help" }, "In English, up to 5,000 characters."),
        textarea,
        el("p", {}, link("Upload a PDF instead", () => picker.click()), " Up to 2 MB and 10 pages."),
      ];
  return el(
    "div",
    { class: "page" },
    topBar(),
    title(notes.id ? "Edit your notes" : notes.file ? "Use your PDF" : "Add your notes"),
    el(
      "form",
      { class: "notes-form", onsubmit: submit },
      el("label", { for: "note-title" }, "Title"),
      name,
      source,
      picker,
      el(
        "p",
        { class: "privacy" },
        "Leave out anything personal. Your notes are sent to Groq to write the questions, and saved only in this browser.",
      ),
      lengthPicker(),
      alert,
      el("div", { class: "actions" }, el("button", { class: "primary" }, "Make my game"), notes.id && secondary("Save and close", keep)),
    ),
  );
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
function startGame(quest, { isSample, topicKey, local = false }) {
  store.update((state) => (state.tutorial = true));
  game = { quest, isSample, topicKey, local, index: 0, log: [], reported: new Set(), score: 0, bar: 0 };
  openQuestion();
}

function openQuestion() {
  Object.assign(game, { stage: "answer", mood: "idle", choice: null, shown: 0, first: null, reasons: null, text: "", notice: "", end: null });
  go("round");
}

async function startSample(id) {
  const from = view;
  try {
    const quest = await request(`/api/samples/${id}?short=${prefs.values.length === "short"}`, { method: "POST" });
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
function startReview() {
  const chosen = store.read().misses.slice(0, prefs.values.length === "short" ? 3 : 5);
  if (chosen.length === 0) return go("review");
  const questions = chosen.map((miss) => ({
    ...miss,
    options: ["TRUE_FALSE", "FIND_MISTAKE"].includes(miss.kind) ? miss.options : mix(miss.options),
    reasons: mix(miss.reasons),
  }));
  startGame({ topic: "Review", questions }, { local: true });
}

function localReply({ index, step, choice }) {
  const { options, reasons, answer, reason, quote, error_type } = game.quest.questions[index];
  const right = step === "answer" ? options.indexOf(answer) : reasons.indexOf(reason);
  const told = step === "answer" ? { reasons } : { reason, quote, error_type };
  return { ...told, right, correct: choice === right };
}

let latestAttempt = null;

async function startOwnNotes() {
  const body = new FormData();
  if (notes.file) body.append("file", notes.file);
  else body.append("text", notes.text);
  body.append("short", prefs.values.length === "short");
  // The student may leave, or start again, before the answer arrives.
  const attempt = (latestAttempt = Symbol("attempt"));
  const stillWaiting = () => view === "loading" && latestAttempt === attempt;
  notes.error = "";
  go("loading");
  try {
    const quest = await request("/api/quest", { method: "POST", body });
    if (!stillWaiting()) return;
    if (quest.notes) Object.assign(notes, { text: quest.notes, file: null });
    const saved = keepNote(notes.title.trim() || quest.topic);
    startGame(quest, { isSample: false, topicKey: notes.id });
    if (!saved) game.notice = NOT_SAVED;
  } catch (error) {
    if (!stillWaiting()) return;
    notes.error = error.message;
    go("notes");
  }
}

// --- Round --------------------------------------------------------------------

// Stages: "answer", then "why" (pick the reason) or "explain" (write it, in the last question), and "done".
const current = () => game.quest.questions[game.index];
const fromSample = () => current().isSample ?? game.isSample;
const isLast = () => game.index === game.quest.questions.length - 1;
const whose = () => (fromSample() ? "the notes" : "your notes");
const rightAnswer = () => current().options[game.first.right];

// What each kind of question says. The calm texts are for Focus mode, which shows one option at a time.
const KINDS = {
  TRUE_FALSE: () => ({ title: "True or false?", lead: "Think of the reason too. I will ask." }),
  BEST_ANSWER: () => ({ title: current().prompt, lead: "Pick the right answer.", calm: "Is this the right answer?", confirm: "This is the answer" }),
  FIND_FALSE: () => ({
    title: "Which sentence is false?",
    lead: `The other two are in ${whose()}.`,
    calm: "Is this sentence false?",
    confirm: "This one is false",
    next: "Next sentence",
  }),
  FIND_MISTAKE: () => ({
    title: "This sentence has a mistake. Where?",
    lead: "Pick the part that has to change.",
    calm: "Is the mistake in this part?",
    confirm: "The mistake is here",
    next: "Next part",
  }),
  WHAT_IF: () => ({ title: current().prompt, lead: `Use what ${whose()} say.`, calm: "Is this what happens?", confirm: "This is what happens" }),
};

// The moments when the student chooses one of several texts.
function asking() {
  if (game.stage === "answer") {
    return { options: current().options, empty: "Choose an answer first.", next: "Next answer", ...KINDS[current().kind]() };
  }
  return {
    title: game.first.correct ? "Right. But why?" : "Not quite. This is the answer. Why?",
    lead: game.notice || "Saying why is worth double.",
    options: game.reasons,
    empty: "Choose a reason first.",
    calm: "Is this why?",
    confirm: "This is why",
    next: "Next reason",
  };
}

// The solved question, shown while the student thinks about why. `mark` highlights the answer.
function solved(mark = (text) => el("mark", {}, text)) {
  const { kind, prompt, options } = current();
  const answer = rightAnswer();
  if (kind === "FIND_FALSE") return [`${answer} `, mark("False")];
  if (kind !== "FIND_MISTAKE") return [`${prompt} `, mark(answer)];
  return options.flatMap((piece, i) => [i === game.first.right ? mark(piece) : piece, " "]);
}

const solvedText = () => {
  const text = solved((part) => part).join("").trim();
  const full = current().kind === "FIND_MISTAKE" ? `${text} The mistake: ${rightAnswer()}` : text;
  return /[.!?]$/.test(full) ? full : `${full}.`;
};

async function send(path, body, button, alert) {
  if (button.getAttribute("aria-disabled")) return;
  const asked = game;
  const { index, stage } = game;
  const label = button.textContent;
  const stillHere = () => view === "round" && game === asked && game.index === index && game.stage === stage;
  button.setAttribute("aria-disabled", "true");
  button.textContent = "Checking…";
  alert.textContent = "";
  try {
    const reply = game.local ? localReply({ index, ...body }) : await post(`/api/quest/${game.quest.quest_id}/${path}`, { index, ...body });
    if (stillHere()) receive(reply);
  } catch (error) {
    if (!stillHere()) return;
    if (error.status === 404) return leave(error.message);
    button.removeAttribute("aria-disabled");
    button.textContent = label;
    alert.textContent = error.message;
  }
}

const choose = (choice, button, alert) => {
  game.choice = choice;
  send("answer", { step: game.stage, choice }, button, alert);
};

function receive(reply) {
  if (game.stage === "answer") {
    game.first = reply;
    game.reasons = reply.reasons;
    game.stage = reply.reasons ? "why" : "explain";
    game.mood = reply.correct ? "nod" : "wince";
    play(game.mood);
  } else if (!reply.quote) {
    // The AI could not read the written reason, so the student picks one instead.
    game.reasons = reply.reasons;
    game.notice = "We can't read your reason right now. Pick one instead.";
    game.stage = "why";
    game.mood = "idle";
  } else {
    const why = reply.verdict ? VERDICTS[reply.verdict] : reply.correct ? "got" : "missed";
    game.end = { ...reply, why, picked: game.choice, points: ANSWER_POINTS * game.first.correct + WHY_POINTS[why] };
    game.log.push({ ...game.end, right: game.first.correct, solved: solvedText(), shown: el("span", {}, solved((text) => el("strong", {}, text))) });
    game.reasons = reply.reasons ?? game.reasons;
    remember();
    game.stage = "done";
    game.mood = { got: "happy", partly: "nod", missed: "sad" }[why];
    play(game.mood);
  }
  if (game.stage !== "done") game.choice = null;
  game.shown = 0;
  render();
}

// Saves the points, and the whole question in case it has to be reviewed.
function remember() {
  const { kind, prompt, options } = current();
  const { reason, quote, error_type, why, points } = game.end;
  const { topicKey, topic, isSample } = { topicKey: game.topicKey, topic: game.isSample ? game.quest.topic : notes.title, isSample: game.isSample, ...(game.local && current()) };
  store.record({ topicKey, topic, isSample, kind, prompt, options, answer: rightAnswer(), reasons: game.reasons, reason, quote, error_type }, { right: game.first.correct, why, points });
}

function advance() {
  if (isLast()) {
    store.finishGame();
    play("end");
    return go("results");
  }
  game.index += 1;
  openQuestion();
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

const pointsText = (points) => (points ? `+${points} ${points === 1 ? "point" : "points"}` : "No points this time");
const nextButton = () => primary(isLast() ? "See my results" : "Next question", advance);

function round() {
  const screens = { answer: choice, why: choice, explain, done };
  const calm = { answer: calmChoice, why: calmChoice, explain: calmExplain, done: calmDone };
  return (inFocus() ? calm : screens)[game.stage]();
}

function roundBar() {
  const total = game.quest.questions.length;
  const steps = { answer: 0, why: 0.5, explain: 0.5, done: 1 };
  const fill = el("i");
  fill.style.setProperty("--before", `${game.bar}%`);
  game.bar = Math.max(3, ((game.index + steps[game.stage]) / total) * 100);
  fill.style.setProperty("--done", `${game.bar}%`);
  return el(
    "header",
    { class: "bar" },
    iconButton("close", "Leave this game", () => leave()),
    el("div", { class: "progress", "aria-hidden": "true" }, fill),
    el("span", {}, el("span", { class: "hidden-text" }, `${game.quest.topic}, question `), `${game.index + 1} of ${total}`),
    scoreBox(),
    iconButton("look", "Appearance", openLook),
  );
}

// Counts up from the last score shown to the new one.
function scoreBox() {
  const before = game.score;
  const points = game.log.reduce((sum, entry) => sum + entry.points, 0);
  game.score = points;
  const write = (number) => `${number} ${number === 1 ? "point" : "points"}`;
  const shown = el("span", { "aria-hidden": "true" }, write(points));
  if (points > before && moves()) {
    shown.textContent = write(before);
    for (let i = before + 1; i <= points; i += 1) setTimeout(() => (shown.textContent = write(i)), 250 + 180 * (i - before));
  }
  return el("strong", { class: points > before ? "score up" : "score" }, shown, el("span", { class: "hidden-text" }, write(points)));
}

// Every step looks the same: the chameleon speaks, there is something to do, and one button.
function board({ heading, lead, body, extra, foot }) {
  return el(
    "div",
    { class: "round" },
    roundBar(),
    el(
      "div",
      { class: "mid" },
      el(
        "div",
        { class: "say" },
        chameleon(game.mood),
        el("div", { class: "bubble" }, title(heading), lead && el("p", {}, lead)),
      ),
      body,
      el("div", { class: "extra" }, extra, reportLink()),
    ),
    foot,
  );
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
      button.textContent = "We couldn't send it. Try again";
    }
  });
  return button;
}

const claim = () => el("p", { class: "claim" }, solved());

function choice() {
  const q = asking();
  const { kind, prompt } = current();
  const first = game.stage === "answer";
  const alert = el("p", { class: "alert", role: "alert" });
  const options = q.options.map((text, i) => {
    const onchange = () => {
      game.choice = i;
      alert.textContent = "";
    };
    const input = el("input", { type: "radio", name: "choice", onchange });
    input.checked = game.choice === i;
    return el("label", {}, input, el("i"), el("span", {}, text));
  });
  const confirm = primary("Check", () => {
    if (game.choice === null) alert.textContent = q.empty;
    else choose(game.choice, confirm, alert);
  });
  const shape = first && { TRUE_FALSE: " pair", FIND_MISTAKE: " pieces" }[kind];
  return board({
    heading: q.title,
    lead: q.lead,
    body: [
      first ? kind === "TRUE_FALSE" && el("p", { class: "claim" }, prompt) : claim(),
      el("fieldset", {}, el("legend", { class: "hidden-text" }, q.title), el("div", { class: `answers${shape || ""}` }, options)),
    ],
    foot: el("div", { class: "foot" }, el("div", {}, alert), confirm),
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

function explainButton(alert) {
  const confirm = primary("Check my reason", () => {
    if (!game.text.trim()) alert.textContent = "Write your reason first.";
    else send("explain", { text: game.text.trim() }, confirm, alert);
  });
  return confirm;
}

function explain() {
  const alert = el("p", { class: "alert", role: "alert" });
  return board({
    heading: game.first.correct ? "Right. Now convince me." : "Not quite. This is the answer. Why?",
    lead: "This time you write the reason.",
    body: [claim(), el("div", { class: "reason" }, reasonBox())],
    foot: el("div", { class: "foot" }, el("div", {}, alert), explainButton(alert)),
  });
}

function done() {
  const { why, verdict: graded, right, picked, quote, points, error_type: type } = game.end;
  const [heading, lead] = verdict();
  const part = (kind, name, text) => text && el("div", { class: kind }, el("dt", {}, name), el("dd", {}, text));
  const list = graded
    ? el(
        "dl",
        { class: "feedback" },
        part("wrote", "You wrote", game.text.trim()),
        part("understood", "What you got", game.end.understood),
        why !== "got" && part("missing", "What was missing", game.end.missing || game.end.reason),
      )
    : el(
        "ul",
        { class: "answers" },
        game.reasons.map((text, i) => {
          const mark = i === right ? "good" : i === picked && "bad";
          const label = i === right ? "The reason" : i === picked && "Your answer";
          return el("li", { class: mark ? `told ${mark}` : "told" }, el("i"), el("span", {}, text), label && el("small", {}, label));
        }),
      );
  return board({
    heading,
    lead,
    body: [claim(), list],
    extra: type && el("p", {}, "Kind of mistake: ", el("strong", {}, ERROR_NAMES[type])),
    foot: el(
      "div",
      { class: { got: "foot won", partly: "foot", missed: "foot lost" }[why] },
      el("div", {}, el("strong", {}, pointsText(points)), el("p", {}, fromSample() ? "The notes say: " : "Your notes say: ", el("q", {}, quote))),
      nextButton(),
    ),
  });
}

// --- Round in Focus mode --------------------------------------------------------

function listenButton(text) {
  if (!window.speechSynthesis) return null;
  return secondary("Listen", () => {
    speechSynthesis.cancel();
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = "en-US";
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
  if (game.stage === "answer" && current().kind === "TRUE_FALSE") {
    const { prompt, options } = current();
    const buttons = options.map((text, i) => secondary(text, () => choose(i, buttons[i], alert)));
    return calmScreen(title(q.title), el("p", { class: "big" }, prompt), el("div", { class: "actions" }, buttons, listenButton(prompt)), alert);
  }
  const text = q.options[game.shown];
  const context = game.stage === "why" ? solvedText() : current().prompt;
  const move = (step) => () => {
    game.shown = (game.shown + step) % q.options.length;
    render();
  };
  const confirm = primary(q.confirm, () => choose(game.shown, confirm, alert));
  return calmScreen(
    title(`${context} ${q.calm}`.trim()),
    el("p", { class: "big" }, text),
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
  return calmScreen(title(solvedText()), el("div", { class: "reason" }, reasonBox()), el("div", { class: "actions" }, explainButton(alert)), alert);
}

function calmDone() {
  const { quote, reason, missing, points } = game.end;
  const [heading, lead] = verdict();
  return calmScreen(
    title(`${heading} ${lead} ${pointsText(points)}.`),
    el("q", { class: "big" }, quote),
    el("p", { class: "why" }, missing || reason),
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
  const tag = (kind, text) => el("span", { class: `tag ${kind}` }, text);
  const rows = log.map(({ shown, right, why, quote }) =>
    el(
      "li",
      {},
      shown,
      el("span", { class: "tags" }, tag(right ? "got" : "missed", right ? "✓ Answer" : "✗ Answer"), tag(why, WHY_TAGS[why])),
      why !== "got" && el("p", {}, "Read this again: ", el("q", {}, quote)),
    ),
  );
  return el(
    "div",
    { class: "page" },
    topBar(),
    el(
      "div",
      { class: "say" },
      chameleon(explained === total ? "happy" : "idle"),
      el(
        "div",
        { class: "bubble" },
        title(`You explained ${explained} of ${total}.`),
        el("p", {}, `You got ${answered} of ${total} answers right. That is ${points} of ${total * (ANSWER_POINTS + WHY_POINTS.got)} points.`),
      ),
    ),
    stats(),
    el("ul", { class: "rows log" }, rows),
    el(
      "div",
      { class: "actions" },
      primary("Back to home", () => leave()),
      explained < total && secondary("Review what I missed", startReview),
      secondary("Download a summary", downloadSummary),
    ),
  );
}

function downloadSummary() {
  const parts = game.log.map(
    ({ solved: text, right, why, reason, quote, error_type: type }) =>
      `## ${text}\n\n- Answer: ${right ? "right" : "missed"}\n- Why: ${{ got: "right", partly: "almost", missed: "missed" }[why]}\n- The reason: ${reason}\n- The notes say: ${quote}\n${type ? `- Kind of mistake: ${ERROR_NAMES[type]}\n` : ""}`,
  );
  const file = new Blob([`# ${game.quest.topic}\n\n${parts.join("\n")}`], { type: "text/markdown" });
  const url = URL.createObjectURL(file);
  el("a", { href: url, download: "trialquest-summary.md" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Appearance -------------------------------------------------------------------

function fillLook() {
  for (const input of look.querySelectorAll("input")) input.checked = prefs.values[input.name] === input.value;
}

function changeLook(changes) {
  const wasFocus = inFocus();
  if (changes) prefs.set(changes);
  else prefs.reset();
  if (game && inFocus() !== wasFocus) {
    game.shown = game.choice ?? 0;
    render({ keepFocus: true });
  }
}

look.addEventListener("change", ({ target }) => changeLook({ [target.name]: target.value }));
look.querySelector("#look-reset").addEventListener("click", () => {
  changeLook();
  fillLook();
});
// A click on the dialog itself, and not on its content, is a click outside.
for (const dialog of [look, menu]) {
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close());
}

// --- Start ------------------------------------------------------------------------

const screens = { landing, tutorial, home, library, notes: notesPage, review, progress, loading, round, results };
render();
request("/api/samples")
  .then((list) => (samples = list))
  .catch((error) => (homeError = error.message))
  .finally(() => view === "home" && render({ keepFocus: true }));
