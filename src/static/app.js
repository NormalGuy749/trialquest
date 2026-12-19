// The browser only draws what the server has already decided to reveal.

const ERROR_NAMES = {
  WRONG_FACT: "Wrong fact",
  TERM_CONFUSION: "Mixed-up terms",
  CORRELATION_VS_CAUSATION: "Coincidence, not cause",
  INVERTED_DIRECTION: "Reversed order",
  OVER_SCOPE: "Overgeneralized",
  MISSING_CONDITION: "Missing condition",
  FALSE_ANALOGY: "False comparison",
};
// From best to worst.
const RESULTS = {
  caught: ["✓", "Caught"],
  resolved: ["✓", "Fixed in the quick question"],
  needs_review: ["!", "Review this"],
};
const MAX_PDF_BYTES = 2 * 1024 * 1024;
const GENERIC_ERROR = "That didn't work. Check your connection and try again.";

const root = document.querySelector("#view");
const menu = document.querySelector("#menu");
const look = document.querySelector("#look");

let view = "home"; // home, notes, loading, round or results
let samples = [];
let notes = { text: "", file: null, error: "" };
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

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

const title = (text, className) => el("h1", { tabindex: -1, class: className }, text);
const primary = (text, onclick) => el("button", { class: "primary", type: "button", onclick }, text);
const secondary = (text, onclick) => el("button", { class: "secondary", type: "button", onclick }, text);
const link = (text, onclick, className = "") =>
  el("button", { class: `link ${className}`, type: "button", onclick }, text);
const brand = () => el("p", { class: "brand" }, icon("logo"), el("span", {}, "TrialQuest"));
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
  view = next;
  render();
}

function render({ keepFocus = false } = {}) {
  window.speechSynthesis?.cancel();
  document.body.dataset.menu = view !== "round" ? "full" : inFocus() ? "none" : "rail";
  drawMenu(document.querySelector("#side"));
  root.replaceChildren(screens[view]());
  if (keepFocus) return;
  window.scrollTo(0, 0);
  root.querySelector("h1").focus({ preventScroll: true });
}

function drawMenu(place) {
  const item = (name, text, onclick, current) =>
    el(
      "li",
      {},
      el("button", { type: "button", "aria-current": current && "page", onclick }, icon(name), el("span", {}, text)),
    );
  const open = (next) => () => {
    menu.close();
    homeError = "";
    go(next);
  };
  const openLook = () => {
    menu.close();
    fillLook();
    look.showModal();
  };
  place.replaceChildren(
    el(
      "nav",
      { "aria-label": "Main" },
      brand(),
      el(
        "ul",
        {},
        item("play", "Play", open("home"), ["home", "round", "results"].includes(view)),
        item("notes", "My notes", open("notes"), ["notes", "loading"].includes(view)),
      ),
      el("ul", {}, item("look", "Appearance", openLook, false)),
    ),
  );
}

function menuButton() {
  const open = () => {
    drawMenu(menu);
    menu.showModal();
  };
  return el("button", { class: "open-menu", type: "button", onclick: open }, "Menu");
}

function focusSwitch() {
  const onchange = (event) => {
    prefs.set({ focus: event.target.checked ? "on" : "off" });
    if (game) game.shown = game.choice ?? 0;
    render({ keepFocus: true });
    root.querySelector("[role=switch]").focus();
  };
  const input = el("input", { type: "checkbox", role: "switch", onchange });
  input.checked = inFocus();
  return el("label", { class: "switch" }, input, "Focus mode");
}

const topBar = () => el("header", { class: "bar-top" }, brand(), focusSwitch(), menuButton());

// --- Home and notes ---------------------------------------------------------

function home() {
  const topics = samples.map(({ id, title: name }) =>
    el("li", {}, el("button", { type: "button", onclick: () => startSample(id) }, name, el("span", {}, "Start"))),
  );
  return el(
    "div",
    {},
    el(
      "div",
      { class: "poster" },
      topBar(),
      title("We slipped a false sentence in with your notes. Can you spot it?"),
      inFocus() && el("p", {}, "You will see one sentence at a time, and nothing else."),
      el("p", { class: "alert", role: "alert" }, homeError),
      topics.length > 0 && [el("p", {}, "Try it with ours:"), el("ul", { class: "topics" }, topics)],
      el("p", {}, topics.length > 0 ? "Or bring your own:" : "Bring your own:"),
      primary("Use my notes", () => go("notes")),
      !inFocus() &&
        el(
          "section",
          { class: "example" },
          el("h2", {}, "Here is one we caught earlier:"),
          el("p", {}, "TCP starts with a SYN packet."),
          el("p", { class: "odd" }, "UDP sends lost packets again by itself.", el("small", {}, "✗ This is the false one")),
        ),
    ),
    !inFocus() &&
      el(
        "section",
        { class: "proof proof-home" },
        el(
          "div",
          {},
          el("p", {}, "The notes say:"),
          el("q", {}, "Unlike TCP, UDP does not perform a handshake and does not retransmit lost packets automatically."),
        ),
      ),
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
    { class: "poster" },
    topBar(),
    title(notes.file ? "Use your PDF" : "Paste your notes"),
    el(
      "form",
      { class: "notes-form", onsubmit: submit },
      source,
      picker,
      el(
        "p",
        { class: "privacy" },
        "Leave out anything personal. Your notes are sent to Groq to write the questions.",
      ),
      alert,
      el("button", { class: "primary" }, "Find my false sentences"),
    ),
  );
}

const loading = () =>
  el(
    "div",
    { class: "poster loading", role: "status" },
    title("Reading your notes…"),
    el("p", {}, "This takes a few seconds."),
  );

function startGame(quest, isSample) {
  game = { quest, isSample, index: 0, log: [], reported: new Set() };
  openCase();
}

function openCase() {
  Object.assign(game, { stage: "statement", choice: null, shown: 0, picked: null, reasons: null, reveal: null });
  go("round");
}

async function startSample(id) {
  try {
    const quest = await request(`/api/samples/${id}`, { method: "POST" });
    if (view === "home") startGame(quest, true);
  } catch (error) {
    homeError = error.message;
    if (view === "home") go("home");
  }
}

let latestAttempt = null;

async function startOwnNotes() {
  const body = new FormData();
  if (notes.file) body.append("file", notes.file);
  else body.append("text", notes.text);
  // The student may leave, or start again, before the answer arrives.
  const attempt = (latestAttempt = Symbol("attempt"));
  const stillWaiting = () => view === "loading" && latestAttempt === attempt;
  notes.error = "";
  go("loading");
  try {
    const quest = await request("/api/quest", { method: "POST", body });
    if (stillWaiting()) startGame(quest, false);
  } catch (error) {
    if (!stillWaiting()) return;
    notes.error = error.message;
    go("notes");
  }
}

// --- Round --------------------------------------------------------------------

// Stages: statement, reason (only if the sentence was right), reveal, and after a mistake
// bridge and explained.
const currentCase = () => game.quest.cases[game.index];
const isLast = () => game.index === game.quest.cases.length - 1;
const notesSay = () => (game.isSample ? "The notes say:" : "Your notes say:");

// The three moments when the student chooses one of three texts.
function question() {
  if (game.stage === "statement") {
    return {
      title: "Which one is false?",
      lead: "Two of these come from the notes. One does not.",
      options: currentCase().statements,
      confirm: "This one is false",
      empty: "Choose the sentence you think is false.",
      calmTitle: "Is this sentence false?",
      calmConfirm: "This one is false",
      next: "Next sentence",
    };
  }
  if (game.stage === "reason") {
    const picked = `“${currentCase().statements[game.picked]}”`;
    return {
      title: "Right. Why is it false?",
      lead: picked,
      options: game.reasons,
      confirm: "Check my answer",
      empty: "Choose a reason first.",
      calmTitle: `You found it: ${picked} Is this why?`,
      calmConfirm: "This is why",
      next: "Next reason",
    };
  }
  return {
    title: game.reveal.bridge.question,
    long: true,
    lead: "A quick question on the same idea.",
    options: game.reveal.bridge.options,
    confirm: "Check my answer",
    empty: "Choose an answer first.",
    calmTitle: game.reveal.bridge.question,
    calmConfirm: "This is the answer",
    next: "Next answer",
  };
}

async function send(choice, button, alert) {
  if (button.getAttribute("aria-disabled")) return;
  const asked = game;
  const step = game.stage;
  const label = button.textContent;
  const stillHere = () => view === "round" && game === asked;
  button.setAttribute("aria-disabled", "true");
  button.textContent = "Checking…";
  alert.textContent = "";
  try {
    const body = { case_index: game.index, step, choice };
    const reply = await post(`/api/quest/${game.quest.quest_id}/answer`, body);
    if (stillHere() && game.stage === step) receive(step, choice, reply);
  } catch (error) {
    if (!stillHere()) return;
    if (error.status === 404) return leave(error.message);
    button.removeAttribute("aria-disabled");
    button.textContent = label;
    alert.textContent = error.message;
  }
}

function receive(step, choice, reply) {
  game.choice = null;
  game.shown = 0;
  if (step === "bridge") {
    game.outcome = reply;
    game.stage = "explained";
    if (reply.correct) game.log.at(-1).result = "resolved";
    return render();
  }
  if (step === "statement") game.picked = choice;
  if (reply.reasons) {
    game.reasons = reply.reasons;
    game.stage = "reason";
    return render();
  }
  game.reveal = reply;
  game.stage = "reveal";
  game.log.push({
    type: reply.error_type,
    sentence: currentCase().statements[reply.false_index],
    quote: reply.quote,
    reason: reply.reason,
    result: reply.correct ? "caught" : "needs_review",
  });
  render();
}

function advance() {
  if (game.stage === "reveal" && game.reveal.bridge) {
    game.stage = "bridge";
    render();
  } else if (isLast()) {
    go("results");
  } else {
    game.index += 1;
    openCase();
  }
}

function leave(message = "") {
  game = null;
  homeError = message;
  go("home");
}

function nextLabel() {
  if (game.stage === "reveal" && game.reveal.bridge) return "Try a quick question";
  return isLast() ? "See my results" : "Next one";
}

function verdict() {
  if (game.stage === "explained") return game.outcome.correct ? "✓ That's it." : "Not quite. Worth another look later.";
  if (game.reveal.correct) return "✓ You got it.";
  return game.reveal.picked_quote ? "Not that one. It is true." : "Right sentence, wrong reason.";
}

// Sometimes the right reason repeats the notes word for word.
const reasonText = () =>
  game.reveal.reason !== game.reveal.quote && el("p", { class: "why" }, game.reveal.reason);

function round() {
  const choosing = ["statement", "reason", "bridge"].includes(game.stage);
  if (inFocus()) return choosing ? calmChoice() : calmReveal();
  return el(
    "div",
    { class: "round" },
    el(
      "header",
      { class: "bar-top" },
      el("div", {}, el("strong", {}, game.quest.topic), el("span", {}, `${game.index + 1} of ${game.quest.cases.length}`)),
      el("div", {}, focusSwitch(), link("Leave", () => leave()), menuButton()),
    ),
    choosing ? deskChoice() : game.stage === "reveal" ? deskReveal() : deskExplained(),
  );
}

function reportLink() {
  const { quest, reported, index } = game;
  const thanks = () => el("span", { class: "report", role: "status" }, "Thanks. We will check it.");
  if (reported.has(index)) return thanks();
  const button = link(
    "Report a problem",
    async () => {
      try {
        await post(`/api/quest/${quest.quest_id}/report`, { case_index: index });
        reported.add(index);
        button.replaceWith(thanks());
      } catch {
        button.textContent = "We couldn't send it. Try again";
      }
    },
    "report",
  );
  return button;
}

function deskChoice() {
  const q = question();
  const alert = el("p", { class: "alert", role: "alert" });
  const options = q.options.map((text, i) => {
    const onchange = () => {
      game.choice = i;
      alert.textContent = "";
    };
    const input = el("input", { type: "radio", name: "choice", onchange });
    input.checked = game.choice === i;
    return el("label", {}, input, el("span", {}, text));
  });
  const confirm = primary(q.confirm, () => {
    if (game.choice === null) alert.textContent = q.empty;
    else send(game.choice, confirm, alert);
  });
  return [
    el(
      "div",
      { class: "desk" },
      el("div", {}, title(q.title, q.long && "long"), el("p", {}, q.lead)),
      el("fieldset", {}, el("legend", { class: "hidden-text" }, q.title), el("div", { class: "choices" }, options)),
    ),
    el("div", { class: "bar" }, reportLink(), alert, confirm),
  ];
}

function deskReveal() {
  const { false_index: odd, picked_quote: pickedQuote, quote } = game.reveal;
  const told = currentCase().statements.map((text, i) => {
    if (i === odd) return el("li", { class: "odd" }, text, el("small", {}, "✗ This is the false one"));
    const yours = i === game.picked;
    return el("li", { class: yours && "yours" }, text, yours && el("small", {}, "Your pick"));
  });
  return [
    el(
      "div",
      { class: "desk" },
      el("div", {}, title(verdict()), reportLink()),
      el(
        "div",
        {},
        el("ul", { class: "told" }, told),
        pickedQuote && el("p", { class: "told-proof" }, "The one you picked is true: ", el("strong", {}, `“${pickedQuote}”`)),
      ),
    ),
    el(
      "section",
      { class: "proof proof-panel" },
      el(
        "div",
        {},
        el("div", {}, el("p", {}, notesSay()), el("q", {}, quote), reasonText()),
        primary(nextLabel(), advance),
      ),
    ),
  ];
}

function deskExplained() {
  const { answer, explanation } = game.outcome;
  return [
    el(
      "div",
      { class: "desk" },
      title(verdict()),
      el(
        "ul",
        { class: "told" },
        el("li", { class: "plain" }, game.reveal.bridge.question),
        el("li", { class: "answer" }, answer),
        el("li", { class: "plain" }, explanation),
      ),
    ),
    el("div", { class: "bar" }, reportLink(), primary(nextLabel(), advance)),
  ];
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

const calmScreen = (className, ...content) =>
  el(
    "div",
    { class: `calm ${className}` },
    el("header", { class: "bar-top" }, focusSwitch(), link("Leave", () => leave())),
    el("div", { class: "stage" }, content),
  );

function calmChoice() {
  const q = question();
  const text = q.options[game.shown];
  const alert = el("p", { class: "alert", role: "alert" });
  const move = (step) => () => {
    game.shown = (game.shown + step) % q.options.length;
    render();
  };
  const confirm = primary(q.calmConfirm, () => send(game.shown, confirm, alert));
  return calmScreen(
    "",
    title(q.calmTitle),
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

function calmReveal() {
  const next = primary(nextLabel(), advance);
  if (game.stage === "explained") {
    const { answer, explanation } = game.outcome;
    return calmScreen(
      "",
      title(verdict()),
      el("p", { class: "big" }, answer),
      el("p", { class: "why" }, explanation),
      el("div", { class: "actions" }, next, listenButton(`${answer}. ${explanation}`)),
    );
  }
  const { quote, picked_quote: pickedQuote, false_index: odd } = game.reveal;
  return calmScreen(
    "proof",
    title(`${verdict()} ${notesSay()}`),
    el("q", { class: "big" }, quote),
    pickedQuote && el("p", { class: "why" }, `The false one was: “${currentCase().statements[odd]}”`),
    reasonText(),
    el("div", { class: "actions" }, next, listenButton(quote)),
  );
}

// --- Results ----------------------------------------------------------------------

function results() {
  const severity = Object.keys(RESULTS);
  const rows = new Map();
  for (const { type, result } of game.log) {
    const row = rows.get(type) ?? { result, times: 0 };
    row.times += 1;
    if (severity.indexOf(result) > severity.indexOf(row.result)) row.result = result;
    rows.set(type, row);
  }
  const caught = game.log.filter(({ result }) => result === "caught").length;
  const list = [...rows].map(([type, { result, times }]) => {
    const [mark, text] = RESULTS[result];
    return el(
      "li",
      {},
      el("span", {}, `${mark} ${ERROR_NAMES[type]}${times > 1 ? ` ×${times}` : ""}`),
      el("span", { class: result === "needs_review" && "review" }, text),
    );
  });
  return el(
    "div",
    { class: "round" },
    el("header", { class: "bar-top" }, el("div", {}, el("strong", {}, game.quest.topic)), menuButton()),
    el("div", { class: "desk" }, title(`You caught ${caught} of ${game.log.length}.`), el("ul", { class: "scores" }, list)),
    el(
      "div",
      { class: "bar" },
      link("Download a summary", downloadSummary, "report"),
      primary("Pick another topic", () => leave()),
    ),
  );
}

function downloadSummary() {
  const cases = game.log.map(
    ({ type, sentence, quote, reason, result }) =>
      `## ${ERROR_NAMES[type]}: ${RESULTS[result][1]}\n\n- False sentence: ${sentence}\n- The notes say: ${quote}\n- Why: ${reason}\n`,
  );
  const file = new Blob([`# ${game.quest.topic}\n\n${cases.join("\n")}`], { type: "text/markdown" });
  const url = URL.createObjectURL(file);
  el("a", { href: url, download: "trialquest-summary.md" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Appearance -------------------------------------------------------------------

function fillLook() {
  for (const input of look.querySelectorAll("input")) input.checked = prefs.values[input.name] === input.value;
}

look.addEventListener("change", ({ target }) => prefs.set({ [target.name]: target.value }));
look.querySelector("#look-reset").addEventListener("click", () => {
  prefs.reset();
  fillLook();
});
// A click on the dialog itself, and not on its content, is a click outside.
for (const dialog of [look, menu]) {
  dialog.addEventListener("click", (event) => event.target === dialog && dialog.close());
}

// --- Start ------------------------------------------------------------------------

const screens = { home, notes: notesPage, loading, round, results };
render();
request("/api/samples")
  .then((list) => (samples = list))
  .catch((error) => (homeError = error.message))
  .finally(() => view === "home" && render({ keepFocus: true }));
