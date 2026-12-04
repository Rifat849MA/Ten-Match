// resilience.js — ketahanan terhadap lonjakan pengguna dan batas kuota Firebase.
//
// Modul ini tidak bergantung pada DOM maupun Firebase SDK. Semua dependensi
// (penyimpanan, jam, timer, akses Firebase) disuntikkan dari luar sehingga
// logikanya dapat diuji di Node.js (lihat resilience_test.js).
//
// Ide utamanya:
//  1. Hemat operasi      : baca skor akun sekali per sesi dan tulis hanya bila skor naik.
//  2. Tidak membuat UI macet : setiap permintaan punya batas waktu.
//  3. Circuit breaker   : saat kuota/jaringan bermasalah, berhenti menembak Firebase sementara.
//  4. Skor tidak hilang : skor ditulis dulu ke antrean lokal, lalu dikirim ulang dengan backoff.

export const LIMITS = Object.freeze({
  requestTimeoutMs: 8_000,       // batas waktu setiap permintaan ke Firebase
  writeMinIntervalMs: 15_000,    // jarak minimal antar penulisan skor (selaras dengan Rules: 10 detik)
  breakerQuotaMs: 5 * 60_000,    // jeda setelah kuota habis / terlalu banyak permintaan
  breakerNetworkMs: 30_000,      // jeda setelah gangguan jaringan / server
  retryBaseMs: 2_000,
  retryMaxMs: 5 * 60_000,
  maxAttempts: 6,
  maxNotReadyTries: 20,
  maxPendingOwners: 5
});

// ---------- penyimpanan aman ----------
export function safeStorage(storage) {
  return {
    get(key) { try { return storage.getItem(key); } catch { return null; } },
    set(key, value) { try { storage.setItem(key, value); return true; } catch { return false; } },
    remove(key) { try { storage.removeItem(key); } catch { /* abaikan */ } }
  };
}

function readJson(store, key, fallback) {
  try {
    const raw = store.get(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

// ---------- batas waktu ----------
export function withTimeout(promise, ms = LIMITS.requestTimeoutMs, timers = { set: setTimeout, clear: clearTimeout }) {
  let id;
  const timeout = new Promise((_, reject) => {
    id = timers.set(() => {
      reject(Object.assign(new Error("Permintaan melewati batas waktu."), { code: "app/timeout" }));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => timers.clear(id));
}

// ---------- klasifikasi galat ----------
const QUOTA_CODES = new Set(["resource-exhausted", "auth/quota-exceeded", "auth/too-many-requests"]);
const NETWORK_CODES = new Set([
  "unavailable", "deadline-exceeded", "aborted", "cancelled",
  "app/timeout", "app/unavailable",
  "auth/network-request-failed", "auth/internal-error", "auth/timeout"
]);

// Hasil: "quota" | "network" | "permission" | "not-ready" | "other"
export function classifyError(error) {
  const code = String(error?.code ?? "").toLowerCase().replace(/^firestore\//, "");
  if (code === "app/not-ready") return "not-ready";
  if (QUOTA_CODES.has(code)) return "quota";
  if (code === "permission-denied") return "permission";
  if (NETWORK_CODES.has(code)) return "network";
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "network";
  return "other";
}

// Backoff eksponensial dengan jitter agar ribuan klien tidak mencoba ulang bersamaan.
export function backoffDelay(attempt, { base = LIMITS.retryBaseMs, max = LIMITS.retryMaxMs, random = Math.random } = {}) {
  const ceiling = Math.min(max, base * 2 ** Math.max(0, attempt));
  return Math.round(ceiling * (0.5 + random() * 0.5));
}

// ---------- circuit breaker ----------
export function createBreaker({ storage, key = "ruang-angka-breaker-v1", now = Date.now } = {}) {
  const store = safeStorage(storage);
  const read = () => {
    const saved = readJson(store, key, null);
    return saved && Number(saved.until) > now()
      ? { until: Number(saved.until), kind: String(saved.kind || "network") }
      : null;
  };
  return {
    isOpen: () => read() !== null,
    info: read,
    remainingMs: () => {
      const saved = read();
      return saved ? saved.until - now() : 0;
    },
    trip(kind) {
      const current = read();
      const duration = kind === "quota" ? LIMITS.breakerQuotaMs : LIMITS.breakerNetworkMs;
      const until = Math.max(current?.until ?? 0, now() + duration);
      store.set(key, JSON.stringify({ until, kind: current?.kind === "quota" ? "quota" : kind }));
      return until;
    },
    reset() { store.remove(key); }
  };
}

// ---------- antrean skor tertunda ----------
export function createPendingStore({ storage, key = "ruang-angka-pending-v1", now = Date.now } = {}) {
  const store = safeStorage(storage);
  const readAll = () => {
    const map = readJson(store, key, {});
    if (!map || typeof map !== "object" || Array.isArray(map)) return {};
    return Object.fromEntries(Object.entries(map).filter(([owner]) => owner.startsWith("uid:")));
  };
  const writeAll = (map) => {
    const owners = Object.keys(map);
    if (owners.length > LIMITS.maxPendingOwners) {
      owners.sort((a, b) => map[a].at - map[b].at)
        .slice(0, owners.length - LIMITS.maxPendingOwners)
        .forEach((owner) => delete map[owner]);
    }
    store.set(key, JSON.stringify(map));
  };
  return {
    all: () => Object.entries(readAll()).map(([owner, value]) => ({ owner, ...value })),
    get: (owner) => readAll()[owner] ?? null,
    size: () => Object.keys(readAll()).length,
    // Hanya skor tertinggi per pemain yang perlu dikirim.
    put(owner, item) {
      const map = readAll();
      map[owner] = {
        score: Math.max(Number(item.score) || 0, Number(map[owner]?.score) || 0),
        displayName: item.displayName,
        at: now()
      };
      writeAll(map);
    },
    clear(owner, upToScore) {
      const map = readAll();
      if (map[owner] && map[owner].score <= upToScore) {
        delete map[owner];
        writeAll(map);
      }
    }
  };
}

// Skor terbaik yang diketahui tersimpan di server, per pemain (mencegah penulisan yang percuma).
export function createRemoteBestStore({ storage, key = "ruang-angka-remote-best-v1" } = {}) {
  const store = safeStorage(storage);
  const readAll = () => {
    const map = readJson(store, key, {});
    return map && typeof map === "object" && !Array.isArray(map) ? map : {};
  };
  return {
    get: (owner) => Number(readAll()[owner]) || 0,
    set(owner, score) {
      const map = readAll();
      map[owner] = Math.max(Number(map[owner]) || 0, Number(score) || 0);
      store.set(key, JSON.stringify(map));
    }
  };
}

// Hanya akun email yang menyimpan skor ke server; tamu tetap di perangkat.
export const ownerKey = (user) => (user && !user.isAnonymous ? `uid:${user.uid}` : null);

// ---------- sinkronisasi rekor pribadi ----------
// remote.readOwnBest(uid) -> Promise<number>
export function createPersonalScoreService({ remote, breaker, remoteBest, timers }) {
  const synced = new Set();

  async function syncOwnBest(user) {
    const owner = ownerKey(user);
    if (!owner) return null;
    if (synced.has(owner) || breaker.isOpen()) return null;
    synced.add(owner);
    try {
      const best = await withTimeout(remote.readOwnBest(user.uid), LIMITS.requestTimeoutMs, timers);
      remoteBest.set(owner, best);
      breaker.reset();
      return best;
    } catch (error) {
      synced.delete(owner);
      const kind = classifyError(error);
      if (kind === "quota" || kind === "network") breaker.trip(kind);
      throw error;
    }
  }

  return { syncOwnBest };
}

// ---------- sinkronisasi skor ----------
// remote.currentUser()        -> user | null
// remote.displayNameFor(user) -> string
// remote.writeScore({uid, displayName, bestScore}) -> Promise<void>
// remote.readOwnBest(uid)     -> Promise<number>
export function createScoreSync({
  remote, pending, remoteBest, breaker, now = Date.now,
  timers = { set: setTimeout, clear: clearTimeout },
  random = Math.random, onEvent = () => {}
}) {
  let lastWriteAt = 0;
  let timer = null;
  let attempts = 0;
  let notReadyTries = 0;
  let running = null;

  const emit = (type, detail = {}) => {
    try { onEvent({ type, pending: pending.size(), ...detail }); } catch { /* UI tidak boleh merusak sinkronisasi */ }
  };
  const call = (promise) => withTimeout(promise, LIMITS.requestTimeoutMs, timers);

  function schedule(delayMs) {
    if (timer) timers.clear(timer);
    timer = timers.set(() => { timer = null; flush(); }, Math.max(250, delayMs));
  }

  async function submit(score, { displayName } = {}) {
    const value = Math.floor(Number(score) || 0);
    if (value <= 0) return "skipped";
    const user = remote.currentUser();
    const owner = ownerKey(user);
    if (!owner) return "local-only";
    if (value <= remoteBest.get(owner)) return "skipped"; // tidak melampaui skor di server: 0 operasi
    const name = displayName ?? remote.displayNameFor(user);
    pending.put(owner, { score: value, displayName: name }); // catat dulu, kirim kemudian
    return flush();
  }

  // doFlush ditunda satu microtask agar `running` sudah terpasang sebelum kode lain (mis. callback login)
  // sempat memanggil flush() lagi. Tanpa ini, satu skor bisa tertulis dua kali.
  function flush() {
    if (!running) running = Promise.resolve().then(doFlush).finally(() => { running = null; });
    return running;
  }

  async function doFlush() {
    const items = pending.all();
    if (items.length === 0) return "idle";
    const user = remote.currentUser();
    const owner = ownerKey(user);
    if (!owner || !pending.get(owner)) return "idle";
    if (breaker.isOpen()) {
      schedule(breaker.remainingMs() + 500);
      emit("queued", { reason: breaker.info()?.kind ?? "network" });
      return "queued";
    }
    const wait = lastWriteAt + LIMITS.writeMinIntervalMs - now();
    if (lastWriteAt && wait > 0) {
      schedule(wait);
      emit("queued", { reason: "throttle" });
      return "queued";
    }
    try {
      const item = pending.get(owner);
      if (!item) return "idle";
      if (item.score <= remoteBest.get(owner)) {
        pending.clear(owner, item.score);
        return "skipped";
      }
      await call(remote.writeScore({ uid: user.uid, displayName: item.displayName, bestScore: item.score }));
      remoteBest.set(owner, item.score);
      pending.clear(owner, item.score);
      lastWriteAt = now();
      attempts = 0;
      notReadyTries = 0;
      breaker.reset();
      emit("saved", { owner, score: item.score, uid: user.uid, displayName: item.displayName });
      if (pending.size() > 0) schedule(LIMITS.writeMinIntervalMs);
      return "saved";
    } catch (error) {
      return handleFailure(error, owner, user);
    }
  }

  async function handleFailure(error, owner, user) {
    const kind = classifyError(error);

    if (kind === "not-ready") {
      notReadyTries += 1;
      if (notReadyTries <= LIMITS.maxNotReadyTries) {
        schedule(1_500);
        emit("queued", { reason: "not-ready" });
        return "queued";
      }
    }

    if (kind === "permission" && user && owner) {
      // Skor di server mungkin lebih tinggi (perangkat baru) atau penulisan terlalu rapat (Rules).
      attempts += 1;
      try {
        const serverBest = await call(remote.readOwnBest(user.uid));
        remoteBest.set(owner, serverBest);
        const item = pending.get(owner);
        if (!item || item.score <= serverBest) {
          pending.clear(owner, serverBest);
          emit("skipped", { owner });
          return "skipped";
        }
        if (attempts < 3) {
          schedule(LIMITS.writeMinIntervalMs);
          emit("queued", { reason: "throttle" });
          return "queued";
        }
      } catch (inner) {
        const innerKind = classifyError(inner);
        if (innerKind === "quota" || innerKind === "network") breaker.trip(innerKind);
        schedule(backoffDelay(attempts, { random }));
        emit("queued", { reason: innerKind });
        return "queued";
      }
      emit("failed", { reason: "permission" });
      return "failed";
    }

    if (kind === "quota" || kind === "network") {
      breaker.trip(kind);
      attempts += 1;
      schedule(Math.max(backoffDelay(attempts, { random }), breaker.remainingMs()));
      emit("queued", { reason: kind });
      return "queued";
    }

    attempts += 1;
    if (attempts < LIMITS.maxAttempts) {
      schedule(backoffDelay(attempts, { random }));
      emit("queued", { reason: "other" });
      return "queued";
    }
    emit("failed", { reason: "other", error });
    return "failed";
  }

  return { submit, flush, pendingCount: () => pending.size() };
}
