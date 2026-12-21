import { travel } from "./travel.js";

// The website that presents TrialQuest. The game is another one, so here there are only links to it.
const GAME = "https://trialquest.onrender.com";
const app = location.hostname === "localhost" ? "http://localhost:8000" : GAME;
for (const link of document.querySelectorAll(`a[href^="${GAME}"]`)) link.href = link.href.replace(GAME, app);

// The free server of the game sleeps when nobody plays. This wakes it up while you read.
fetch(`${app}/health`, { mode: "no-cors" }).catch(() => {});

const ROUND = [
  { cards: ["True", "False"], right: 1, good: "Right. But why?", bad: "Not quite: it is false. But why?" },
  {
    cards: ["The Earth is at the same distance all year", "The tilt of the Earth makes the seasons", "The Sun shines with less power in winter"],
    right: 1,
    good: "You know it, and you know why. You keep the card.",
    bad: "I fooled you! It is the tilt of the Earth that makes the seasons.",
  },
];

const say = document.querySelector(".say");
const hand = document.querySelector(".hand");
const cam = document.querySelector(".ask .cam");
const slots = document.querySelectorAll(".slot");
const blank = [...slots].map((slot) => slot.textContent);

function make(tag, className, text, onclick) {
  const node = document.createElement(tag);
  Object.assign(node, { className, textContent: text, onclick });
  if (tag === "button") node.type = "button";
  return node;
}

function deal(step) {
  const { cards, right, good, bad } = ROUND[step];
  hand.replaceChildren(
    ...cards.map((text, i) =>
      make("button", "card", text, () => {
        cam.dataset.mood = i === right ? "happy" : "sad";
        say.textContent = i === right ? good : bad;
        slots[step].textContent = cards[right];
        slots[step].className = "card green arrive";
        if (step === 0) deal(1);
        else end();
        hand.querySelector("button, a").focus({ preventScroll: true });
      }),
    ),
  );
}

function end() {
  const play = make("a", "button", "Play a whole game");
  play.href = `${app}/#play`;
  const again = make("button", "again", "Play this one again", () => {
    slots.forEach((slot, i) => Object.assign(slot, { className: "card slot", textContent: blank[i] }));
    cam.dataset.mood = "idle";
    say.textContent = "Pick a card.";
    deal(0);
    hand.querySelector("button").focus({ preventScroll: true });
  });
  const box = make("div", "ending");
  box.append(play, again);
  hand.replaceChildren(box);
}

deal(0);

for (const card of document.querySelectorAll(".turn")) card.onclick = () => card.setAttribute("aria-expanded", card.getAttribute("aria-expanded") === "false");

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
