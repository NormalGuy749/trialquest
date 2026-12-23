// Points, streak, misses and notes. They stay in this browser, and account.js also saves them when there is an account.

const KEY = "trialquest-progress";
const MAX_MISSES = 60;
const MAX_CARDS = 300;
const MAX_SAVED = 40; // questions kept with each of your notes: a new game avoids them
const MAX_LIKED = 60;
export const WELCOME_POINTS = 20;
const RECENT = 10; // how many questions decide how well you know a topic
const empty = () => ({ points: 0, days: [], topics: {}, mistakes: {}, misses: [], liked: [], cards: [], notes: [], tutorial: false, back: "plain", scarf: false, profile: null, time: null, paid: null, gone: [] });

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
  try {
    sessionStorage.removeItem(DRAFT_KEY); // nothing half written stays after signing out
  } catch {
    // Without storage there is no draft.
  }
  return replace({ ...empty(), tutorial: true });
};

// The games in progress, to go on after a reload. They are not part of the progress: the server forgets a game one hour after its last move.
// There is one of each kind, so that opening a ready-made deck does not delete the half-played game of your notes.
const GAME_KEY = "trialquest-game";
const GAME_MS = 55 * 60 * 1000;
const kindOf = ({ tutorial, local, topicKey, isSample }) => (tutorial ? "tutorial" : local && !topicKey ? "review" : isSample ? "sample" : "own");
function games() {
  try {
    const saved = JSON.parse(localStorage.getItem(GAME_KEY)) ?? {};
    return saved.at ? { [kindOf(saved)]: saved } : saved; // it used to be a single game
  } catch {
    return {};
  }
}
function keepGames(all) {
  try {
    if (Object.keys(all).length > 0) localStorage.setItem(GAME_KEY, JSON.stringify(all));
    else localStorage.removeItem(GAME_KEY);
  } catch {
    // Without storage, a reload starts over.
  }
}
export const saveGame = (game) => keepGames({ ...games(), [kindOf(game)]: game });
export const savedGames = (now = Date.now()) => Object.values(games()).filter(({ at }) => now - at < GAME_MS).sort((a, b) => b.at - a.at);
// Without a game, it forgets all of them.
export function forgetGame(game) {
  const { [game && kindOf(game)]: gone, ...others } = games();
  keepGames(game ? others : {});
}
export const forAccount = ({ sync, ...state }) => state;

// A copy of what this browser keeps, to take it to another device.
export const exportData = (settings) => JSON.stringify({ app: "trialquest", progress: forAccount(read()), settings });

// A file can hold anything: only what has the right shape comes in.
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string";
const listOf = (value, clean) => (Array.isArray(value) ? value.map(clean).filter(Boolean) : []);
const objectsOf = (value, ok) => Object.fromEntries(Object.entries(isObject(value) ? value : {}).filter(([, item]) => isObject(item) && ok(item)));
function savedQuestion(raw) {
  const clean = cleanQuestion(raw, [raw?.error_type]);
  return clean && isText(raw.topicKey) && { ...clean, topicKey: raw.topicKey, topic: String(raw.topic ?? ""), ...(Number.isFinite(raw.number) && { number: raw.number }) };
}
function fromFile(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  if (file?.app !== "trialquest" || !isObject(file.progress)) return null;
  const { points, days, topics, mistakes, misses, liked, cards, notes, profile } = file.progress;
  return {
    settings: isObject(file.settings) ? file.settings : {},
    points: Number.isFinite(points) && points > 0 ? points : 0,
    days: listOf(days, (day) => Number.isInteger(day) && day),
    topics: objectsOf(topics, ({ title, recent, when, seen }) => isText(title) && Array.isArray(recent) && recent.length > 0 && Number.isFinite(when) && (seen === undefined || (Array.isArray(seen) && seen.every(Array.isArray)))),
    mistakes: objectsOf(mistakes, ({ seen, missed }) => Number.isFinite(seen) && Number.isFinite(missed)),
    misses: listOf(misses, savedQuestion),
    liked: listOf(liked, savedQuestion),
    cards: listOf(cards, (card) => isObject(card) && [card.topicKey, card.prompt, card.answer, card.reason].every(isText) && Array.isArray(card.options) && card.options.every(isText) && card),
    notes: listOf(notes, (note) => isObject(note) && [note.id, note.title, note.text].every(isText) && { id: note.id, title: note.title.slice(0, 60), text: note.text.slice(0, 50000), questions: listOf(note.questions, savedQuestion).slice(-MAX_SAVED) }),
    profile: isObject(profile) ? profile : null,
  };
}

// What comes in is added to what is here, never instead of it. Returns the settings of the file, or null if it could not.
export function importData(text) {
  const data = fromFile(text);
  if (!data) return null;
  const saved = update((state) => {
    const ids = new Set(data.notes.map(({ id }) => id));
    state.gone = state.gone.filter((id) => !ids.has(id));
    state.points = Math.max(state.points, data.points);
    state.days = [...new Set([...state.days, ...data.days])].sort((a, b) => a - b).slice(-400);
    for (const [id, topic] of Object.entries(data.topics)) if (!(state.topics[id]?.when >= topic.when)) state.topics[id] = topic;
    for (const [type, counts] of Object.entries(data.mistakes)) if (!(state.mistakes[type]?.seen >= counts.seen)) state.mistakes[type] = counts;
    state.misses = union(state.misses, data.misses, sameQuestion).slice(-MAX_MISSES);
    state.liked = union(state.liked, data.liked, sameQuestion).slice(-MAX_LIKED);
    state.cards = union(state.cards, data.cards, sameQuestion).slice(-MAX_CARDS);
    state.notes = union(state.notes, data.notes, (a, b) => a.id === b.id);
    state.profile ??= data.profile;
    state.tutorial = true;
  });
  return saved ? data.settings : null;
}

export function deleteEverything() {
  memory = empty();
  try {
    for (const key of [KEY, GAME_KEY, "trialquest"]) localStorage.removeItem(key); // the last one holds the settings
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Blocked storage keeps nothing.
  }
}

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
    liked: union(saved.liked, local.liked, sameQuestion).filter(alive).slice(-MAX_LIKED),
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

export const reset = () => {
  forgetGame(); // the half-played games are progress too
  return update((state) => Object.assign(state, empty(), { notes: state.notes, liked: state.liked, gone: state.gone, tutorial: true }));
};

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

// Both right is worth 3. Only the answer, or only the reason, 1. Neither, nothing.
// The right answer with a reason that is "partly" right is worth 2, but the card stays to be reviewed.
export const BOTH_POINTS = 3;
export function grade(right, why) {
  const hits = Number(right) + Number(why === "got");
  return { tier: ["missed", "half", "got"][hits], points: right && why === "partly" ? 2 : [0, 1, BOTH_POINTS][hits] };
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
// `decks` are {id, share, own}: the share of reasons known in the last questions, or null if never played.
// `own` marks the decks made from the student's notes.
export function studyPlan({ daily, examIn, seconds, misses, decks }) {
  const left = Math.max(0, daily - Math.floor(seconds / 60));
  const near = examIn !== null && examIn <= 7;
  const questions = Math.min(20, Math.max(3, left));
  if (misses > 0 && (near || misses >= 3)) return { left, pick: "review", count: Math.min(misses, questions) };
  // Their own notes come first. With an exam and no notes, no ready-made deck can be about it: "notes" asks for them.
  const own = decks.filter((deck) => deck.own);
  if (own.length > 0) decks = own;
  else if (examIn !== null) return { left, pick: "notes", count: questions };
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

// A miss leaves the list when its reason is right on two different days. `won` is the first of them: until the next day it rests.
export const due = (now = today()) => read().misses.filter(({ won }) => won !== now);

export function missedFirst(questions, topicKey) {
  const misses = due();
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
    const miss = state.misses.find(same);
    if (why !== "got") state.misses = [...state.misses.filter((other) => !same(other)), question].slice(-MAX_MISSES);
    else if (miss && (miss.won ?? today()) === today()) miss.won = today();
    else state.misses = state.misses.filter((other) => !same(other));
    if (why === "got" && !state.cards.some(same)) {
      // You keep the card of a question whose reason you know.
      const { topicKey, prompt, options, answer, reason } = question;
      state.cards = [...state.cards, { topicKey, prompt, options, answer, reason }].slice(-MAX_CARDS);
    }
  });
  return earned;
}

// The questions the student wants to keep, from any deck.
export const isLiked = (question) => read().liked.some((other) => sameQuestion(other, question));
export const setLiked = (question, on) =>
  update((state) => (state.liked = [...state.liked.filter((other) => !sameQuestion(other, question)), ...(on ? [question] : [])].slice(-MAX_LIKED)));

const markToday = (state) => {
  if (!state.days.includes(today())) state.days = [...state.days, today()].slice(-400);
};
export const finishGame = () => update(markToday);

// Adding to the notes keeps the saved questions; after other changes, only those whose sentence is still there.
function stillTrue(before, text) {
  const flat = (words) => words.replace(/\s+/g, " ").trim();
  if (!before?.questions || flat(text).includes(flat(before.text))) return before?.questions;
  const kept = before.questions.filter(({ quote }) => quote && flat(text).includes(flat(quote)));
  return kept.length > 0 ? kept : undefined;
}

// Notes being written, until the tab is closed: a reload, a visit to another page or a slow game do not lose them.
// New notes have no id yet.
const DRAFT_KEY = "trialquest-draft";
function drafts() {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY)) ?? {};
  } catch {
    return {};
  }
}
export const draftOf = (id) => drafts()[id ?? "new"];
export function keepDraft(id, draft) {
  const { [id ?? "new"]: before, ...others } = drafts();
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft ? { ...others, [id ?? "new"]: draft } : others));
  } catch {
    // Without storage, the notes last until the page is closed.
  }
}
// Once they are saved, the draft is done with. A different one is left alone.
export const dropDraft = (id, text) => draftOf(id)?.text === text && keepDraft(id, null);

export const saveNote = (note) =>
  update((state) => {
    const before = state.notes.find(({ id }) => id === note.id);
    const questions = stillTrue(before, note.text);
    // A new name goes to Progress and Review too.
    if (before && before.title !== note.title) {
      if (state.topics[note.id]) state.topics[note.id].title = note.title;
      for (const miss of [...state.misses, ...state.liked]) if (miss.topicKey === note.id) miss.topic = note.title;
    }
    state.notes = [questions ? { ...note, questions } : note, ...state.notes.filter(({ id }) => id !== note.id)];
    state.gone = state.gone.filter((id) => id !== note.id);
  });

export const deleteNote = (id) =>
  update((state) => {
    for (const game of Object.values(games())) if ([game, ...game.quest?.questions ?? []].some(({ topicKey }) => topicKey === id)) forgetGame(game);
    state.notes = state.notes.filter((note) => note.id !== id);
    keepDraft(id, null);
    state.gone = [...state.gone, id].slice(-200);
    state.misses = state.misses.filter(({ topicKey }) => topicKey !== id);
    state.liked = state.liked.filter(({ topicKey }) => topicKey !== id);
    state.cards = state.cards.filter(({ topicKey }) => topicKey !== id);
    delete state.topics[id];
  });
