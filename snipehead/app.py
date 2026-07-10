"""
SnipeHead — local functional web app (powered by the Maigret engine) for OSINT
username search over 3000+ sites, with live scans, result visualization, history
and exports.

Modes:
  * username  — satu username
  * compare   — 2-3 username sekaligus (dibandingkan)
  * name      — nama asli -> dibuat kandidat username otomatis, lalu discan

For educational and lawful use only. You are responsible for complying with all
applicable laws (GDPR, CCPA, UU PDP, etc.) in your jurisdiction.

Run:  python -m uvicorn app:app --port 8000
Open: http://127.0.0.1:8000
"""

import asyncio
import csv
import io
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    Response,
    StreamingResponse,
)
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)
DB_PATH = DATA_DIR / "history.db"

ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
FOUND_RE = re.compile(r"^\[\+\]\s*(?P<site>[^:]+):\s*(?P<url>https?://\S+)")

MAX_COMPARE = 3
MAX_NAME_CANDIDATES = 8

# scans[id] = {status, query, mode, usernames, started, events, found_live, found, result, error}
scans: dict[str, dict] = {}

app = FastAPI(title="SnipeHead")


# --------------------------------------------------------------------------- #
#  Database
# --------------------------------------------------------------------------- #
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS scans (
                id           TEXT PRIMARY KEY,
                username     TEXT NOT NULL,
                mode         TEXT,
                created_at   REAL,
                duration     REAL,
                found_count  INTEGER,
                result_json  TEXT
            )
            """
        )
        conn.commit()


init_db()


def save_history(scan_id: str, rec: dict):
    with db() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO scans VALUES (?,?,?,?,?,?,?)",
            (
                scan_id,
                rec["result"].get("label", rec["query"]),
                rec["search_mode"],
                rec["started"],
                rec.get("duration", 0),
                len(rec.get("found", [])),
                json.dumps(rec.get("result", {})),
            ),
        )
        conn.commit()


# --------------------------------------------------------------------------- #
#  Username derivation
# --------------------------------------------------------------------------- #
def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def generate_name_candidates(name: str) -> list[str]:
    """Turn a real name into plausible username candidates."""
    parts = [_slug(p) for p in re.split(r"\s+", name.strip()) if _slug(p)]
    if not parts:
        return []
    if len(parts) == 1:
        p = parts[0]
        cands = [p, p + "1", p + "_"]
    else:
        first, last = parts[0], parts[-1]
        cands = [
            first + last,
            first + "." + last,
            first + "_" + last,
            first[0] + last,
            first + last[0],
            last + first,
            first,
            ".".join(parts),
        ]
    seen, out = set(), []
    for c in cands:
        if c and c not in seen:
            seen.add(c)
            out.append(c)
    return out[:MAX_NAME_CANDIDATES]


def derive_usernames(mode: str, query: str) -> tuple[list[str], str]:
    """Return (usernames, human_label)."""
    q = query.strip()
    if mode == "compare":
        users = [u for u in re.split(r"[,\s]+", q) if u]
        users = list(dict.fromkeys(users))[:MAX_COMPARE]
        return users, " vs ".join(users)
    if mode == "name":
        users = generate_name_candidates(q)
        return users, q
    return [q] if q else [], q


# --------------------------------------------------------------------------- #
#  Maigret runner
# --------------------------------------------------------------------------- #
def strip_ansi(text: str) -> str:
    return ANSI_RE.sub("", text)


def parse_reports(outdir: Path) -> list[dict]:
    """Parse ALL maigret `--json simple` reports, tagging each hit with source."""
    found = []
    for fp in sorted(outdir.glob("*simple*.json")) or sorted(outdir.glob("*.json")):
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(raw, dict):
            continue
        for site_name, entry in raw.items():
            if not isinstance(entry, dict):
                continue
            status = entry.get("status") or {}
            state = str(status.get("status", "")).lower()
            if state and state != "claimed":
                continue
            url = entry.get("url_user") or status.get("url") or entry.get("url") or ""
            if not url:
                continue
            tags = status.get("tags") or (entry.get("site") or {}).get("tags") or []
            ids = status.get("ids") or {}
            found.append(
                {
                    "site": site_name,
                    "url": url,
                    "source": entry.get("username", ""),
                    "tags": [str(t) for t in tags],
                    "ids": {str(k): str(v) for k, v in ids.items()},
                    "rank": entry.get("rank"),
                }
            )
    found.sort(key=lambda x: (x["source"], x["site"].lower()))
    return found


async def run_scan(scan_id: str, req: "ScanRequest", usernames: list[str], label: str):
    rec = scans[scan_id]
    outdir = Path(tempfile.mkdtemp(prefix="maigret_"))
    cmd = [
        sys.executable, "-m", "maigret",
        *usernames,
        "--json", "simple",
        "--folderoutput", str(outdir),
        "--no-progressbar", "--no-color", "--no-autoupdate",
        "--timeout", str(req.timeout),
    ]
    if req.mode == "all":
        cmd.append("-a")
    else:
        cmd += ["--top-sites", str(req.top_sites)]
    if req.tags.strip():
        cmd += ["--tags", req.tags.strip()]
    if not req.recursive:
        cmd.append("--no-recursion")

    rec["events"].append({"type": "log", "line": "target: " + ", ".join(usernames)})
    rec["events"].append({"type": "log", "line": "$ maigret " + " ".join(cmd[3:])})

    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8")
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT, env=env,
        )
    except FileNotFoundError:
        rec["status"] = "error"
        rec["error"] = "Python/maigret tidak ditemukan."
        rec["events"].append({"type": "error", "message": rec["error"]})
        return

    assert proc.stdout is not None
    async for raw_line in proc.stdout:
        line = strip_ansi(raw_line.decode("utf-8", "replace")).rstrip("\n")
        if not line.strip():
            continue
        m = FOUND_RE.match(line.strip())
        if m:
            item = {"site": m.group("site").strip(), "url": m.group("url").strip()}
            rec["found_live"].append(item)
            rec["events"].append({"type": "found", "site": item["site"],
                                  "url": item["url"], "count": len(rec["found_live"])})
        else:
            rec["events"].append({"type": "log", "line": line})

    await proc.wait()

    found = parse_reports(outdir)
    if not found and rec["found_live"]:
        found = [{"site": i["site"], "url": i["url"], "source": usernames[0] if usernames else "",
                  "tags": [], "ids": {}} for i in rec["found_live"]]

    duration = round(time.time() - rec["started"], 1)
    per_source = {}
    for f in found:
        per_source[f["source"]] = per_source.get(f["source"], 0) + 1
    result = {
        "label": label,
        "mode": req.mode,
        "search_mode": req.search_mode,
        "usernames": usernames,
        "sources": usernames,
        "per_source": per_source,
        "found": found,
        "found_count": len(found),
        "duration": duration,
        "sites_scope": ("all" if req.mode == "all" else req.top_sites),
        "started": rec["started"],
    }
    rec["found"] = found
    rec["result"] = result
    rec["duration"] = duration
    rec["status"] = "done"
    rec["events"].append({"type": "done", "result": result})
    save_history(scan_id, rec)


# --------------------------------------------------------------------------- #
#  API
# --------------------------------------------------------------------------- #
class ScanRequest(BaseModel):
    query: str
    search_mode: str = "username"   # username | compare | name
    mode: str = "top"               # top | all  (site scope)
    top_sites: int = 500
    tags: str = ""
    timeout: int = 30
    recursive: bool = True


@app.get("/api/health")
async def health():
    try:
        proc = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "maigret", "--version",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
        )
        out, _ = await proc.communicate()
        return {"maigret": proc.returncode == 0,
                "version": strip_ansi(out.decode("utf-8", "replace")).strip()}
    except Exception as e:
        return {"maigret": False, "version": str(e)}


@app.post("/api/preview")
async def preview(req: ScanRequest):
    """Preview which usernames will be scanned (for name/compare mode UI)."""
    users, label = derive_usernames(req.search_mode, req.query)
    return {"usernames": users, "label": label, "count": len(users)}


@app.post("/api/scan")
async def start_scan(req: ScanRequest):
    users, label = derive_usernames(req.search_mode, req.query)
    if not users:
        return JSONResponse({"error": "input kosong / tidak valid"}, status_code=400)
    scan_id = uuid.uuid4().hex[:12]
    scans[scan_id] = {
        "status": "running", "query": req.query.strip(),
        "search_mode": req.search_mode, "usernames": users,
        "started": time.time(), "events": [], "found_live": [],
        "found": [], "result": None, "error": None,
    }
    asyncio.create_task(run_scan(scan_id, req, users, label))
    return {"scan_id": scan_id, "usernames": users, "label": label}


@app.get("/api/scan/{scan_id}/events")
async def scan_events(scan_id: str, request: Request):
    if scan_id not in scans:
        return JSONResponse({"error": "not found"}, status_code=404)

    async def gen():
        i = 0
        yield "retry: 3000\n\n"
        while True:
            if await request.is_disconnected():
                break
            rec = scans.get(scan_id)
            if rec is None:
                break
            evs = rec["events"]
            while i < len(evs):
                yield f"data: {json.dumps(evs[i], ensure_ascii=False)}\n\n"
                i += 1
            if rec["status"] in ("done", "error"):
                break
            await asyncio.sleep(0.25)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/scan/{scan_id}")
async def scan_state(scan_id: str):
    rec = scans.get(scan_id)
    if not rec:
        return JSONResponse({"error": "not found"}, status_code=404)
    return {"status": rec["status"], "result": rec["result"], "error": rec["error"]}


@app.get("/api/history")
async def history():
    with db() as conn:
        rows = conn.execute(
            "SELECT id, username, mode, created_at, duration, found_count "
            "FROM scans ORDER BY created_at DESC LIMIT 200"
        ).fetchall()
    return [dict(r) for r in rows]


@app.get("/api/history/{scan_id}")
async def history_item(scan_id: str):
    with db() as conn:
        row = conn.execute("SELECT * FROM scans WHERE id=?", (scan_id,)).fetchone()
    if not row:
        return JSONResponse({"error": "not found"}, status_code=404)
    d = dict(row)
    d["result"] = json.loads(d.pop("result_json") or "{}")
    return d


@app.delete("/api/history/{scan_id}")
async def history_delete(scan_id: str):
    with db() as conn:
        conn.execute("DELETE FROM scans WHERE id=?", (scan_id,))
        conn.commit()
    return {"ok": True}


def _load_result(scan_id: str) -> dict | None:
    rec = scans.get(scan_id)
    if rec and rec.get("result"):
        return rec["result"]
    with db() as conn:
        row = conn.execute("SELECT result_json FROM scans WHERE id=?", (scan_id,)).fetchone()
    return json.loads(row["result_json"] or "{}") if row else None


def _latin(s) -> str:
    return str(s).encode("latin-1", "replace").decode("latin-1")


def build_pdf(result: dict) -> bytes:
    from fpdf import FPDF
    from fpdf.enums import XPos, YPos

    pdf = FPDF()
    pdf.set_auto_page_break(True, margin=16)
    pdf.add_page()
    sources = result.get("sources") or [result.get("label", "")]
    found = result.get("found", [])

    def block(text, size, style="", color=(20, 24, 32), h=6, wrap="WORD"):
        pdf.set_x(pdf.l_margin)
        pdf.set_font("Helvetica", style, size)
        pdf.set_text_color(*color)
        pdf.multi_cell(0, h, _latin(text), new_x=XPos.LMARGIN, new_y=YPos.NEXT, wrapmode=wrap)

    block("SnipeHead Dossier", 22, "B", (15, 20, 28), 11)
    block("Target: " + result.get("label", ", ".join(map(str, sources))), 13, "B", (13, 148, 136), 8, wrap="CHAR")
    scope = "semua situs (3000+)" if result.get("sites_scope") == "all" else f"top {result.get('sites_scope')} situs"
    block(f"{result.get('found_count',0)} akun ditemukan  -  {scope}  -  {result.get('duration')}s", 10, "", (120, 120, 120))
    pdf.ln(2)
    pdf.set_draw_color(220, 224, 230)
    pdf.line(pdf.l_margin, pdf.get_y(), pdf.w - pdf.r_margin, pdf.get_y())
    pdf.ln(4)

    multi = len(sources) > 1
    for f in found:
        head = f["site"] + (f"   [{f['source']}]" if multi and f.get("source") else "")
        block(head, 11, "B", (20, 24, 32), 6, wrap="CHAR")
        block(f["url"], 9, "", (40, 90, 170), 5, wrap="CHAR")
        if f.get("tags"):
            block("tags: " + ", ".join(f["tags"]), 8, "I", (130, 130, 130), 5, wrap="CHAR")
        pdf.ln(2.5)

    block("Dihasilkan oleh SnipeHead - untuk keperluan yang sah & edukasi.", 8, "I", (160, 160, 160))
    return bytes(pdf.output())


@app.get("/api/export/{scan_id}")
async def export(scan_id: str, format: str = "json"):
    result = _load_result(scan_id)
    if not result:
        return JSONResponse({"error": "not found"}, status_code=404)
    label = _slug(result.get("label", "user")) or "user"
    found = result.get("found", [])

    if format == "json":
        return Response(json.dumps(result, ensure_ascii=False, indent=2),
                        media_type="application/json",
                        headers={"Content-Disposition": f'attachment; filename="snipehead_{label}.json"'})

    if format == "csv":
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["source", "site", "url", "tags", "ids"])
        for f in found:
            w.writerow([f.get("source", ""), f["site"], f["url"],
                        ", ".join(f.get("tags", [])),
                        "; ".join(f"{k}={v}" for k, v in f.get("ids", {}).items())])
        return Response(buf.getvalue(), media_type="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="snipehead_{label}.csv"'})

    if format == "html":
        rows = "\n".join(
            f'<tr><td>{f.get("source","")}</td><td>{f["site"]}</td>'
            f'<td><a href="{f["url"]}" target="_blank" rel="noopener">{f["url"]}</a></td>'
            f'<td>{", ".join(f.get("tags", []))}</td></tr>' for f in found)
        html = f"""<!doctype html><meta charset="utf-8">
<title>SnipeHead report - {label}</title>
<style>body{{font:15px/1.5 system-ui;margin:40px;color:#111}}
h1{{font-weight:700}}table{{border-collapse:collapse;width:100%}}
td,th{{border-bottom:1px solid #ddd;padding:8px 10px;text-align:left;font-size:14px}}
a{{color:#0a7}}small{{color:#666}}</style>
<h1>Dossier: {result.get('label','')}</h1>
<p><small>{len(found)} akun ditemukan &middot; durasi {result.get('duration')}s</small></p>
<table><tr><th>Sumber</th><th>Situs</th><th>URL</th><th>Tags</th></tr>{rows}</table>"""
        return Response(html, media_type="text/html",
                        headers={"Content-Disposition": f'attachment; filename="snipehead_{label}.html"'})

    if format == "pdf":
        try:
            data = build_pdf(result)
        except Exception as e:
            return JSONResponse({"error": f"gagal membuat PDF: {e}"}, status_code=500)
        return Response(data, media_type="application/pdf",
                        headers={"Content-Disposition": f'attachment; filename="snipehead_{label}.pdf"'})

    return JSONResponse({"error": "format tidak dikenal"}, status_code=400)


# --------------------------------------------------------------------------- #
#  Frontend
# --------------------------------------------------------------------------- #
@app.get("/", response_class=HTMLResponse)
async def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
