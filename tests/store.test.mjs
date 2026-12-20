// Run with: node --test tests/store.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { deleteNote, finishGame, read, record, saveNote, streak, today } from "../src/static/store.js";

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

test("a miss waits in the review until its reason is right", () => {
  const question = { topicKey: "n1", topic: "Rome", prompt: "Who?", options: ["A", "B"], error_type: "WRONG_FACT" };
  record(question, { right: true, why: "missed", points: 1 });
  record({ ...question, options: ["B", "A"] }, { right: true, why: "partly", points: 2 });
  assert.equal(read().misses.length, 1);
  record(question, { right: true, why: "got", points: 3 });
  assert.equal(read().misses.length, 0);
  assert.equal(read().points, 6);
  assert.deepEqual(read().topics.n1.recent, [0, 0, 1]);
  assert.deepEqual(read().mistakes.WRONG_FACT, { seen: 3, missed: 2 });
});

test("a deleted note takes its progress with it", () => {
  saveNote({ id: "n2", title: "Old", text: "x" });
  saveNote({ id: "n2", title: "New", text: "y" });
  record({ topicKey: "n2", topic: "New", prompt: "?", options: ["A"] }, { right: false, why: "missed", points: 0 });
  assert.deepEqual(read().notes.map(({ title }) => title), ["New"]);
  deleteNote("n2");
  assert.equal(read().notes.length + read().misses.length, 0);
  assert.equal(read().topics.n2, undefined);
});

test("two games in one day count once", () => {
  finishGame();
  finishGame();
  assert.deepEqual(read().days, [today()]);
});
