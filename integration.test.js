// Uji integrasi app.js asli: tamu lokal, rekor akun per UID, dan antrean skor saat kuota habis.
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp, settle, waitFor } from "./dom-stub.js";

const clock = { t: 1_700_000_000_000 };
const { mod, fb, store, windowListeners } = await bootApp({ clock, docs: {} });
const ui = mod.__ui;
await waitFor(() => ui.connection.textContent === "Firebase aktif");
await settle();
const online = () => (windowListeners.online || []).forEach((fn) => fn());

test("startup Firebase tidak memuat daftar skor atau membaca koleksi scores", () => {
  assert.equal(ui.connection.textContent, "Firebase aktif");
  assert.equal(fb.counts.readAttempts, 0);
  assert.equal(fb.counts.writes, 0);
  assert.equal(ui.bestScore.textContent, "000000");
});

test("skor tamu hanya disimpan lokal tanpa membuat akun anonim atau menulis ke Firebase", async () => {
  mod.__setScore(500);
  assert.equal(await mod.saveScore(), "local-only");
  await settle();
  const key = `ruang-angka-best-v1-${mod.__guestName()}`;
  assert.equal(store.get(key), "500");
  assert.match(ui.toast.textContent, /hanya tersimpan di perangkat ini/);
  assert.equal(fb.counts.anonSignIns, 0);
  assert.equal(fb.counts.writes, 0);
  assert.equal(fb.counts.readAttempts, 0);
  assert.equal(store.has("ruang-angka-local-ranks-v1"), false);
  assert.equal(store.get("ruang-angka-pending-v1"), undefined);
});

test("akun resmi membaca dan menyimpan hanya rekor milik UID-nya", async () => {
  fb.docs["reg-1"] = { displayName: "Budi", bestScore: 400 };
  mod.__setUser({ uid: "reg-1", isAnonymous: false, displayName: "Budi", email: "budi@example.test" });
  await settle();
  assert.equal(ui.bestScore.textContent, "000400");
  assert.equal(fb.counts.getDoc, 1);
  assert.equal(fb.counts.writes, 0);

  mod.__setScore(700);
  await mod.saveScore();
  await settle();
  assert.equal(fb.counts.readAttempts, 1, "hanya membaca dokumen rekor akun sendiri");
  assert.equal(fb.counts.writes, 1);
  assert.deepEqual(fb.docs["reg-1"], {
    displayName: "Budi",
    bestScore: 700,
    isGuest: false
  });
  assert.equal(fb.counts.anonSignIns, 0);
  assert.equal(store.get("ruang-angka-best-v1-reg-1"), "700");
});

test("skor di bawah rekor akun sendiri tidak membuat penulisan", async () => {
  const before = fb.counts.writes;
  mod.__setScore(650);
  await mod.saveScore();
  assert.equal(fb.counts.writes, before);
});

test("kuota tulis mengantrekan skor akun dan mengirimkannya setelah pulih", async () => {
  fb.failures.write = "resource-exhausted";
  mod.__setScore(900);
  await mod.saveScore();
  await settle();
  assert.equal(JSON.parse(store.get("ruang-angka-pending-v1"))["uid:reg-1"].score, 900);
  const attempts = fb.counts.setDocCalls;

  mod.__setScore(950);
  await mod.saveScore();
  await settle();
  assert.equal(fb.counts.setDocCalls, attempts, "breaker mencegah percobaan ulang saat kuota habis");
  assert.equal(JSON.parse(store.get("ruang-angka-pending-v1"))["uid:reg-1"].score, 950);

  fb.failures.write = null;
  clock.t += 6 * 60_000;
  online();
  await settle();
  assert.equal(store.get("ruang-angka-pending-v1"), "{}");
  assert.equal(fb.docs["reg-1"].bestScore, 950);
  assert.equal(ui.connection.textContent, "Firebase aktif");
});
