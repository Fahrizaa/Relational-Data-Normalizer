# **Relational Data Normalizer AI**

> **Platform Perancangan & Otomatisasi Normalisasi Basis Data Relasional (UNF, 1NF, 2NF, 3NF, BCNF), Deteksi Anomali, Visualisasi ERD Berlabel Kardinalitas, dan SQL Multi-Dialek (100% Client-Side).**

## **Ringkasan Proyek**

**Relational Data Normalizer AI** membantu mahasiswa, dosen, serta analis basis data mentransformasikan data mentah (dari **foto nota/slip gaji/PDF** menggunakan Google Gemini AI, maupun **impor CSV/TSV, paste Excel, atau tabel manual tanpa API key**) menjadi skema basis data ternormalisasi lengkap beserta bukti matematis, diagram ERD, dan kueri SQL siap dijalankan.

Proyek ini berjalan **100% di sisi klien (*Client-Side Architecture*)** tanpa backend dan tanpa *build step*, sehingga siap langsung di-deploy di GitHub Pages maupun dibuka langsung secara lokal.

## **Fitur Utama**

* **Input Multi-Sumber (Online AI & Offline Tanpa API Key):**
  * **Analisis Multimodal AI (Gemini):** Mengekstrak kolom, data sampel, dan aturan bisnis dari foto nota, slip gaji, DFD, atau Kamus Data (`JPG`, `PNG`, `WEBP`, `PDF`), dilengkapi **kompresi gambar otomatis di browser**, **pemilih model dinamis** (Otomatis Flash Terbaru, Otomatis Pro Terbaru, atau pilih langsung model aktif akun Anda via `/v1beta/models`), *auto-fallback* saat *timeout*/kuota penuh, dan **panel diagnostik error konkret**.
  * **Impor CSV / TSV / Paste dari Excel & Google Sheets:** Berjalan 100% lokal tanpa API key, lengkap dengan **Auto-Detect Functional Dependencies (FD)** berbasis pola data.
  * **Editor Tabel Mentah Lengkap:** Tambah/hapus baris, form *inline* tambah kolom, hapus/rename kolom dengan modal konfirmasi di dalam halaman, edit sel langsung, plus **4 Studi Kasus Demo** (*Nota Retail*, *Slip Gaji*, *KRS & Nilai Mahasiswa*, dan *Kasus Pelanggaran BCNF*).
* **UNF Nyata & Atomisasi 1NF Otomatis:**
  * Menampilkan pengelompokan **Atribut Header** vs **Repeating Group** pada UNF.
  * Mendeteksi otomatis sel multi-nilai (mis. `"Kopi Susu; Roti Bakar"`) dan menyediakan tombol **Atomisasi ke 1NF**.
* **Engine Normalisasi Deterministik (2NF, 3NF, BCNF):**
  * Berbasis algoritma **Attribute Closure ($X^+$)**, **Candidate Key Finder**, **Minimal Cover**, dan validasi Primary Key terhadap keunikan data aktual & FD.
  * Setiap perubahan PK, FD, atau nama kolom dijamin langsung tersinkronisasi secara matematis pada hasil 2NF, 3NF, dan BCNF.
  * **Bukti Langkah & Verifikasi Akademis:** Menampilkan alasan pemecahan *Partial Dependency* (2NF) & *Transitive Dependency* (3NF), evaluasi **BCNF**, serta verifikasi **Lossless Join (Algoritma Chase)** dan **Dependency Preservation**.
  * **Deteksi Anomali Edukatif:** Menampilkan contoh konkret *Redundansi*, *Update Anomaly*, *Insert Anomaly*, dan *Delete Anomaly* dari data pengguna sendiri.
  * **Toggle Status Kunci:** Mode **Akademis (`PK+FK`)** untuk tabel asosiatif atau mode **Ringkas (`FK` saja)**.
* **Visualisasi ERD Otomatis & Anti-Tabrakan (Mermaid.js):**
  * Merender diagram relasi entitas (`erDiagram`) dengan simbol Crow's Foot sekaligus **label status relasi eksplisit (`1:N`, `1:1`)** serta tabel ringkasan kardinalitas & deteksi jembatan **`M:N`**.
  * Dilengkapi *post-render 2D SVG collision resolver* agar label status relasi tidak saling menabrak pada skema kompleks, pilihan arah layout (**Atas ke Bawah `TB`** / **Kiri ke Kanan `LR`**), serta ekspor **SVG**, **PNG (2x)**, dan salin kode **Mermaid**.
* **Ekspor Lengkap & SQL Multi-Dialek:**
  * Inferensi tipe data pintar dari nilai aktual (`DATE` ketat `YYYY-MM-DD`, `DECIMAL`, `INT`/`BIGINT`, `VARCHAR` adaptif).
  * Pilihan dialek **MySQL / MariaDB**, **PostgreSQL**, dan **SQLite 3** dengan opsi menyertakan **`INSERT INTO`** yang sudah diurutkan secara topologis (master → anak).
  * Ekspor **`.sql`**, **`.dbml`** (siap tempel ke *dbdiagram.io*), **Laporan `.md`**, **Cetak / Simpan PDF** (`@media print`), serta **Simpan/Muat Proyek (`.json` & auto-save `localStorage`)**.

## **Arsitektur Modular**

```text
Relational-Data-Normalizer/
├── index.html                  # Struktur UI 6 tahap, panel API Key & modal in-page
├── style.css                   # Desain Editorial Teknis Hangat responsif + @media print
├── script.js                   # UI Controller, SVG collision fixer & Event Orchestrator
├── js/
│   ├── state.js                # State global, 4 dataset demo, persistensi sesi
│   ├── data-io.js              # Parser CSV/TSV, atomisasi 1NF, UNF grouping, local FD discovery
│   ├── normalization-engine.js # Closure, Candidate Keys, Minimal Cover, 2NF/3NF/BCNF, Chase, Anomali
│   ├── exporters.js            # Inferensi tipe data, SQL multi-dialek, ERD + collision resolver, DBML, Markdown
│   └── gemini-client.js        # Integrasi Gemini API (BYOK), kompresi gambar, dynamic model selector & error diagnostics
└── tests/
    └── engine.test.js          # Automated unit tests (19 test via Node.js native test runner)
```

## **Menjalankan di Lokal & Pengujian Otomatis**

```bash
# 1. Kloning repositori
git clone https://github.com/Fahrizaa/Relational-Data-Normalizer.git
cd Relational-Data-Normalizer

# 2. Jalankan automated unit tests (memerlukan Node.js 18+)
node --test tests/engine.test.js

# 3. Buka aplikasi di browser (via Live Server atau buka index.html langsung)
start index.html   # Windows
open index.html    # macOS
xdg-open index.html # Linux
```

## **Privasi & Keamanan API Key (BYOK)**

API Key Google Gemini bersifat **opsional** (hanya dibutuhkan untuk analisis gambar/PDF dan penerjemahan narasi AI). Kunci hanya disimpan di `localStorage` peramban lokal Anda dan dikirim langsung ke endpoint resmi Google (`generativelanguage.googleapis.com`) via HTTPS tanpa server perantara.
