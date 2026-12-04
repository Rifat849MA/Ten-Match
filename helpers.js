import { createBreaker, createPersonalScoreService, createPendingStore, createRemoteBestStore, createScoreSync } from "./resilience.js";

export const err = (code, message = code) => Object.assign(new Error(message), { code });

export function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map
  };
}

export function fakeTimers(clock) {
  let id = 0;
  const list = new Map();
  return {
    set(fn, ms) { id += 1; list.set(id, { fn, at: clock.t + ms }); return id; },
    clear(i) { list.delete(i); },
    advance(ms) {
      clock.t += ms;
      [...list].sort((a, b) => a[1].at - b[1].at).forEach(([i, timer]) => {
        if (timer.at <= clock.t && list.has(i)) { list.delete(i); timer.fn(); }
      });
    },
    count: () => list.size
  };
}

export const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };

export function makeEnv({ storage = fakeStorage(), clock = { t: 1_700_000_000_000 } } = {}) {
  const now = () => clock.t;
  const timers = fakeTimers(clock);
  const calls = { readOwnBest: 0, writeScore: 0 };
  const written = [];
  const state = {
    user: { uid: "U1", isAnonymous: false, displayName: "Budi" }, serverBest: 0,
    failWrite: null, failRead: null, denyWrite: false
  };
  const events = [];
  const remote = {
    currentUser: () => state.user,
    displayNameFor: (u) => u.displayName || "Pemain",
    async writeScore(payload) {
      calls.writeScore += 1;
      if (state.failWrite) throw state.failWrite;
      if (state.denyWrite) throw err("permission-denied");
      written.push(payload);
      state.serverBest = Math.max(state.serverBest, payload.bestScore);
    },
    async readOwnBest() {
      calls.readOwnBest += 1;
      if (state.failRead) throw state.failRead;
      return state.serverBest;
    },
  };
  const readBreaker = createBreaker({ storage, key: "b-read", now });
  const writeBreaker = createBreaker({ storage, key: "b-write", now });
  const remoteBest = createRemoteBestStore({ storage });
  const pending = createPendingStore({ storage, now });
  const personalScore = createPersonalScoreService({ remote, breaker: readBreaker, remoteBest, now, timers });
  const sync = createScoreSync({
    remote, pending, remoteBest, breaker: writeBreaker, now, timers,
    random: () => 0.5, onEvent: (e) => events.push(e)
  });
  return { clock, now, timers, calls, written, state, events, remote, readBreaker, writeBreaker, remoteBest, pending, personalScore, sync, storage };
}
