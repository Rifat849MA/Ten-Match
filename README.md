# Ruang Angka — model skor pribadi dan pengujian ketahanan

Game Ten Match dapat dimainkan sebagai tamu atau dengan akun email/password. Tamu hanya menyimpan best score di browser/perangkatnya. Akun resmi membaca dan menyimpan best score pada dokumen `scores/{uid}` miliknya. **Tidak ada leaderboard global atau daftar peringkat lokal.**

## Alur skor

- Tamu tidak membuat akun anonim dan tidak mengirim skor ke Firebase.
- Best score tamu disimpan di `localStorage`, terpisah dari rekor akun.
- Setelah akun resmi login, aplikasi membaca satu dokumen skor milik UID tersebut.
- Skor akun yang melampaui rekor tersimpan ditulis langsung ke `scores/{uid}` lewat `setDoc`. Firestore Rules menolak skor yang turun, penulisan yang lebih rapat dari 10 detik, dan penghapusan dokumen.
- Kiriman akun yang belum dikonfirmasi disimpan sementara di antrean lokal dan dicoba lagi saat layanan pulih.

## Ketahanan Firebase

`resilience.js` menyediakan batas waktu request, circuit breaker terpisah untuk baca dan tulis, cache rekor server per UID, antrean skor akun, retry dengan backoff, dan sinkronisasi rekor pribadi. Antrean lama yang terkait tamu/non-UID diabaikan sehingga tidak terkirim ke Firebase.

## Pengujian

Folder ini berisi harness uji Node.js untuk `app.js`, simulasi Firebase, serta pengujian ketahanan pada `resilience.js`.

- Jalankan `npm test` di folder ini untuk tes integrasi dan ketahanan.
- Jalankan `node spike-simulation.js 8000` di folder ini untuk membandingkan beban baca model leaderboard lama dengan best score pribadi.

Gunakan Firebase Emulator untuk memeriksa autentikasi, validasi, Firestore Rules, retry, dan status UI. Simulasi lokal bukan bukti kapasitas produksi; pengujian beban harus memakai project staging dengan anggaran terpisah.

## Ringkasan laporan

**Tujuan:** Membuat game latihan logika matematika yang mendorong pemain menemukan pasangan angka lewat jalur kosong.  
**Rancangan data:** Satu dokumen best score per UID akun resmi; rekor tamu hanya ada di browser/perangkat setempat.  
**Pengujian manual:** Uji aturan pasangan dan jalur, nyawa, petunjuk/acak ulang, kondisi buntu, rekor tamu lokal, registrasi/login, dan sinkronisasi rekor akun resmi.

Pembagian kerja:

1. **Muh Rizal Taufiq — UI/UX:** layout, desain responsif, aksesibilitas, dan aset tampilan.
2. **Rif'at Mutawalli Ahmad — Gameplay:** aturan pasangan, validasi jalur, skor, level, dan pengujian permainan.
3. **Andi Taufik Qurrohim — Integrasi & laporan:** Firebase Auth/Firestore, security rules, best score per akun, dan dokumentasi.
