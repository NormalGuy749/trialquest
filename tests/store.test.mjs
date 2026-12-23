// Run with: node --test tests/store.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { isSimple } from "../src/static/account.js";
import { WELCOME_POINTS, isLiked, setLiked, cleanQuestion, clear, deleteNote, studyPlan, due, forgetGame, saveGame, savedGames, draftOf, dropDraft, keepDraft, finishGame, deleteEverything, exportData, importData, forAccount, reset, grade, read, rebase, record, missedFirst, saveNote, streak, toRepeat, today, weakSpot } from "../src/static/store.js";

test("the streak forgives one day a week, and today is never late", () => {
  assert.equal(streak([], 100), 0);
  assert.equal(streak([100], 100), 1);
  assert.equal(streak([99], 100), 1);
  assert.equal(streak([98, 99], 100), 2);
  assert.equal(streak([97, 98, 100], 100), 3); // day 99 is forgiven
  assert.equal(streak([98], 100), 1);
  assert.equal(streak([97], 100), 0); // two missed days
  assert.equal(streak([95, 97, 98, 100], 100), 3); // day 96 is too close to day 99
  assert.equal(streak([90, 91, 93, 94, 95, 96, 97, 98, 100], 100), 9); // days 92 and 99 are a week apart
  assert.equal(streak([91, 93, 94, 95, 96, 97, 98, 99, 100], 100), 9);
});

test("the day changes at the student's midnight", () => {
  const before = new Date(2026, 11, 20, 23, 59);
  const after = new Date(2026, 11, 21, 0, 1);
  assert.equal(today(after) - today(before), 1);
});

test("a miss waits in the review until its reason is right on two days", () => {
  const question = { topicKey: "n1", topic: "Rome", prompt: "Who?", options: ["A", "B"], error_type: "WRONG_FACT" };
  record(question, { right: true, why: "missed", points: 1 });
  record({ ...question, options: ["B", "A"] }, { right: true, why: "partly", points: 2 });
  assert.equal(read().misses.length, 1);
  record(question, { right: true, why: "got", points: 3 });
  record({ ...question, options: ["B", "A"] }, { right: true, why: "got", points: 0 });
  assert.deepEqual([read().misses.length, due().length], [1, 0]); // right today: it rests until tomorrow
  read().misses[0].won -= 1;
  assert.equal(due().length, 1);
  record(question, { right: true, why: "got", points: 0 });
  assert.equal(read().misses.length, 0);
  assert.equal(read().cards.length, 1); // the same question gives only one card
  assert.equal(read().points, 3); // the best result of the day, and not the sum
  assert.deepEqual(read().topics.n1.recent, [0, 0, 1, 1, 1]);
  assert.deepEqual(read().mistakes.WRONG_FACT, { seen: 5, missed: 2 });
});

test("a card gives its points once a day", () => {
  clear();
  const question = { topicKey: "t", topic: "T", prompt: "Q?", options: ["A", "B"], answer: "A" };
  const play = (points, other = {}) => record({ ...question, ...other }, { right: true, why: points === 3 ? "got" : "missed", points });
  assert.deepEqual([play(1), play(1), play(3), play(3), play(0)], [1, 0, 2, 0, 0]);
  assert.equal(play(3, { prompt: "Another?" }), 3);
  assert.equal(read().points, 6);
  read().paid.day -= 1;
  assert.equal(play(3), 3); // tomorrow it counts again
});

test("a topic repeats first what was missed, and then what was played longest ago", () => {
  clear();
  const play = (number, why) => record({ topicKey: "dns", topic: "DNS", prompt: `Q${number}`, options: ["A"], number }, { right: true, why, points: 0 });
  for (const [number, why] of [[4, "got"], [7, "missed"], [2, "got"], [9, "partly"]]) play(number, why);
  assert.deepEqual(toRepeat("dns"), [7, 9, 4, 2]);
  play(7, "got");
  record({ topicKey: "dns", topic: "DNS", prompt: "from a review", options: ["A"] }, { right: true, why: "got", points: 0 });
  assert.deepEqual(toRepeat("dns"), [9, 4, 2, 7]);
  assert.deepEqual(toRepeat("never played"), []);
  const saved = [2, 9, 4].map((number) => ({ prompt: `Q${number}`, options: ["A"] }));
  assert.deepEqual(missedFirst(saved, "dns").map(({ prompt }) => prompt), ["Q9", "Q2", "Q4"]);
});

test("a question is saved once, survives a reset and goes with its deck", () => {
  clear();
  const question = { topicKey: "n1", topic: "Rome", prompt: "Who?", options: ["A", "B"] };
  setLiked(question, true);
  setLiked({ ...question, options: ["B", "A"] }, true);
  assert.deepEqual([read().liked.length, isLiked(question)], [1, true]);
  reset();
  assert.equal(read().liked.length, 1);
  setLiked(question, false);
  assert.equal(isLiked(question), false);
  setLiked(question, true);
  deleteNote("n1");
  assert.equal(read().liked.length, 0);
});

test("a note deleted on one device does not come back from the other", () => {
  clear();
  saveNote({ id: "n5", title: "Old", text: "x" });
  record({ topicKey: "n5", topic: "Old", prompt: "?", options: ["A"] }, { right: true, why: "missed", points: 0 });
  const there = { version: 4, data: forAccount(structuredClone(read())) };
  deleteNote("n5");
  const here = { ...read(), sync: { user: "ana", version: 3, dirty: true, points: 0, mistakes: {} } };
  const state = rebase(here, there, "ana");
  assert.deepEqual([state.notes, state.misses, state.topics.n5, state.gone], [[], [], undefined, ["n5"]]);
});

test("a deleted note takes its progress with it", () => {
  saveNote({ id: "n2", title: "Old", text: "x" });
  saveNote({ id: "n2", title: "New", text: "y" });
  record({ topicKey: "n2", topic: "New", prompt: "?", options: ["A"] }, { right: false, why: "missed", points: 0 });
  assert.deepEqual(read().notes.map(({ title }) => title), ["New"]);
  record({ topicKey: "n2", topic: "New", prompt: "??", options: ["A"] }, { right: true, why: "got", points: 3 });
  deleteNote("n2");
  assert.equal(read().notes.length + read().misses.length, 0);
  assert.equal(read().cards.filter(({ topicKey }) => topicKey === "n2").length, 0);
  assert.equal(read().topics.n2, undefined);
});

test("two games in one day count once", () => {
  finishGame();
  finishGame();
  assert.deepEqual(read().days, [today()]);
});

// What two devices and one account do with the same progress.
const card = (prompt, topicKey = "n1") => ({ topicKey, prompt, options: ["A", "B"], answer: "A", reason: "Because" });
const guest = (changes = {}) => (clear(), { ...read(), ...changes });

test("a new account keeps what the guest had, and gives the welcome points", () => {
  const state = rebase(guest({ points: 7, days: [5], cards: [card("a")], notes: [{ id: "n1" }] }), null, "ana");
  assert.equal(state.points, 7 + WELCOME_POINTS);
  assert.deepEqual([state.days, state.cards.length, state.notes.length], [[5], 1, 1]);
  assert.deepEqual([state.sync.user, state.sync.version, state.sync.dirty], ["ana", 0, true]);
  assert.equal("sync" in forAccount(state), false);
});

test("what you told the tutorial goes into the new account, and the account keeps its own", () => {
  const mine = { studies: "Biology", exam: "2027-01-20", daily: 10, reading: "large" };
  assert.deepEqual(rebase(guest({ profile: mine }), null, "ana").profile, mine);
  const row = { version: 2, data: forAccount(guest({ profile: { ...mine, studies: "History" } })) };
  assert.equal(rebase(guest({ profile: mine }), row, "ana").profile.studies, "History");
});

test("signing in on another device adds what was played there as a guest", () => {
  const mistakes = { WRONG_FACT: { seen: 4, missed: 1 } };
  const row = { version: 3, data: forAccount(guest({ points: 50, days: [1, 2], cards: [card("a")], mistakes, back: "stripes" })) };
  const state = rebase(guest({ points: 6, days: [2, 3], cards: [card("a"), card("b")], mistakes: { WRONG_FACT: { seen: 1, missed: 1 } } }), row, "ana");
  assert.equal(state.points, 56);
  assert.deepEqual(state.days, [1, 2, 3]);
  assert.equal(state.cards.length, 2);
  assert.deepEqual(state.mistakes, { WRONG_FACT: { seen: 5, missed: 2 } });
  assert.deepEqual(mistakes, { WRONG_FACT: { seen: 4, missed: 1 } });
  assert.equal(state.back, "stripes");
});

test("two devices that played at the same time do not lose or repeat points", () => {
  const sync = { user: "ana", version: 3, dirty: true, points: 50, mistakes: {} };
  const here = { ...guest({ points: 53, cards: [card("a")] }), sync };
  const state = rebase(here, { version: 4, data: forAccount(guest({ points: 60, cards: [card("b")] })) }, "ana");
  assert.equal(state.points, 63);
  assert.equal(state.cards.length, 2);
  assert.equal(state.sync.version, 4);
  // Nobody else wrote: what is here is the last word, deletions included.
  assert.equal(rebase(here, { version: 3, data: { points: 50 } }, "ana"), here);
});

test("without changes here, the account has the last word", () => {
  const here = { ...guest({ points: 50, notes: [{ id: "n1" }] }), sync: { user: "ana", version: 3, dirty: false, points: 50, mistakes: {} } };
  const state = rebase(here, { version: 4, data: { points: 60, notes: [] } }, "ana");
  assert.deepEqual([state.points, state.notes, state.sync.dirty], [60, [], false]);
});

test("the progress of one person never goes into the account of another", () => {
  const hers = { ...guest({ points: 500, notes: [{ id: "secret" }], cards: [card("a")] }), sync: { user: "ana", version: 3, dirty: true, points: 1, mistakes: {} } };
  const his = rebase(hers, { version: 1, data: { points: 4 } }, "bob");
  assert.deepEqual([his.points, his.notes, his.cards, his.sync.user], [4, [], [], "bob"]);
  assert.equal(rebase(hers, null, "bob").points, WELCOME_POINTS);
});

test("points: both right 3, only one of them 1, neither 0", () => {
  assert.deepEqual(grade(true, "got"), { tier: "got", points: 3 });
  for (const one of [grade(true, "missed"), grade(false, "got")]) assert.deepEqual(one, { tier: "half", points: 1 });
  assert.deepEqual(grade(true, "partly"), { tier: "half", points: 2 });
  for (const none of [grade(false, "missed"), grade(false, "partly")]) assert.deepEqual(none, { tier: "missed", points: 0 });
});

test("the weak spot is the kind of mistake missed most, with its sentences", () => {
  const entry = (error_type, right, why, quote) => ({ error_type, right, why, quote });
  const log = [entry("A", false, "missed", "a1"), entry("B", true, "missed", "b1"), entry("B", false, "got", "b2"), entry("B", true, "got", "b3"), entry(null, false, "missed", "n")];
  assert.deepEqual(weakSpot(log), { type: "B", missed: 2, seen: 3, quotes: ["b1", "b2"] });
  assert.equal(weakSpot([entry("A", true, "got", "a"), entry(null, false, "missed", "n")]), null);
  assert.equal(weakSpot([entry("A", false, "missed", "a"), entry("B", false, "missed", "b")]), null); // one of each is no habit
});

test("the questions of your notes are kept, until the notes change", () => {
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  saveNote({ id: "n9", title: "Rome", text: "one" });
  const question = { topicKey: "n9", topic: "Rome", prompt: "Who?", options: ["A", "B"] };
  record(question, { right: true, why: "got", points: 3 });
  record(question, { right: true, why: "got", points: 3 });
  saveNote({ id: "n9", title: "Rome again", text: "one" });
  assert.equal(read().notes.find(({ id }) => id === "n9").questions.length, 1);
  saveNote({ id: "n9", title: "Rome", text: "two" });
  assert.equal(read().notes.find(({ id }) => id === "n9").questions, undefined);
  delete globalThis.localStorage;
});

test("a ready-made game does not delete the half-played one of your notes", () => {
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  const names = (now = 3000) => savedGames(now).map(({ topicKey }) => topicKey);
  storage.set("trialquest-game", JSON.stringify({ at: 1000, topicKey: "n9", isSample: false })); // as it was saved before
  assert.deepEqual(names(), ["n9"]);
  const sample = { at: 2000, topicKey: "dns", isSample: true };
  saveGame(sample);
  assert.deepEqual(names(), ["dns", "n9"]);
  assert.deepEqual(names(1000 + 60 * 60 * 1000), []);
  forgetGame(sample);
  assert.deepEqual(names(), ["n9"]);
  saveGame({ at: 2000, local: true, quest: { questions: [{ topicKey: "n9" }] } }); // a review with a question of those notes
  deleteNote("n9");
  assert.deepEqual(names(), []);
  saveGame(sample);
  forgetGame();
  assert.deepEqual(names(), []);
  delete globalThis.localStorage;
});

test("adding to the notes keeps their questions, and a draft lasts until it is saved", () => {
  const storage = new Map();
  const fake = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  globalThis.localStorage = globalThis.sessionStorage = fake;
  const note = (text) => saveNote({ id: "n7", title: "Sea", text });
  const saved = () => read().notes.find(({ id }) => id === "n7").questions?.map(({ prompt }) => prompt);
  note("Salt water is dense. Ice floats.");
  for (const [prompt, quote] of [["salt", "Salt water is dense."], ["ice", "Ice floats."]]) record({ topicKey: "n7", topic: "Sea", prompt, quote, options: ["A", "B"] }, { right: true, why: "got", points: 3 });
  note("Salt water is dense. Ice floats. Tides follow the Moon.");
  assert.deepEqual(saved(), ["salt", "ice"]);
  note("Ice floats.");
  assert.deepEqual(saved(), ["ice"]);
  keepDraft(null, { title: "", text: "half" });
  dropDraft(null, "other");
  assert.equal(draftOf().text, "half");
  dropDraft(null, "half");
  assert.equal(draftOf(), undefined);
  saveGame({ at: 1000, topicKey: "dns", isSample: true });
  reset();
  assert.deepEqual(savedGames(2000), []);
  delete globalThis.localStorage;
  delete globalThis.sessionStorage;
});

test("a downloaded copy adds to what is there, and anything else is turned down", () => {
  const storage = new Map();
  const fake = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  globalThis.localStorage = globalThis.sessionStorage = fake;
  deleteEverything();
  saveNote({ id: "n1", title: "Here", text: "a" });
  const copy = JSON.parse(exportData({ lang: "es" }));
  deleteEverything();
  assert.equal(storage.size, 0);
  saveNote({ id: "n2", title: "New", text: "b" });
  assert.deepEqual(importData(JSON.stringify(copy)), { lang: "es" });
  assert.deepEqual(read().notes.map(({ id }) => id), ["n2", "n1"]);
  assert.equal(importData("not json"), null);
  assert.equal(importData(JSON.stringify({ progress: copy.progress })), null);
  importData(JSON.stringify({ app: "trialquest", progress: { points: "9", misses: [{ prompt: 1 }], notes: [{ id: 3 }], topics: { x: null }, days: "no" } }));
  assert.deepEqual([read().points, read().misses, read().notes.length, read().topics], [0, [], 2, {}]);
  delete globalThis.localStorage;
  delete globalThis.sessionStorage;
});

test("the plan for today follows the exam date and the minutes left", () => {
  const decks = [{ id: "known", share: 0.9, own: true }, { id: "weak", share: 0.2, own: true }, { id: "new", share: null, own: true }];
  const ready = { id: "dns", share: null };
  const base = { daily: 10, examIn: null, seconds: 0, misses: 0, decks };
  assert.deepEqual(studyPlan(base), { left: 10, pick: "deck", id: "new", count: 10 });
  assert.equal(studyPlan({ ...base, examIn: 3 }).id, "weak");
  assert.deepEqual(studyPlan({ ...base, examIn: 3, misses: 2 }), { left: 10, pick: "review", count: 2 });
  assert.equal(studyPlan({ ...base, misses: 2 }).pick, "deck"); // two misses can wait when the exam is far
  assert.deepEqual(studyPlan({ ...base, seconds: 9 * 60 + 30, misses: 8 }), { left: 1, pick: "review", count: 3 });
  assert.equal(studyPlan({ ...base, seconds: 700 }).left, 0);
  assert.equal(studyPlan({ ...base, decks: [ready, ...decks] }).id, "new"); // their own notes come first
  assert.equal(studyPlan({ ...base, decks: [ready] }).id, "dns");
  assert.equal(studyPlan({ ...base, examIn: 3, decks: [ready] }).pick, "notes"); // nothing ready-made is about their exam
});

test("a password of one repeated character is simple, three words are not", () => {
  assert.equal(isSimple("aaaaaaaaaa"), true);
  assert.equal(isSimple("abababababab"), true);
  assert.equal(isSimple("blue horse river"), false);
});

const SHARED = { kind: "BEST_ANSWER", prompt: "Which one?", options: ["a", "b", "c"], answer: "b", reasons: ["x", "y", "z"], reason: "y", quote: "A sentence.", before: "", after: "Next.", error_type: "WRONG_FACT", language: "es" };

test("a shared question keeps only what it needs", () => {
  const clean = cleanQuestion({ ...SHARED, extra: "<img src=x onerror=alert(1)>", topicKey: "note-1" }, ["WRONG_FACT"]);
  assert.deepEqual(clean, SHARED);
  assert.equal(cleanQuestion({ ...SHARED, error_type: "MADE_UP" }, ["WRONG_FACT"]).error_type, null);
  assert.equal(cleanQuestion({ ...SHARED, prompt: "x".repeat(900) }).prompt.length, 400);
});

test("a shared question that cannot be played is dropped", () => {
  for (const broken of [null, "text", [], { ...SHARED, kind: "OTHER" }, { ...SHARED, answer: "zzz" }, { ...SHARED, reasons: ["x", "y"] }, { ...SHARED, reason: "zzz" }, { ...SHARED, quote: "" }, { ...SHARED, options: ["a", 7, "b"] }, { ...SHARED, options: "abc" }]) {
    assert.equal(cleanQuestion(broken), null, JSON.stringify(broken));
  }
});
