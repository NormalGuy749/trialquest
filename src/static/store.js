// Points, streak, misses and notes. They stay in this browser, and account.js also saves them when there is an account.

const KEY = "trialquest-progress";
const MAX_MISSES = 60;
const MAX_CARDS = 300;
const MAX_SAVED = 20; // questions kept with each of your notes
export const WELCOME_POINTS = 20;
const RECENT = 10; // how many questions decide how well you know a topic
const empty = () => ({ points: 0, days: [], topics: {}, mistakes: {}, misses: [], cards: [], notes: [], tutorial: false, back: "plain", scarf: false, profile: null, time: null, paid: null, gone: [] });

let memory = empty();

// It is read again every time, so that two open tabs do not overwrite each other.
export function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved) memory = { ...empty(), ...saved };
  } catch {
    // Storage is blocked or damaged: what is in memory lasts until the page is closed.
  }
  return memory;
}

let onChange = () => {};
export const whenChanged = (listener) => (onChange = listener);

// Returns false when the browser could not save it.
export function update(change) {
  const state = read();
  change(state);
  if (state.sync) state.sync.dirty = true;
  const saved = replace(state);
  onChange();
  return saved;
}

export function replace(state) {
  memory = state;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

// With an account, `sync` says whose progress this is, which version of it we have, and whether something is not saved yet.
export const member = () => Boolean(read().sync);
export const clear = () => {
  forgetGame();
  return replace({ ...empty(), tutorial: true });
};

// The game in progress, to go on after a reload. It is not part of the progress: the server forgets it in an hour.
const GAME_KEY = "trialquest-game";
const GAME_MS = 55 * 60 * 1000;
export function saveGame(game) {
  try {
    localStorage.setItem(GAME_KEY, JSON.stringify(game));
  } catch {
    // Without storage, a reload starts over.
  }
}
export function savedGame(now = Date.now()) {
  try {
    const game = JSON.parse(localStorage.getItem(GAME_KEY));
    return game && now - game.at < GAME_MS ? game : null;
  } catch {
    return null;
  }
}
export function forgetGame() {
  try {
    localStorage.removeItem(GAME_KEY);
  } catch {
    // Nothing to forget.
  }
}
export const forAccount = ({ sync, ...state }) => state;

const union = (first, second, same) => [...first, ...second.filter((item) => !first.some((other) => same(item, other)))];

// What this browser should have once it sees `row`, the progress saved in the account (null in a new one).
export function rebase(local, row, user) {
  const saved = { ...empty(), ...row?.data };
  const sync = { user, version: row?.version ?? 0, dirty: false, points: saved.points, mistakes: saved.mistakes };
  if (local.sync && local.sync.user !== user) local = empty(); // never mix the progress of two people
  if (local.sync && row && !local.sync.dirty) return { ...saved, sync };
  if (local.sync && local.sync.version === sync.version) return local;

  // Both sides have something new. Counters add up only what is new here since the last time they matched.
  const gone = [...new Set([...saved.gone, ...local.gone])].slice(-200); // the notes deleted in either of them
  const alive = ({ id, topicKey = id }) => !gone.includes(topicKey);
  const base = (row && local.sync) ?? { points: 0, mistakes: {} };
  const mistakes = structuredClone(saved.mistakes);
  for (const [type, { seen, missed }] of Object.entries(local.mistakes)) {
    const now = (mistakes[type] ??= { seen: 0, missed: 0 });
    now.seen += Math.max(0, seen - (base.mistakes[type]?.seen ?? 0));
    now.missed += Math.max(0, missed - (base.mistakes[type]?.missed ?? 0));
  }
  const topics = { ...saved.topics };
  for (const [id, topic] of Object.entries(local.topics)) if (!(topics[id]?.when > topic.when)) topics[id] = topic;
  for (const id of gone) delete topics[id];
  return {
    points: saved.points + Math.max(0, local.points - base.points) + (row ? 0 : WELCOME_POINTS),
    days: [...new Set([...saved.days, ...local.days])].sort((a, b) => a - b).slice(-400),
    topics,
    mistakes,
    misses: union(saved.misses, local.misses, sameQuestion).filter(alive).slice(-MAX_MISSES),
    cards: union(saved.cards, local.cards, sameQuestion).filter(alive).slice(-MAX_CARDS),
    notes: union(local.notes, saved.notes, (a, b) => a.id === b.id).filter(alive),
    gone,
    tutorial: saved.tutorial || local.tutorial,
    back: local.sync || !row ? local.back : saved.back,
    scarf: local.sync || !row ? local.scarf : saved.scarf,
    profile: local.sync ? local.profile : (saved.profile ?? local.profile),
    time: (local.time?.day ?? 0) >= (saved.time?.day ?? 0) ? local.time : saved.time,
    paid: local.paid ?? saved.paid,
    sync: { ...sync, dirty: true },
  };
}

export const reset = () => update((state) => Object.assign(state, empty(), { notes: state.notes, gone: state.gone, tutorial: true }));

// Days are whole numbers in the student's own time zone.
export const today = (now = new Date()) => Math.floor((now.getTime() - now.getTimezoneOffset() * 60000) / 86400000);

// Days played in a row. Today does not count against you until it is over, and one missed day a week is forgiven.
export function streak(days, now = today()) {
  const played = new Set(days);
  let count = played.has(now) ? 1 : 0;
  let forgiven = Infinity;
  for (let day = now - 1; ; day -= 1) {
    if (played.has(day)) count += 1;
    else if (forgiven - day >= 7) forgiven = day;
    else return count;
  }
}

const sameQuestion = (a, b) =>
  a.topicKey === b.topicKey && a.prompt === b.prompt && [...a.options].sort().join() === [...b.options].sort().join();

// Both right is worth 3. Only the answer, or only the reason, 1. Neither, nothing. "partly" is not right yet.
export const BOTH_POINTS = 3;
export function grade(right, why) {
  const hits = Number(right) + Number(why === "got");
  return { tier: ["missed", "half", "got"][hits], points: [0, 1, BOTH_POINTS][hits] };
}

// What to study after a game: the kind of mistake made most often, and the sentences behind it. One miss is not a habit.
export function weakSpot(log) {
  const failed = (entry) => entry.error_type && grade(entry.right, entry.why).tier !== "got";
  const misses = new Map();
  for (const entry of log.filter(failed)) misses.set(entry.error_type, [...(misses.get(entry.error_type) ?? []), entry]);
  const [type, worst] = [...misses].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (!type || worst.length < 2) return null;
  const seen = log.filter((entry) => entry.error_type === type).length;
  return { type, missed: worst.length, seen, quotes: worst.slice(0, 3).map((entry) => entry.quote) };
}

// Seconds spent answering today. A question left open for long counts as two minutes at most.
export const playedToday = (now = today()) => (read().time?.day === now ? read().time.seconds : 0);
export const addTime = (seconds) =>
  update((state) => (state.time = { day: today(), seconds: playedToday() + Math.min(120, Math.max(0, seconds)) }));

// What to do today, from the exam date and the minutes the student wants to play. A question takes about a minute.
// `decks` are {id, share}: the share of reasons known in the last questions, or null if never played.
export function studyPlan({ daily, examIn, seconds, misses, decks }) {
  const left = Math.max(0, daily - Math.floor(seconds / 60));
  const near = examIn !== null && examIn <= 7;
  const questions = Math.min(20, Math.max(3, left));
  if (misses > 0 && (near || misses >= 3)) return { left, pick: "review", count: Math.min(misses, questions) };
  // With the exam far away, something new first. Close to it, what you know worst of what you have studied.
  const unplayed = decks.find((deck) => deck.share === null);
  const weakest = decks.filter((deck) => deck.share !== null).sort((a, b) => a.share - b.share)[0];
  const deck = (near ? (weakest ?? unplayed) : (unplayed ?? weakest)) ?? null;
  return { left, pick: deck && "deck", id: deck?.id, count: questions };
}

// A shared deck comes from somebody else: only plain text in the right places is kept, and the rest is dropped.
const LANGUAGES = ["en", "es", "fr", "it", "pt", "de"];
const KINDS = ["TRUE_FALSE", "BEST_ANSWER", "FIND_FALSE", "FIND_MISTAKE", "WHAT_IF"];
const words = (value, max) => (typeof value === "string" ? value.slice(0, max) : "");
const list = (value, max) => (Array.isArray(value) ? value.slice(0, 6).map((item) => words(item, max)) : []);
export function cleanQuestion(raw, errorTypes = []) {
  if (!raw || typeof raw !== "object" || !KINDS.includes(raw.kind)) return null;
  const options = list(raw.options, 240);
  const reasons = list(raw.reasons, 240);
  const question = { kind: raw.kind, prompt: words(raw.prompt, 400), options, answer: words(raw.answer, 240), reasons, reason: words(raw.reason, 240), quote: words(raw.quote, 500), before: words(raw.before, 500), after: words(raw.after, 500), error_type: errorTypes.includes(raw.error_type) ? raw.error_type : null, language: LANGUAGES.includes(raw.language) ? raw.language : "en" };
  const valid = options.length >= 2 && options.every(Boolean) && options.includes(question.answer) && reasons.length === 3 && reasons.every(Boolean) && reasons.includes(question.reason) && question.quote;
  return valid ? question : null;
}

// The cards of a ready-made topic already played: the ones to repeat first are the misses, and then the oldest.
export const toRepeat = (topicKey) => [...(read().topics[topicKey]?.seen ?? [])].sort(([, a], [, b]) => a - b).map(([number]) => number);

export function missedFirst(questions, topicKey) {
  const { misses } = read();
  const missed = (question) => misses.some((miss) => sameQuestion(miss, { ...question, topicKey }));
  return [...questions].sort((a, b) => missed(b) - missed(a));
}

// A card gives its points once a day: playing it again only adds what is over its best result of today.
function pay(state, question, points) {
  if (state.paid?.day !== today()) state.paid = { day: today(), best: {} };
  const { best } = state.paid;
  const key = [question.topicKey, question.prompt, question.answer].join("|");
  const earned = Math.max(0, points - (best[key] ?? 0));
  if (earned) best[key] = points;
  state.points += earned;
  return earned;
}

// One solved question. `why` is "got", "partly" or "missed". Returns the points that count for the total.
export function record(question, { right, why, points }) {
  let earned = 0;
  update((state) => {
    earned = pay(state, question, points);
    markToday(state); // the streak counts from the first answer, not only from a finished game
    const before = state.topics[question.topicKey];
    const recent = [...(before?.recent ?? []), why === "got" ? 1 : 0].slice(-RECENT);
    const others = (before?.seen ?? []).filter(([number]) => number !== question.number);
    const seen = question.number == null ? before?.seen : [...others, [question.number, why === "got" ? 1 : 0]];
    state.topics[question.topicKey] = { title: question.topic, recent, when: Date.now(), ...(seen && { seen }) };
    if (question.error_type) {
      const type = (state.mistakes[question.error_type] ??= { seen: 0, missed: 0 });
      type.seen += 1;
      type.missed += right && why === "got" ? 0 : 1;
    }
    const same = (other) => sameQuestion(other, question);
    // The questions of your own notes are kept with them, to play them again without the AI.
    const note = state.notes.find(({ id }) => id === question.topicKey);
    if (note) note.questions = [...(note.questions ?? []).filter((other) => !same(other)), question].slice(-MAX_SAVED);
    state.misses = state.misses.filter((miss) => !same(miss));
    if (why !== "got") state.misses = [...state.misses, question].slice(-MAX_MISSES);
    else if (!state.cards.some(same)) {
      // You keep the card of a question whose reason you know.
      const { topicKey, prompt, options, answer, reason } = question;
      state.cards = [...state.cards, { topicKey, prompt, options, answer, reason }].slice(-MAX_CARDS);
    }
  });
  return earned;
}

const markToday = (state) => {
  if (!state.days.includes(today())) state.days = [...state.days, today()].slice(-400);
};
export const finishGame = () => update(markToday);

export const saveNote = (note) =>
  update((state) => {
    const before = state.notes.find(({ id }) => id === note.id);
    // Changed notes make the saved questions stale.
    const questions = before?.text === note.text ? before.questions : undefined;
    state.notes = [questions ? { ...note, questions } : note, ...state.notes.filter(({ id }) => id !== note.id)];
    state.gone = state.gone.filter((id) => id !== note.id);
  });

export const deleteNote = (id) =>
  update((state) => {
    if (savedGame()?.topicKey === id) forgetGame();
    state.notes = state.notes.filter((note) => note.id !== id);
    state.gone = [...state.gone, id].slice(-200);
    state.misses = state.misses.filter(({ topicKey }) => topicKey !== id);
    state.cards = state.cards.filter(({ topicKey }) => topicKey !== id);
    delete state.topics[id];
  });
