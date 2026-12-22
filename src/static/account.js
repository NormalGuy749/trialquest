// The optional account: who you are, and the same progress on every device.
// Supabase checks the passwords and keeps the data. Its rules only let each person reach their own row.
import * as store from "./store.js?v=10";

const MESSAGES = {
  invalid_credentials: "Wrong email or password.",
  email_not_confirmed: "Confirm your email first. Create the account again to get a new code.",
  email_address_invalid: "Check your email address.",
  validation_failed: "Check your email address.",
  weak_password: "Choose a longer password: 10 characters or more.",
  same_password: "Choose a password different from the last one.",
  "54000": "You can share up to 20 decks. Stop sharing one first.",
  too_simple: "Choose a password with more different characters.",
  otp_expired: "That code is wrong or too old. Check it, or ask for a new one.",
  over_email_send_rate_limit: "We can't send another email yet. Wait a minute and try again.",
  over_request_rate_limit: "Too many tries. Wait a few minutes.",
};
const OFFLINE = "We can't reach the accounts right now. Try again in a moment.";

let db = null;
let changed = () => {};
let told = () => {};
let running = null;
let timer = 0;
// `saved` is "yes", "saving", "no" (it will try again) or "full".
export const account = { enabled: false, google: false, user: null, saved: "yes", error: "" };

const load = (src) =>
  new Promise((done, failed) => {
    const script = document.createElement("script");
    Object.assign(script, { src, onload: done, onerror: failed });
    document.head.append(script);
  });

// `onChange` is called when there is something new to draw, and `onSaved` after every try to save.
export async function start({ url, key }, onChange, onSaved) {
  if (!url) return;
  changed = onChange;
  told = onSaved;
  await load("vendor/supabase.js");
  db = window.supabase.createClient(url, key, { auth: { flowType: "pkce" } });
  account.enabled = true;
  // Supabase must not be called from inside this listener, so the rest waits for it to end.
  db.auth.onAuthStateChange((event, session) => {
    const isNew = session?.user.id !== account.user?.id;
    account.user = session?.user ?? null;
    if (isNew) setTimeout(() => (changed(), sync()));
  });
  store.whenChanged(() => {
    clearTimeout(timer);
    if (account.user) told((account.saved = "saving"));
    timer = setTimeout(sync, 1500);
  });
  document.addEventListener("visibilitychange", sync);
  addEventListener("online", sync);
  if (new URLSearchParams(location.search).has("error")) {
    account.error = "Google did not let you in. Try again, or use your email.";
    history.replaceState(null, "", "/#account");
    dispatchEvent(new PopStateEvent("popstate")); // app.js opens that page
  }
  const settings = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } }).then((response) => response.json()).catch(() => null);
  account.google = settings?.external?.google === true;
  changed();
}

// --- The same progress on every device ----------------------------------------

export function sync() {
  if (!account.user) return Promise.resolve();
  running ??= save()
    .then(() => "yes")
    .catch(({ code }) => (code === "23514" ? "full" : "no"))
    .then((saved) => {
      running = null;
      account.saved = saved;
      told(saved);
    });
  return running;
}

async function save() {
  const { id } = account.user;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data: row, error } = await db.from("progress").select("data, version").maybeSingle();
    if (error) throw error;
    if (account.user?.id !== id) return;
    const before = store.read();
    const next = store.rebase(before, row, id);
    if (next !== before) {
      store.replace(next);
      changed();
    }
    if (!next.sync.dirty) return;

    const data = store.forAccount(store.read());
    const sent = JSON.stringify(data);
    const { version } = next.sync;
    const result = version
      ? await db.from("progress").update({ data, version: version + 1, updated_at: new Date().toISOString() }).eq("user_id", id).eq("version", version).select("version")
      : await db.from("progress").insert({ data }).select("version");
    if (result.error?.code === "23505" || result.data?.length === 0) continue; // another device was faster
    if (result.error) throw result.error;

    const now = store.read();
    if (now.sync?.user !== id) return;
    const dirty = JSON.stringify(store.forAccount(now)) !== sent; // the student went on playing
    store.replace({ ...now, sync: { user: id, version: version + 1, dirty, points: data.points, mistakes: data.mistakes } });
    if (!dirty) return;
  }
  throw new Error("It keeps changing");
}

// --- What the student can do --------------------------------------------------

async function ask(action) {
  let result;
  try {
    result = await action();
  } catch {
    throw new Error(OFFLINE);
  }
  if (result.error) throw Object.assign(new Error(MESSAGES[result.error.code] ?? OFFLINE), { code: result.error.code });
  return result.data;
}

// "aaaaaaaaaa" is long enough for Supabase, but not a password.
export const isSimple = (password) => new Set(password).size < 5;
const checked = (password) => {
  if (isSimple(password)) throw Object.assign(new Error(MESSAGES.too_simple), { code: "too_simple" });
};

// An email that already has an account looks the same as a new one: the next screen says that no code comes.
export const create = async (email, password) => {
  checked(password);
  await ask(() => db.auth.signUp({ email, password })).catch((error) => {
    if (error.code !== "user_already_exists") throw error;
  });
};
export const enter = (email, password) => ask(() => db.auth.signInWithPassword({ email, password }));
export const withGoogle = () => ask(() => db.auth.signInWithOAuth({ provider: "google", options: { redirectTo: `${location.origin}/` } }));
export const confirm = (email, token, type) => ask(() => db.auth.verifyOtp({ email, token, type }));
export const forgot = (email) => ask(() => db.auth.resetPasswordForEmail(email));

export async function choosePassword(password) {
  checked(password);
  await ask(() => db.auth.updateUser({ password }));
  // Whoever was inside with the old password has to leave.
  await ask(() => db.auth.signOut({ scope: "others" }));
}

// The progress leaves this browser too, because the next person may be somebody else.
export async function leave({ force = false } = {}) {
  await sync();
  if (store.read().sync?.dirty && !force) throw new Error("Your last changes are not saved yet. Press again to sign out and lose them.");
  await ask(() => db.auth.signOut({ scope: "local" }));
  store.clear();
}

export async function remove() {
  await ask(() => db.rpc("delete_account"));
  await db.auth.signOut({ scope: "local" });
  store.clear();
}

// --- Shared decks -------------------------------------------------------------

export const share = async (title, questions) => (await ask(() => db.from("shared_decks").insert({ title, questions }).select("id").single())).id;
export const sharedList = () => ask(() => db.from("shared_decks").select("id, title, created_at").order("created_at", { ascending: false }));
export const unshare = (id) => ask(() => db.from("shared_decks").delete().eq("id", id));
// Anybody with the link, signed in or not.
export const sharedDeck = async (id) => (await ask(() => db.rpc("shared_deck", { deck: id })))?.[0] ?? null;

export async function headers() {
  const session = account.user && (await db.auth.getSession()).data.session;
  return session ? { Authorization: `Bearer ${session.access_token}` } : {};
}
