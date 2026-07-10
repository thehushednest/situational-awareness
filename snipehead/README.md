# 🎯 SnipeHead

Web app OSINT lokal — cari jejak digital di 3000+ situs lewat antarmuka bersih:
**input & jalankan scan · visualisasi hasil · riwayat & export**.
Ditenagai oleh engine **[Maigret](https://github.com/soxoj/maigret)**.

> ⚖️ Untuk keperluan **edukasi dan yang sah** saja. Anda bertanggung jawab
> mematuhi hukum yang berlaku (GDPR, CCPA, UU PDP, dll). Jangan gunakan untuk
> menguntit atau melanggar privasi.

---

## Fitur

- **3 mode pencarian:**
  - **Username** — satu username.
  - **Bandingkan** — 2–3 username sekaligus, hasil dikelompokkan & diberi warna per orang.
  - **Nama** — masukkan nama asli (mis. `John Doe`); sistem otomatis membuat kandidat
    username (`johndoe`, `john.doe`, `jdoe`, `doejohn`, …) lalu men-scan semuanya.
    Pratinjau kandidat muncul langsung saat mengetik.
- **Scan langsung (live)** — hasil temuan muncul real-time saat Maigret berjalan (via SSE).
- **Opsi lengkap** — top-N situs atau semua 3000+, filter tags, timeout, pencarian rekursif.
- **Visualisasi** — kartu akun (situs, URL, tag) + **peta relasi** radial (SVG, tanpa dependency).
  Mode bandingkan/nama memakai **multi-pusat** (satu hub per username) dengan legenda.
- **Filter kategori/negara** — chip tag yang bisa diklik untuk menyaring kartu + graph sekaligus.
- **Riwayat** — semua scan tersimpan di SQLite lokal (`data/history.db`), bisa dibuka ulang.
- **Export** — JSON, CSV, HTML, **PDF** (dossier rapi).
- Tema gelap/terang, tanpa CDN eksternal.

## Cara tercepat: dobel-klik

Jalankan **`start.bat`** — otomatis memasang dependency (sekali di awal),
menyalakan server, dan membuka browser ke http://127.0.0.1:8000.

---

## Cara menjalankan (Windows / PowerShell)

Butuh **Python 3.10+**.

```powershell
cd C:\Users\sprik\Downloads\maigret-dashboard

# (opsional tapi disarankan) virtual env
python -m venv .venv
.\.venv\Scripts\Activate.ps1

# install dependency (termasuk maigret sendiri)
pip install -r requirements.txt

# jalankan server
python -m uvicorn app:app --port 8000
```

Lalu buka **http://127.0.0.1:8000** di browser.

Indikator di kiri-bawah sidebar akan hijau (`maigret siap`) bila Maigret
terpasang dengan benar. Jika merah, jalankan `pip install maigret`.

---

## Struktur

```
maigret-dashboard/
├── app.py              # backend FastAPI (scan, SSE, history, export)
├── requirements.txt
├── data/history.db     # dibuat otomatis
├── start.bat           # launcher dobel-klik (Windows)
└── static/
    ├── index.html
    ├── style.css
    └── app.js
```

## Catatan mode Nama

Maigret pada dasarnya mesin pencari **username**, bukan nama asli. Mode "Nama"
menjembatani ini dengan membuat kandidat username dari nama, lalu men-scan tiap
kandidat. Semakin banyak kandidat → semakin lama (linear). Untuk nama, mulai dari
"Top situs" dengan angka kecil (mis. 100–300) agar cepat.

## Catatan teknis

- Maigret dipanggil sebagai subprocess: `python -m maigret <user> --json simple ...`
  sehingga selalu memakai versi yang terpasang di environment Anda.
- Hasil otoritatif diambil dari report JSON `simple`; baris `[+]` di stdout
  dipakai untuk umpan live.
- Scan "semua situs" bisa memakan waktu beberapa menit — mulai dari "Top situs" (mis. 500) dulu.
```
