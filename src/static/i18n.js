// The page in six languages. The English text is the key, so a text without a translation is shown in English.
export const LANGUAGES = ["en", "es", "fr", "it", "pt", "de"];
let table = {}; // from each English text to the other five, in the order above
let now = "en";
export const language = () => now;

// "auto" is the language of the device.
export async function setLanguage(chosen) {
  const near = { ca: "es", gl: "es", eu: "es" }; // Catalan, Galician and Basque readers read Spanish
  const wanted = chosen === "auto" ? navigator.languages.map((name) => near[name.slice(0, 2)] ?? name.slice(0, 2)) : [chosen];
  now = wanted.find((name) => LANGUAGES.includes(name)) ?? "en";
  if (now !== "en" && Object.keys(table).length === 0) {
    table = await fetch("languages.json?v=10").then((response) => (response.ok ? response.json() : {})).catch(() => ({}));
    if (Object.keys(table).length === 0) now = "en"; // without the table the page is English, and says so
  }
  document.documentElement.lang = now;
}

// t("Play {name} again", { name }): what goes in the braces is never translated.
export function t(text, values = {}) {
  const key = text.trim();
  const found = now === "en" ? null : table[key]?.[LANGUAGES.indexOf(now) - 1];
  const said = found ? text.replace(key, () => found) : text;
  return said.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all);
}

export const count = (number, one, many = `${one}s`) => t(`{n} ${number === 1 ? one : many}`, { n: number });

// What the student or the AI wrote. A text node is added as it is, and never translated.
export const raw = (text) => document.createTextNode(text);

// The fixed texts of index.html. The English ones are kept, to change the language again.
const originals = new Map();
export function translatePage(...places) {
  for (const place of places) {
    const label = place.getAttribute("aria-label");
    if (label) {
      if (!originals.has(place)) originals.set(place, label);
      place.setAttribute("aria-label", t(originals.get(place)));
    }
    if (!place.matches("dialog:has(form)")) continue; // the others are drawn by app.js
    const texts = document.createTreeWalker(place, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const node = texts.currentNode;
      if (!originals.has(node)) originals.set(node, node.data);
      node.data = t(originals.get(node));
    }
  }
}
