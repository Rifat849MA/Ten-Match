// Membandingkan kebutuhan baca model ranking global lama dengan rekor pribadi per akun.
// Jalankan: node spike-simulation.js [jumlahSesi]
import { createBreaker, createPendingStore, createPersonalScoreService, createRemoteBestStore, createScoreSync } from "./resilience.js";
import { err, fakeStorage, fakeTimers } from "./helpers.js";

const SESSIONS = Number(process.argv[2]) || 8000;
const READ_QUOTA = 50_000;
const WRITE_QUOTA = 20_000;
const SCORES = [300, 650, 900];

function makeServer() {
  const server = { reads: 0, writes: 0, rejectedReads: 0, rejectedWrites: 0 };
  server.read = (count) => {
    if (server.reads + count > READ_QUOTA) {
      server.rejectedReads += 1;
      throw err("resource-exhausted");
    }
    server.reads += count;
  };
  server.write = () => {
    if (server.writes + 1 > WRITE_QUOTA) {
      server.rejectedWrites += 1;
      throw err("resource-exhausted");
    }
    server.writes += 1;
  };
  return server;
}

function oldSession(server) {
  let lost = 0;
  const tryRead = (count) => {
    try { server.read(count); return true; } catch { return false; }
  };
  tryRead(10);
  for (const _ of SCORES) {
    let ok = tryRead(1);
    if (ok) {
      try { server.write(); } catch { ok = false; }
    }
    if (!ok) lost += 1;
    else tryRead(10);
  }
  tryRead(10);
  return { lost };
}

async function newSession(server, index) {
  const storage = fakeStorage();
  const clock = { t: 1_700_000_000_000 + index * 1000 };
  const now = () => clock.t;
  const timers = fakeTimers(clock);
  const user = { uid: `user-${index}`, isAnonymous: false, displayName: "Pemain" };
  const remote = {
    currentUser: () => user,
    displayNameFor: () => user.displayName,
    readOwnBest: async () => { server.read(1); return 0; },
    writeScore: async () => server.write()
  };
  const readBreaker = createBreaker({ storage, key: "r", now });
  const writeBreaker = createBreaker({ storage, key: "w", now });
  const remoteBest = createRemoteBestStore({ storage });
  const pending = createPendingStore({ storage, now });
  const personalScore = createPersonalScoreService({ remote, breaker: readBreaker, remoteBest, now, timers });
  const sync = createScoreSync({ remote, pending, remoteBest, breaker: writeBreaker, now, timers, random: () => 0.5 });

  const at = async (seconds, work) => {
    clock.t = 1_700_000_000_000 + index * 1000 + seconds * 1000;
    timers.advance(0);
    await work();
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  await at(0, () => personalScore.syncOwnBest(user));
  for (let i = 0; i < SCORES.length; i += 1) {
    await at((i + 1) * 120, () => sync.submit(SCORES[i]));
  }
  clock.t += 600_000;
  timers.advance(0);
  await sync.flush();
  return { pendingLeft: pending.size() };
}

function runOld() {
  const server = makeServer();
  let lost = 0;
  let firstFailure = null;
  for (let i = 0; i < SESSIONS; i += 1) {
    const before = server.rejectedReads + server.rejectedWrites;
    lost += oldSession(server).lost;
    if (firstFailure === null && server.rejectedReads + server.rejectedWrites > before) firstFailure = i;
  }
  return { server, lost, firstFailure };
}

async function runNew() {
  const server = makeServer();
  let queued = 0;
  let scoresSavedFully = 0;
  let firstFailure = null;
  for (let i = 0; i < SESSIONS; i += 1) {
    const before = server.rejectedReads + server.rejectedWrites;
    const result = await newSession(server, i);
    if (result.pendingLeft > 0) queued += 1;
    else scoresSavedFully += 1;
    if (firstFailure === null && server.rejectedReads + server.rejectedWrites > before) firstFailure = i;
  }
  return { server, queued, scoresSavedFully, firstFailure };
}

const old = runOld();
const current = await runNew();
console.log(JSON.stringify({
  simulatedSessions: SESSIONS,
  previousGlobalLeaderboard: {
    readsUsed: old.server.reads,
    writesUsed: old.server.writes,
    firstQuotaFailureSession: old.firstFailure,
    scoreWritesMissed: old.lost,
    rejectedRequests: old.server.rejectedReads + old.server.rejectedWrites
  },
  personalBestPerAccount: {
    readsUsed: current.server.reads,
    writesUsed: current.server.writes,
    firstQuotaFailureSession: current.firstFailure,
    sessionsWithQueuedScores: current.queued,
    sessionsSavedFully: current.scoresSavedFully,
    rejectedRequests: current.server.rejectedReads + current.server.rejectedWrites
  }
}, null, 2));
