import test from "node:test";
import assert from "node:assert/strict";
import { LIMITS, withTimeout, classifyError, backoffDelay, createBreaker, createPendingStore, ownerKey } from "./resilience.js";
import { err, fakeStorage, makeEnv, settle } from "./helpers.js";

test("withTimeout memutus permintaan yang menggantung dan meneruskan hasil yang selesai", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 20), (error) => error.code === "app/timeout");
  assert.equal(await withTimeout(Promise.resolve(42), 50), 42);
});

test("classifyError mengenali kuota, jaringan, izin, dan status belum siap", () => {
  assert.equal(classifyError(err("resource-exhausted")), "quota");
  assert.equal(classifyError(err("unavailable")), "network");
  assert.equal(classifyError(err("permission-denied")), "permission");
  assert.equal(classifyError(err("app/not-ready")), "not-ready");
  assert.equal(classifyError(new Error("lain")), "other");
});

test("backoff meningkat eksponensial dengan jitter dan batas maksimum", () => {
  assert.equal(backoffDelay(0, { random: () => 1 }), 2000);
  assert.equal(backoffDelay(3, { random: () => 1 }), 16000);
  assert.equal(backoffDelay(30, { random: () => 1 }), LIMITS.retryMaxMs);
});

test("breaker bertahan di storage, menutup setelah jeda, dan menjaga jeda kuota", () => {
  const storage = fakeStorage();
  const clock = { t: 1000 };
  const now = () => clock.t;
  const breaker = createBreaker({ storage, now });
  breaker.trip("quota");
  assert.equal(createBreaker({ storage, now }).info().kind, "quota");
  breaker.trip("network");
  assert.equal(breaker.remainingMs(), LIMITS.breakerQuotaMs);
  clock.t += LIMITS.breakerQuotaMs + 1;
  assert.equal(breaker.isOpen(), false);
});

test("antrean menyimpan hanya rekor tertinggi dan membuang antrean tamu lama", () => {
  const storage = fakeStorage();
  const pending = createPendingStore({ storage });
  pending.put("uid:U1", { score: 100, displayName: "Budi" });
  pending.put("uid:U1", { score: 50, displayName: "Budi" });
  pending.put("guest:Tamu-1", { score: 500, displayName: "Tamu-1" });
  assert.equal(pending.get("uid:U1").score, 100);
  assert.equal(pending.size(), 1);
  pending.clear("uid:U1", 100);
  assert.equal(pending.size(), 0);
});

test("ownerKey hanya menghasilkan UID untuk akun resmi", () => {
  assert.equal(ownerKey({ uid: "U1", isAnonymous: false }), "uid:U1");
  assert.equal(ownerKey({ uid: "A1", isAnonymous: true }), null);
  assert.equal(ownerKey(null), null);
});

test("rekor server dibaca sekali per akun dan tidak dibaca untuk tamu", async () => {
  const env = makeEnv();
  env.state.serverBest = 777;
  assert.equal(await env.personalScore.syncOwnBest({ uid: "A1", isAnonymous: true }), null);
  assert.equal(await env.personalScore.syncOwnBest({ uid: "U1", isAnonymous: false }), 777);
  assert.equal(await env.personalScore.syncOwnBest({ uid: "U1", isAnonymous: false }), null);
  assert.equal(env.calls.readOwnBest, 1);
  assert.equal(env.remoteBest.get("uid:U1"), 777);
});

test("gangguan baca rekor membuka breaker baca tanpa memengaruhi breaker tulis", async () => {
  const env = makeEnv();
  env.state.failRead = err("resource-exhausted");
  await assert.rejects(env.personalScore.syncOwnBest(env.state.user), /resource-exhausted/);
  assert.equal(env.readBreaker.info().kind, "quota");
  assert.equal(env.writeBreaker.isOpen(), false);
});

test("skor tamu tetap lokal: tidak membuat antrean atau menghubungi Firebase", async () => {
  const env = makeEnv();
  env.state.user = { uid: "anon-1", isAnonymous: true };
  assert.equal(await env.sync.submit(500), "local-only");
  env.state.user = null;
  assert.equal(await env.sync.submit(600), "local-only");
  assert.equal(env.calls.writeScore, 0);
  assert.equal(env.pending.size(), 0);
});

test("skor akun resmi disimpan per UID tanpa membaca ranking", async () => {
  const env = makeEnv();
  assert.equal(await env.sync.submit(900), "saved");
  assert.equal(env.calls.writeScore, 1);
  assert.equal(env.calls.readOwnBest, 0);
  assert.equal(env.pending.size(), 0);
  assert.deepEqual(env.written[0], { uid: "U1", displayName: "Budi", bestScore: 900 });
  assert.equal(env.remoteBest.get("uid:U1"), 900);
});

test("skor yang tidak melampaui rekor server tidak membuat operasi jaringan", async () => {
  const env = makeEnv();
  env.remoteBest.set("uid:U1", 900);
  assert.equal(await env.sync.submit(800), "skipped");
  assert.equal(await env.sync.submit(0), "skipped");
  assert.equal(env.calls.writeScore, 0);
});

test("kuota tulis mengantrekan rekor akun dan mencoba ulang setelah server pulih", async () => {
  const env = makeEnv();
  env.state.failWrite = err("resource-exhausted");
  assert.equal(await env.sync.submit(500), "queued");
  assert.equal(env.pending.get("uid:U1").score, 500);
  assert.equal(env.writeBreaker.isOpen(), true);
  const attempts = env.calls.writeScore;
  assert.equal(await env.sync.submit(650), "queued");
  assert.equal(env.calls.writeScore, attempts);
  assert.equal(env.pending.get("uid:U1").score, 650);
  env.state.failWrite = null;
  env.timers.advance(LIMITS.breakerQuotaMs + 5_000);
  await settle();
  assert.equal(env.pending.size(), 0);
  assert.equal(env.written.at(-1).bestScore, 650);
});

test("dua skor berdekatan digabung dan penulisan dijarakkan", async () => {
  const env = makeEnv();
  assert.equal(await env.sync.submit(300), "saved");
  env.clock.t += 3000;
  assert.equal(await env.sync.submit(450), "queued");
  assert.equal(env.calls.writeScore, 1);
  env.timers.advance(LIMITS.writeMinIntervalMs);
  await settle();
  assert.equal(env.calls.writeScore, 2);
  assert.equal(env.written.at(-1).bestScore, 450);
});

test("penolakan karena rekor server lebih tinggi tidak menimpa data akun", async () => {
  const env = makeEnv();
  env.state.denyWrite = true;
  env.state.serverBest = 5000;
  assert.equal(await env.sync.submit(300), "skipped");
  assert.equal(env.calls.readOwnBest, 1);
  assert.equal(env.pending.size(), 0);
  assert.equal(env.remoteBest.get("uid:U1"), 5000);
});

test("antrean skor milik satu akun tidak dikirim saat akun lain aktif", async () => {
  const env = makeEnv();
  env.state.failWrite = err("unavailable");
  assert.equal(await env.sync.submit(250), "queued");
  env.state.failWrite = null;
  env.writeBreaker.reset();
  env.state.user = null;
  assert.equal(await env.sync.flush(), "idle");
  env.state.user = { uid: "U2", isAnonymous: false, displayName: "Ani" };
  assert.equal(await env.sync.flush(), "idle");
  assert.equal(env.pending.get("uid:U1").score, 250);
  assert.equal(env.calls.writeScore, 1);
});

test("antrean bertahan saat halaman dimuat ulang dan tetap terikat ke UID yang sama", async () => {
  const storage = fakeStorage();
  const clock = { t: 1_700_000_000_000 };
  const first = makeEnv({ storage, clock });
  first.state.failWrite = err("resource-exhausted");
  await first.sync.submit(777);

  const second = makeEnv({ storage, clock });
  assert.equal(second.pending.get("uid:U1").score, 777);
  assert.equal(second.writeBreaker.isOpen(), true);
  clock.t += LIMITS.breakerQuotaMs + 1000;
  assert.equal(await second.sync.flush(), "saved");
  assert.equal(second.written[0].bestScore, 777);
});

test("flush serentak digabung menjadi satu penulisan", async () => {
  const env = makeEnv();
  env.pending.put("uid:U1", { score: 100, displayName: "Budi" });
  await Promise.all([env.sync.flush(), env.sync.flush(), env.sync.flush()]);
  assert.equal(env.calls.writeScore, 1);
});
