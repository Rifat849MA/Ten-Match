// DOM, localStorage, dan Firebase tiruan secukupnya agar app.js dapat dijalankan di Node.
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { register } from "node:module";

export class FakeEl {
  constructor(sel = "") {
    this.sel = sel; this.textContent = ""; this.innerHTML = ""; this.children = [];
    this._cls = new Set(); this.style = {}; this.listeners = {}; this.dataset = {};
    this.value = ""; this.disabled = false; this.open = false; this.className = "";
  }
  get classList() {
    const set = this._cls;
    return {
      add: (...c) => c.forEach((x) => set.add(x)),
      remove: (...c) => c.forEach((x) => set.delete(x)),
      toggle: (c, force) => { const on = force === undefined ? !set.has(c) : force; if (on) set.add(c); else set.delete(c); return on; },
      contains: (c) => set.has(c)
    };
  }
  append(...n) { this.children.push(...n); }
  appendChild(n) { this.children.push(n); return n; }
  replaceChildren(...n) { this.children = [...n]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() { (this.listeners.click || []).forEach((fn) => fn({ preventDefault() {} })); }
  closest() { return indicator; }
  setAttribute() {} focus() {} showModal() { this.open = true; } close() { this.open = false; }
}
const indicator = new FakeEl(".online-indicator");

export async function bootApp({ clock, docs = {}, failLoad = false } = {}) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
  const elements = new Map();
  const windowListeners = {};
  globalThis.document = {
    querySelector: (sel) => { if (!elements.has(sel)) elements.set(sel, new FakeEl(sel)); return elements.get(sel); },
    createElement: (tag) => new FakeEl(tag),
    addEventListener() {},
    activeElement: { tagName: "BODY" }
  };
  globalThis.window = { addEventListener: (t, fn) => { (windowListeners[t] ||= []).push(fn); } };
  globalThis.setInterval = () => 0;
  const realSetTimeout = globalThis.__realSetTimeout ??= globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); t.unref?.(); return t; };
  if (clock) Date.now = () => clock.t;
  globalThis.__failLoad = failLoad;
  globalThis.__fb = {
    auth: { currentUser: null }, authListeners: [], docs,
    failures: { read: null, write: null, anon: null },
    counts: { reads: 0, readAttempts: 0, getDoc: 0, writes: 0, setDocCalls: 0, anonSignIns: 0 }
  };
  register("./loader.mjs", import.meta.url);
  const root = new URL("./", import.meta.url);
  const target = new URL(`__app_under_test_${Math.random().toString(36).slice(2)}.js`, root);
  const source = readFileSync(new URL("app.js", root), "utf8") + `
export { saveScore };
export const __setScore = (v) => { score = v; };
export const __ui = ui;
export const __guestName = () => localPlayerName;
export const __activeUser = () => activeUser;
export const __setUser = (user) => {
  if (firebaseServices) firebaseServices.auth.currentUser = user;
  handleAuthStateChanged(user);
};
`;
  writeFileSync(target, source);
  try {
    const mod = await import(target.href);
    return { mod, fb: globalThis.__fb, store, elements, windowListeners, indicator };
  } finally {
    rmSync(target, { force: true });
  }
}

export const settle = async (n = 30) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };

// Menunggu kondisi tanpa bergantung pada setTimeout (timer aplikasi di-unref agar proses uji bisa selesai).
export async function waitFor(condition, { tries = 5000 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    if (condition()) return true;
    await new Promise((r) => setImmediate(r));
  }
  return false;
}
