// Loaded before the page is painted, so that the chosen theme never flashes.
const prefs = (() => {
  const defaults = { theme: "auto", size: "normal", font: "standard", motion: "on", sound: "on", music: "off", volume: 70, focus: "off", count: 5, write: "some", side: "on", lang: "auto" };
  const deviceIsDark = matchMedia("(prefers-color-scheme: dark)");
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem("trialquest")) || {};
  } catch {
    // Storage is blocked or damaged: the defaults still work.
  }
  const values = { ...defaults, ...saved };

  function apply() {
    const theme = values.theme === "auto" ? (deviceIsDark.matches ? "dark" : "light") : values.theme;
    Object.assign(document.documentElement.dataset, { ...values, theme });
  }

  function set(changes) {
    Object.assign(values, changes);
    apply();
    try {
      localStorage.setItem("trialquest", JSON.stringify(values));
    } catch {
      // It will last until the page is closed.
    }
  }

  deviceIsDark.addEventListener("change", apply);
  apply();
  // Back to the usual looks. The language and what a game is like are not looks.
  const reset = () => set({ ...defaults, lang: values.lang, count: values.count, write: values.write });
  return { values, set, reset };
})();
