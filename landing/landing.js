import { travel } from "./travel.js";

// The website that presents TrialQuest. The game is another one, so here there are only links to it.
const GAME = "https://trialquest.onrender.com";
const app = location.hostname === "localhost" ? "http://localhost:8000" : GAME;
for (const link of document.querySelectorAll(`a[href^="${GAME}"]`)) link.href = link.href.replace(GAME, app);

// The free server of the game sleeps when nobody plays. This wakes it up while you read, and says so if it is slow.
const wake = document.querySelector("#wake");
const usual = wake.textContent;
const slow = setTimeout(() => (wake.textContent = "The free server is waking up, it can take up to a minute. Try the round below while you wait."), 2500);
fetch(`${app}/health`, { mode: "no-cors" })
  .then(() => {
    clearTimeout(slow);
    wake.textContent = usual;
  })
  .catch(() => {});

// The round of the game in small: play the answer, then write why. This page has no AI, so it only shows the reason we expected.
const EXPECTED = "The tilt of the Earth makes the seasons, not its distance from the Sun.";
const PROOF = "In the notes: “The distance changes by only about 3% during the year, too little to cause the seasons: Earth is even closest in the northern winter.”";

const say = document.querySelector(".say");
const hand = document.querySelector(".hand");
const cam = document.querySelector(".ask .cam");
const slots = document.querySelectorAll(".slot");

function make(tag, className, text, onclick) {
  const node = document.createElement(tag);
  Object.assign(node, { className, textContent: text, onclick });
  if (tag === "button") node.type = "button";
  return node;
}

function lay(slot, label, text, className = "card arrive") {
  slot.replaceChildren(make("small", "", label), text);
  slot.className = className;
}

function deal() {
  hand.replaceChildren(
    ...["True", "False"].map((text) =>
      make("button", "card", text, () => {
        const right = text === "False";
        cam.dataset.mood = right ? "happy" : "sad";
        say.textContent = right ? "Right. But why?" : "Not quite: it is false. But why?";
        lay(slots[0], "The answer", "False", "card green arrive answer");
        askWhy(right);
      }),
    ),
  );
}

function askWhy(right) {
  const form = make("form", "reason");
  const label = make("label", "", "Why is it false? Write it in your own words.");
  const area = Object.assign(make("textarea"), { id: "reason", rows: 3, maxLength: 400, required: true });
  label.htmlFor = area.id;
  const send = make("button", "button", "Compare my reason");
  send.type = "submit";
  form.append(label, area, send, make("small", "", "This page has no AI: what you write stays in your browser."));
  form.onsubmit = (event) => {
    event.preventDefault();
    const written = area.value.trim();
    if (!written) return area.focus();
    say.textContent = `${right ? "You had the answer." : "You missed the answer."} Now compare the reasons. In the game, an AI reads yours and tells you what you got and what is missing.`;
    lay(slots[1], "Your reason", written);
    lay(slots[2], "The reason we expected", EXPECTED);
    slots[2].append(make("small", "", PROOF));
    end();
    hand.querySelector("a").focus({ preventScroll: true });
    say.scrollIntoView({ block: "nearest" });
  };
  hand.replaceChildren(form);
  area.focus({ preventScroll: true });
  form.scrollIntoView({ block: "nearest" });
}

function end() {
  const play = make("a", "button", "Play a whole game");
  play.href = `${app}/#play`;
  const again = make("button", "again", "Play this one again", () => {
    slots.forEach((slot) => (slot.className = "card slot"));
    cam.dataset.mood = "idle";
    say.textContent = "Pick a card.";
    deal();
    hand.querySelector("button").focus({ preventScroll: true });
  });
  const box = make("div", "ending");
  box.append(play, again);
  hand.replaceChildren(box);
}

deal();

// A screen reader keeps the question as the name of the card, and reads the answer after it once it is turned.
document.querySelectorAll(".turn").forEach((card, i) => {
  const question = card.querySelector("b");
  const answer = card.querySelector(".back");
  question.id = `faq-${i}`;
  answer.id = `faq-${i}-answer`;
  card.setAttribute("aria-labelledby", question.id);
  card.onclick = () => {
    const open = card.getAttribute("aria-expanded") === "false";
    card.setAttribute("aria-expanded", open);
    if (open) card.setAttribute("aria-describedby", answer.id);
    else card.removeAttribute("aria-describedby");
  };
});

function lookAt(clientX, clientY) {
  for (const svg of document.querySelectorAll(".cam")) {
    const box = svg.getBoundingClientRect();
    const [x, y] = [clientX - box.left - box.width / 2, clientY - box.top - box.height * 0.3];
    const reach = 5 / Math.max(60, Math.hypot(x, y));
    svg.style.setProperty("--look-x", `${x * reach}px`);
    svg.style.setProperty("--look-y", `${y * reach}px`);
  }
}

addEventListener("pointermove", ({ clientX, clientY }) => lookAt(clientX, clientY));
travel(lookAt);
