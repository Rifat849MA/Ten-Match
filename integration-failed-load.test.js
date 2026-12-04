// SDK Firebase gagal dimuat (mis. CDN diblokir / offline): game harus tetap bisa dimainkan dan skor tidak hilang.
import test from "node:test";
import assert from "node:assert/strict";
import { bootApp, waitFor, settle } from "./dom-stub.js";

const clock = { t: 1_700_000_000_000 };
const { mod, store } = await bootApp({ clock, failLoad: true });
const ui = mod.__ui;
await waitFor(() => ui.connection.textContent === "Firebase gagal");

test("SDK gagal dimuat: game tetap berjalan dan menampilkan status kegagalan Firebase", () => {
  assert.equal(ui.connection.textContent, "Firebase gagal");
});

test("skor tamu tetap tersimpan lokal tanpa antrean atau akun anonim", async () => {
  mod.__setScore(640);
  assert.equal(await mod.saveScore(), "local-only");
  await settle();
  const key = `ruang-angka-best-v1-${mod.__guestName()}`;
  assert.equal(store.get(key), "640");
  assert.equal(store.get("ruang-angka-local-ranks-v1"), undefined);
  assert.equal(store.get("ruang-angka-pending-v1"), undefined);
});
