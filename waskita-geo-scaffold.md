# WASKITA-GEO — Situational Awareness GIS Dashboard

> **Spec scaffold untuk AI coding agent.** Dokumen ini adalah blueprint teknis untuk men-*scaffold* proyek dari nol. Prosa dalam Bahasa Indonesia; seluruh identifier, skema, dan perintah dalam English. Codename `WASKITA-GEO` adalah placeholder (turunan dari lini OSINT "Waskita/INTEL") — ganti bila perlu.

---

## 0. Instruksi untuk agent

- Scaffold repo **monorepo** persis seperti struktur di §5. Buat semua folder + file stub (`__init__.py`, `README.md` per modul, `.gitkeep` bila kosong).
- Semua service dijalankan via `docker-compose`. Jangan hardcode secret — pakai `.env` (sediakan `.env.example`).
- **Prioritaskan free-stack** (§3). Komponen berbayar (Apify) diisolasi di satu connector opsional dan dimatikan secara default lewat feature flag.
- Ikuti **security baseline (§10) sebagai non-negotiable** sejak commit pertama — jangan tunggu iterasi berikutnya. Konteks: infra pernah kena cryptojacking via Redis tanpa auth & open-webui terekspos.
- Target infra: on-prem DGX Spark (GB10, 128GB) untuk NLP lokal via Ollama/Qwen + VM PostGIS. Local-first, data sovereignty.
- Bangun mengikuti urutan milestone (§11). Setiap milestone harus jalan end-to-end sebelum lanjut.

---

## 1. Tujuan & lingkup

Membangun dashboard *situational awareness* berbasis GIS yang meng-agregasi, meng-*enrich*, dan meng-*fuse* informasi multi-sumber (berita, sosmed, sensor lingkungan, mobilitas, sumber otoritatif) menjadi **event object tergeokodkan** yang tersaji di peta command-center secara near-real-time.

**Prinsip inti:** nilai sistem bukan menampilkan data mentah, tapi **mengurangi noise** — mengubah ratusan sinyal duplikat menjadi sedikit event yang terverifikasi lintas sumber, dengan *confidence score*.

**Pemisahan kelas sumber (wajib dipertahankan di seluruh pipeline):**
- **Authoritative** (BMKG, BNPB/PetaBencana, 110/112, PLN) → boleh men-*trigger* tindakan.
- **Indicative** (sosmed, Google Trends, berita) → deteksi dini & sentimen, butuh konfirmasi sebelum di-*trigger*.

---

## 2. Arsitektur (4 lapis)

```
[SOURCES] → (1) INGESTION → (2) ENRICHMENT → (3) FUSION → (4) PRESENTATION
                  │               │               │              │
             connectors      NLP/geoparse    correlation      FastAPI
             → Redis Stream   → raw_items DB  → events DB     → MapLibre UI
```

1. **Ingestion** — satu connector per sumber, output ke Redis Streams (message queue). Poller terjadwal + webhook bila tersedia.
2. **Enrichment** — geoparsing, NER, klasifikasi kategori, sentimen, deteksi urgensi. Beban LLM jalan di DGX Spark (Ollama/Qwen). Output → `raw_items`.
3. **Fusion** — korelasi spatio-temporal → gabungkan raw_items jadi `events` dengan confidence score. Ini core value.
4. **Presentation** — FastAPI meng-*serve* GeoJSON/vector-tile + WebSocket ke frontend MapLibre.

---

## 3. Tech stack (opinionated, free-first)

| Layer | Pilihan | Alasan |
|---|---|---|
| Language (backend) | Python 3.12 | ekosistem NLP/scraping |
| API framework | FastAPI + Uvicorn | async, GeoJSON-friendly, WebSocket |
| Message queue | **Redis Streams** | sudah dipakai di infra; **wajib auth + non-public** |
| Database | **PostgreSQL 16 + PostGIS 3.4** | backbone spasial |
| Cache | Redis | reuse instance queue (DB berbeda) |
| NLP/LLM | **Ollama + Qwen** (DGX Spark) | lokal, data tak keluar |
| NER ringan | spaCy / stanza (id) | fallback non-LLM untuk volume tinggi |
| Geocoding | **Nominatim self-hosted (OSM)** | gratis, hindari biaya Google Geocoding |
| Article extraction | **trafilatura** | ekstraksi bersih tanpa parsing manual |
| JS-heavy scraping | Playwright | SPA / infinite scroll |
| Basemap | **MapLibre GL JS + OSM/MapTiler** | open, no vendor lock |
| Heavy layers (opsional) | deck.gl / kepler.gl | volume besar |
| Scheduler | APScheduler (mulai) → Celery beat (skala) | polling terjadwal |
| Frontend framework | React + Vite | ekosistem MapLibre matang |
| Containerization | docker-compose | reuse pola infra Divtik |

---

## 4. Katalog sumber data (tiered)

> Marking: 🟢 gratis & stabil · 🟡 gratis-with-effort · 🔴 berbayar/terisolasi

### Tier 1 — Gratis, legal, stabil
- 🟢 **RSS/Atom media ID** — Detik, Kompas, Antara, CNN Indonesia, Tempo, Republika, Tribun, Liputan6. Prioritaskan kanal *daerah* + *hukum/kriminal*. Temukan endpoint via `robots.txt` + `sitemap.xml` tiap portal.
- 🟢 **Google News RSS** — `https://news.google.com/rss/search?q={QUERY}&hl=id&gl=ID&ceid=ID:id`. Query-based, filter `when:24h`, menyapu semua portal. Pengganti gratis untuk "search berita".
- 🟢 **GDELT 2.0** — event global tergeokodkan, refresh 15 menit, ada GKG (tema/tone/aktor/lokasi). DOC API atau BigQuery public dataset. Backbone layer "event otomatis di peta".
- 🟢 **SearXNG (self-hosted)** — meta-search gratis (Google/Bing/DDG/Brave) via JSON. Pengganti Brave/Serper API yang **sudah tidak free sejak Feb 2026**.

### Tier 2 — Scraping (situs tanpa RSS/API)
- 🟡 **trafilatura + news-sitemap mining** — poll `news-sitemap.xml` → URL baru → trafilatura → artikel bersih. Sopan & efisien.
- 🟡 **requests + selectolax** (statis), **Playwright** (JS-heavy).
- Aturan wajib: hormati `robots.txt`, delay + rotasi UA, hanya konten publik, simpan `source_url` + `fetched_at` untuk audit (kepatuhan UU ITE).

### Tier 3 — Media sosial
- 🟢 **Telegram MTProto** (Telethon/Pyrogram) — channel/grup publik, gratis, sering tercepat untuk isu lokal. **Prioritas sosmed #1.**
- 🟡 **YouTube** — RSS per channel (`/feeds/videos.xml?channel_id=...`) untuk upload baru; `yt-dlp` untuk deteksi live-stream (demo/kerumunan); Data API v3 kuota gratis 10k unit/hari.
- 🟡 **Reddit** — suffix `.json` pada URL, atau RSS.
- 🔴 **X/Twitter, TikTok, Instagram** — jalur gratis andal sudah tiada (snscrape/Nitter/Twint mati). Pakai **Apify actor** (~$0.25–0.45/1k) via connector terisolasi, feature-flagged off by default.

### Tier 4 — Otoritatif (gratis, sudah rapi)
- 🟢 **BMKG** — cuaca, gempa, peringatan dini (XML/JSON).
- 🟢 **PetaBencana.id / InaWARE** — REST API publik, banjir/bencana tergeokodkan.
- 🟢 **NASA FIRMS** — hotspot karhutla near-real-time (VIIRS/MODIS).
- 🟢 **OpenStreetMap / Overpass** — basemap + POI.
- 🟢 **Portal Satu Data / open data pemda** — CSV/JSON.
- 🟡 **ATCS/CCTV, AVL/GPS patroli, PLN outage, 110/112** — integrasi internal (butuh akses; jadikan connector terpisah).

---

## 5. Struktur repo (scaffold ini)

```
waskita-geo/
├── docker-compose.yml
├── .env.example
├── README.md
├── Makefile                      # up, down, seed, lint, test
├── docs/
│   ├── architecture.md
│   ├── data-model.md
│   └── sources.md
├── infra/
│   ├── postgis/
│   │   └── init.sql              # extensions + tables + indexes
│   ├── nominatim/                # self-hosted geocoder
│   ├── searxng/                  # settings.yml
│   ├── nginx/                    # reverse proxy, TLS
│   └── redis/
│       └── redis.conf            # requirepass, bind, protected-mode
├── shared/
│   ├── config.py                 # pydantic-settings, load .env
│   ├── db.py                     # SQLAlchemy + GeoAlchemy2 session
│   ├── queue.py                  # Redis Streams producer/consumer
│   ├── models.py                 # ORM models (§6)
│   └── schemas.py                # pydantic DTOs (RawItem, Event, Alert)
├── ingestion/
│   ├── base.py                   # BaseConnector (§7)
│   ├── scheduler.py              # APScheduler registry
│   └── connectors/
│       ├── rss/
│       ├── google_news/
│       ├── gdelt/
│       ├── searxng/
│       ├── telegram/
│       ├── youtube/
│       ├── bmkg/
│       ├── petabencana/
│       ├── firms/
│       ├── scraper_generic/      # trafilatura + playwright + sitemap
│       └── apify/                # 🔴 opsional, flag off
├── enrichment/
│   ├── pipeline.py               # orkestrasi tahap
│   ├── geoparse.py               # teks → koordinat (Nominatim + gazetteer ID)
│   ├── ner.py                    # spaCy/stanza + fallback LLM
│   ├── classify.py              # kategori insiden (LLM/Qwen)
│   ├── sentiment.py              # sentimen + urgensi
│   └── llm_client.py             # Ollama client (DGX Spark)
├── fusion/
│   ├── engine.py                 # spatio-temporal correlation
│   ├── dedup.py                  # similarity clustering
│   └── confidence.py             # scoring multi-sumber
├── alerting/
│   ├── rules.py                  # rule engine (§9)
│   └── notifier.py               # WhatsApp Cloud API + webhook
├── api/
│   ├── main.py                   # FastAPI app
│   ├── routers/
│   │   ├── events.py             # GET /events (GeoJSON, filter bbox/time/cat)
│   │   ├── sources.py
│   │   ├── analytics.py          # sentimen, volume, top-entities
│   │   └── ws.py                 # WebSocket live feed
│   └── deps.py
└── frontend/
    ├── index.html
    ├── vite.config.ts
    └── src/
        ├── App.tsx
        ├── map/                  # MapLibre + layers (§8)
        ├── panels/               # left (events), right (context), topbar (KRI)
        └── api/                  # client + WS
```

---

## 6. Data model (PostGIS)

DDL sketsa untuk `infra/postgis/init.sql`:

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;      -- similarity dedup

-- registry sumber
CREATE TABLE sources (
  id           SERIAL PRIMARY KEY,
  code         TEXT UNIQUE NOT NULL,          -- 'detik_rss', 'gdelt', 'telegram:@channel'
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL,                 -- 'authoritative' | 'indicative'
  connector    TEXT NOT NULL,                 -- 'rss','gdelt','telegram',...
  config       JSONB DEFAULT '{}',
  enabled      BOOLEAN DEFAULT true
);

-- item mentah hasil ingestion (post-enrichment)
CREATE TABLE raw_items (
  id           BIGSERIAL PRIMARY KEY,
  source_id    INT REFERENCES sources(id),
  external_id  TEXT,                          -- id asli (guid RSS, tweet id, dst)
  title        TEXT,
  body         TEXT,
  url          TEXT,
  published_at TIMESTAMPTZ,
  fetched_at   TIMESTAMPTZ DEFAULT now(),
  geom         GEOMETRY(Point, 4326),         -- hasil geoparse (nullable)
  geo_conf     REAL,                          -- keyakinan geokoding 0..1
  category     TEXT,                          -- lakalantas|banjir|demo|kriminal|...
  sentiment    REAL,                          -- -1..1
  urgency      REAL,                          -- 0..1
  entities     JSONB,                         -- NER output
  raw          JSONB,                         -- payload asli utuh (audit)
  event_id     BIGINT,                        -- FK diisi saat fusion
  UNIQUE (source_id, external_id)
);
CREATE INDEX ON raw_items USING GIST (geom);
CREATE INDEX ON raw_items (published_at);
CREATE INDEX ON raw_items USING GIN (body gin_trgm_ops);

-- event hasil fusion
CREATE TABLE events (
  id           BIGSERIAL PRIMARY KEY,
  category     TEXT NOT NULL,
  title        TEXT,                          -- ringkasan (LLM)
  centroid     GEOMETRY(Point, 4326),
  admin_id     INT,                           -- FK ke admin_boundaries
  first_seen   TIMESTAMPTZ,
  last_seen    TIMESTAMPTZ,
  status       TEXT DEFAULT 'active',         -- active|monitoring|resolved
  source_count INT DEFAULT 1,                 -- jml sumber independen
  confidence   REAL,                          -- 0..1 (§ fusion)
  trend        TEXT,                          -- rising|steady|falling
  updated_at   TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX ON events USING GIST (centroid);
CREATE INDEX ON events (status, category);

-- batas admin utk choropleth (kecamatan/polsek)
CREATE TABLE admin_boundaries (
  id     SERIAL PRIMARY KEY,
  level  TEXT,                                -- 'kecamatan' | 'polsek' | 'polres'
  name   TEXT,
  geom   GEOMETRY(MultiPolygon, 4326)
);
CREATE INDEX ON admin_boundaries USING GIST (geom);

-- alert log
CREATE TABLE alerts (
  id         BIGSERIAL PRIMARY KEY,
  event_id   BIGINT REFERENCES events(id),
  rule_code  TEXT,
  fired_at   TIMESTAMPTZ DEFAULT now(),
  payload    JSONB,
  notified   BOOLEAN DEFAULT false
);
```

---

## 7. Interface connector (contract)

Semua connector mewarisi `BaseConnector` dan menghasilkan `RawItem` DTO. Enrichment & fusion agnostik terhadap sumber.

```python
# ingestion/base.py
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from shared.schemas import RawItem

class BaseConnector(ABC):
    code: str                      # cocok dgn sources.code
    kind: str                      # 'authoritative' | 'indicative'
    poll_interval: int             # detik; 0 = webhook/stream

    @abstractmethod
    async def fetch(self) -> AsyncIterator[RawItem]:
        """Yield item mentah ternormalisasi. TIDAK melakukan enrichment.
        Wajib set: source_code, external_id, title, body, url, published_at, raw.
        geom/category/sentiment DIKOSONGKAN (diisi enrichment)."""
        ...

    async def run(self):
        async for item in self.fetch():
            await queue.produce("ingest.raw", item.model_dump())
```

Setiap connector cukup implementasi `fetch()`. Scheduler (`ingestion/scheduler.py`) meregistrasi semua connector `enabled=true` dan menjalankan sesuai `poll_interval`.

---

## 8. Frontend — layout command center

Tiga zona + top bar:

- **Top bar — KRI cockpit:** jumlah event aktif, event kritis, wilayah eskalasi, cuaca ekstrem aktif. (Selaras pola Cockpit Risiko Polda Jateng.)
- **Peta utama (center, dominan)** — MapLibre, layer toggle:
  - heatmap kepadatan insiden / sentimen negatif
  - cluster marker per kategori (ikon berbeda)
  - choropleth per `admin_boundaries` (skor risiko agregat)
  - layer traffic real-time (Waze/Google overlay)
  - posisi aset bergerak (patroli/BWC) — titik live via WebSocket
  - isochrone/radius respons ("terjangkau ≤10 menit dari sini")
- **Panel kiri — event terprioritaskan** (bukan feed mentah): kartu = kategori, lokasi, waktu, `source_count`, `confidence`, `trend`. Klik → peta zoom + timeline sumber.
- **Panel kanan — konteks & analitik:** sentimen wilayah terpilih, top entitas/isu naik, grafik volume percakapan per jam (deteksi anomali), feed mainstream vs sosmed berdampingan.
- **Time-slider** — replay 6 jam terakhir untuk melihat perkembangan spasial. Mode replay/AAR untuk evaluasi pasca-event.

Endpoint yang mendukung: `GET /events?bbox=&from=&to=&category=&min_confidence=` (GeoJSON), `GET /analytics/*`, `WS /ws` (event & posisi live).

---

## 9. Fusion & alerting

**Dedup** (`fusion/dedup.py`): cluster raw_items dgn similarity judul+isi (pg_trgm / cosine embedding) dalam window spatio-temporal (default radius 5km, window 30 menit). 200 tweet 1 kejadian → 1 event.

**Confidence** (`fusion/confidence.py`): naik seiring jumlah **sumber independen** yang saling konfirmasi, dan bobot lebih tinggi bila ada sumber *authoritative*. Contoh: FIRMS hotspot + keluhan asap di sosmed + laporan BNPB dalam radius 5km/30menit → confidence tinggi.

**Alert rules** (`alerting/rules.py`, deklaratif):
```yaml
- code: CROWD_SURGE
  when: category == 'kerumunan' AND count_items >= 3
        AND radius_km <= 1 AND window_min <= 15
  action: notify_wa(target='piket', priority='high')
- code: FLOOD_CONFIRMED
  when: category == 'banjir' AND has_authoritative_source
  action: notify_wa(target='piket'); set_status('active')
```
Notifier → WhatsApp Cloud API (nyambung workflow approval yang sedang dibangun) + webhook generik.

---

## 10. Security baseline (NON-NEGOTIABLE)

> Konteks: infra pernah kena cryptojacking via Redis tanpa auth + open-webui terekspos. Terapkan sejak commit pertama.

- **Redis:** `requirepass` wajib, `bind 127.0.0.1` / jaringan internal docker saja, `protected-mode yes`, **jangan** expose port ke publik.
- **PostGIS:** tidak ter-expose keluar; akses via jaringan internal; user aplikasi least-privilege (bukan superuser).
- **Semua service internal** di belakang docker network privat; hanya `nginx` (TLS) yang publik.
- **Secrets** hanya via `.env` / secret manager — nol kredensial di repo. Sediakan `.env.example` tanpa nilai asli.
- **Ollama endpoint** (DGX Spark) tidak boleh terbuka ke internet — bind internal + auth proxy.
- **Ingestion egress:** allowlist domain sumber; log semua fetch.
- Tambahkan `docs/threat-model.md` + healthcheck yang mem-flag port terbuka tak semestinya.

---

## 11. Milestone (urutan build)

1. **M0 — Scaffold & infra.** Struktur repo, docker-compose (Postgres/PostGIS + Redis ber-auth + FastAPI hello), `.env.example`, security baseline. *Definition of done:* `make up` menyalakan semua service, tidak ada port sensitif ter-expose.
2. **M1 — Ingestion Tier 1.** Connector `rss`, `google_news`, `gdelt` → Redis Stream → `raw_items` (tanpa enrichment). DoD: item Detik & GDELT masuk DB.
3. **M2 — Enrichment.** Geoparse (Nominatim) + kategori (Qwen/Ollama) + sentimen. DoD: `raw_items` punya `geom` & `category` terisi.
4. **M3 — Fusion + peta minimal.** Dedup + events + `GET /events` GeoJSON + MapLibre menampilkan cluster. DoD: 1 kejadian tampil sebagai 1 event, bukan 50 titik.
5. **M4 — Sumber otoritatif & sosmed gratis.** BMKG, PetaBencana, FIRMS, Telegram, YouTube.
6. **M5 — Panel & analitik.** Panel kiri/kanan, KRI top bar, time-slider.
7. **M6 — Alerting.** Rule engine + WhatsApp notifier.
8. **M7 — Sumber terisolasi & polish.** Apify (X/TikTok/IG) opsional, mode replay/AAR, hardening pass.

---

## 12. Env & config (`.env.example`)

```dotenv
# Database
POSTGRES_HOST=postgis
POSTGRES_DB=waskita_geo
POSTGRES_USER=app
POSTGRES_PASSWORD=changeme
# Redis (WAJIB password)
REDIS_URL=redis://:changeme@redis:6379/0
# LLM (DGX Spark, internal)
OLLAMA_BASE_URL=http://dgx-spark:11434
OLLAMA_MODEL=qwen2.5
# Geocoder
NOMINATIM_URL=http://nominatim:8080
# SearXNG
SEARXNG_URL=http://searxng:8080
# Sources
GDELT_ENABLED=true
TELEGRAM_API_ID=
TELEGRAM_API_HASH=
YOUTUBE_API_KEY=
# Paid/isolated (default OFF)
APIFY_ENABLED=false
APIFY_TOKEN=
# Alerting
WA_CLOUD_TOKEN=
WA_PHONE_ID=
```

---

## Catatan akhir untuk agent

- Deduplikasi lintas sumber adalah fitur inti, bukan opsional — RSS media + Google News RSS + GDELT akan sering memuat kejadian yang sama.
- Verifikasi multi-sumber (confidence) wajib sebelum sinyal *indicative* di-*trigger* jadi alert; tanpa itu dashboard jadi amplifier hoaks.
- Utamakan free-stack; setiap komponen berbayar harus di-flag dan bisa dimatikan tanpa mematahkan pipeline.
