// Points, streak, misses and notes. They stay in this browser and are never sent anywhere.

const KEY = "trialquest-progress";
const MAX_MISSES = 60;
const RECENT = 10; // how many questions decide how well you know a topic
const empty = () => ({ points: 0, days: [], topics: {}, mistakes: {}, misses: [], notes: [], tutorial: false });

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

// Returns false when the browser could not save it.
export function update(change) {
  const state = read();
  change(state);
  memory = state;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export const reset = () => update((state) => Object.assign(state, empty(), { notes: state.notes, tutorial: true }));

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

// One solved question. `why` is "got", "partly" or "missed".
export function record(question, { right, why, points }) {
  update((state) => {
    state.points += points;
    const before = state.topics[question.topicKey];
    const recent = [...(before?.recent ?? []), why === "got" ? 1 : 0].slice(-RECENT);
    state.topics[question.topicKey] = { title: question.topic, recent, when: Date.now() };
    if (question.error_type) {
      const type = (state.mistakes[question.error_type] ??= { seen: 0, missed: 0 });
      type.seen += 1;
      type.missed += right && why === "got" ? 0 : 1;
    }
    const same = ({ topicKey, prompt, options }) =>
      topicKey === question.topicKey && prompt === question.prompt && [...options].sort().join() === [...question.options].sort().join();
    state.misses = state.misses.filter((miss) => !same(miss));
    if (why !== "got") state.misses = [...state.misses, question].slice(-MAX_MISSES);
  });
}

export const finishGame = () =>
  update((state) => {
    if (!state.days.includes(today())) state.days = [...state.days, today()].slice(-400);
  });

export const saveNote = (note) => update((state) => (state.notes = [note, ...state.notes.filter(({ id }) => id !== note.id)]));

export const deleteNote = (id) =>
  update((state) => {
    state.notes = state.notes.filter((note) => note.id !== id);
    state.misses = state.misses.filter(({ topicKey }) => topicKey !== id);
    delete state.topics[id];
  });
