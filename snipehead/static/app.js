/* ============================================================= *
 *  SnipeHead — frontend logic
 * ============================================================= */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

const state = {
  searchMode: "username",   // username | compare | name
  scope: "top",             // top | all
  scanId: null,
  timer: null,
  result: null,
  activeTags: new Set(),
  textFilter: "",
};

const MODE_UI = {
  username: { label: "Username target", icon: "@", ph: "mis. soxoj", hint: "Satu username, tanpa spasi." },
  compare:  { label: "Beberapa username", icon: "⇌", ph: "soxoj, johndoe, alice", hint: "Pisahkan dengan koma — maksimal 3." },
  name:     { label: "Nama asli", icon: "✎", ph: "mis. John Doe", hint: "Sistem membuat kandidat username otomatis." },
};

/* ---------- color helpers ---------- */
function hueFor(name) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function chipColor(name) { return `hsl(${hueFor(name)} 70% 62%)`; }
const SOURCE_COLORS = ["#35e0c8", "#38bdf8", "#f0883e"];
function sourceColor(sources, src) { const i = sources.indexOf(src); return i < 0 ? "#888" : SOURCE_COLORS[i % SOURCE_COLORS.length]; }

/* ---------- nav ---------- */
$$(".nav-item").forEach(btn => btn.onclick = () => showView(btn.dataset.view));
function showView(name) {
  $$(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  $$(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + name));
  if (name === "history") loadHistory();
}

/* ---------- theme ---------- */
$("#theme-toggle").onclick = () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  try { localStorage.setItem("maigret-theme", root.dataset.theme); } catch {}
  if (state.result) applyFilters();
};
try { const s = localStorage.getItem("maigret-theme"); if (s) document.documentElement.dataset.theme = s; } catch {}

/* ---------- health ---------- */
async function checkHealth() {
  const el = $("#health"), txt = $(".health-txt", el);
  try {
    const r = await (await fetch("/api/health")).json();
    if (r.maigret) { el.className = "health ok"; txt.textContent = (r.version || "engine siap").split("\n")[0].slice(0, 22); }
    else { el.className = "health bad"; txt.textContent = "engine tidak terpasang"; }
  } catch { el.className = "health bad"; txt.textContent = "server tidak merespons"; }
}
checkHealth();

/* ---------- form: search mode ---------- */
$("#search-seg").onclick = e => {
  const b = e.target.closest(".seg-btn"); if (!b) return;
  $$("#search-seg .seg-btn").forEach(x => x.classList.remove("active"));
  b.classList.add("active");
  state.searchMode = b.dataset.smode;
  const ui = MODE_UI[state.searchMode];
  $("#q-label").textContent = ui.label;
  $("#q-icon").textContent = ui.icon;
  $("#query").placeholder = ui.ph;
  $("#q-hint").textContent = ui.hint;
  previewCandidates();
};

/* ---------- form: scope ---------- */
$("#mode-seg").onclick = e => {
  const b = e.target.closest(".seg-btn"); if (!b) return;
  $$("#mode-seg .seg-btn").forEach(x => x.classList.remove("active"));
  b.classList.add("active");
  state.scope = b.dataset.mode;
  $("#topfield").style.opacity = state.scope === "all" ? ".4" : "1";
  $("#top_sites").disabled = state.scope === "all";
};
$("#top_sites").oninput = e => ($("#topval").textContent = e.target.value);
$("#timeout").oninput = e => ($("#toval").textContent = e.target.value);
$("#live-log-toggle").onclick = () => { const l = $("#live-log"); l.hidden = !l.hidden; };

/* ---------- candidate preview (name / compare) ---------- */
let previewTimer = null;
$("#query").addEventListener("input", () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(previewCandidates, 250);
});
async function previewCandidates() {
  const box = $("#cand");
  const q = $("#query").value.trim();
  if (state.searchMode === "username" || !q) { box.hidden = true; box.innerHTML = ""; return; }
  try {
    const r = await (await fetch("/api/preview", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: q, search_mode: state.searchMode }),
    })).json();
    if (!r.usernames || !r.usernames.length) { box.hidden = true; return; }
    const verb = state.searchMode === "name" ? "Kandidat username yang akan discan" : "Username yang akan discan";
    box.innerHTML = `<span class="cand-lbl">${verb}:</span>` +
      r.usernames.map(u => `<span class="cand-chip">@${escapeHtml(u)}</span>`).join("");
    box.hidden = false;
  } catch { box.hidden = true; }
}

/* ---------- run scan ---------- */
$("#scan-form").onsubmit = async e => {
  e.preventDefault();
  const query = $("#query").value.trim();
  if (!query) return;

  const payload = {
    query, search_mode: state.searchMode, mode: state.scope,
    top_sites: +$("#top_sites").value, tags: $("#tags").value,
    timeout: +$("#timeout").value, recursive: $("#recursive").checked,
  };

  $("#run-btn").disabled = true;
  resetLive();
  $("#live").hidden = false;
  $("#live-label").textContent = "Menjalankan pemindaian…";

  let res;
  try {
    res = await (await fetch("/api/scan", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })).json();
  } catch { fail("Gagal menghubungi server."); return; }
  if (res.error) { fail("Error: " + res.error); return; }

  if (res.usernames && res.usernames.length > 1)
    $("#live-label").textContent = `Memindai ${res.usernames.length} username…`;

  state.scanId = res.scan_id;
  const start = Date.now();
  state.timer = setInterval(() => $("#live-time").textContent = ((Date.now() - start) / 1000).toFixed(1), 100);
  streamEvents(res.scan_id);

  function fail(msg) { $("#live-label").textContent = msg; $("#run-btn").disabled = false; }
};

function resetLive() {
  $("#live-feed").innerHTML = ""; $("#live-log").textContent = "";
  $("#live-log").hidden = true; $("#live-found").textContent = "0";
  $("#live-time").textContent = "0.0"; $("#spinner").classList.remove("done");
}
function streamEvents(id) {
  const es = new EventSource(`/api/scan/${id}/events`);
  es.onmessage = ev => {
    let d; try { d = JSON.parse(ev.data); } catch { return; }
    if (d.type === "found") addFeedItem(d);
    else if (d.type === "log") appendLog(d.line);
    else if (d.type === "done") { finishScan(d.result); es.close(); }
    else if (d.type === "error") { failScan(d.message); es.close(); }
  };
}
function addFeedItem(d) {
  $("#live-found").textContent = d.count;
  const el = document.createElement("div");
  el.className = "feed-item";
  el.innerHTML = `<div class="feed-mono" style="background:${chipColor(d.site)}">${d.site[0].toUpperCase()}</div>
    <div class="feed-txt"><div class="feed-site">${escapeHtml(d.site)}</div>
    <div class="feed-url">${escapeHtml(d.url)}</div></div>`;
  $("#live-feed").prepend(el);
}
function appendLog(line) { const l = $("#live-log"); l.textContent += line + "\n"; l.scrollTop = l.scrollHeight; }

function finishScan(result) {
  clearInterval(state.timer);
  $("#spinner").classList.add("done");
  $("#live-label").textContent = `Selesai — ${result.found_count} akun ditemukan`;
  $("#run-btn").disabled = false;
  renderResult(result);
  showView("results");
}
function failScan(msg) {
  clearInterval(state.timer); $("#spinner").classList.add("done");
  $("#live-label").textContent = "Gagal: " + msg; $("#run-btn").disabled = false;
}

/* ---------- render result ---------- */
function renderResult(result) {
  state.result = result;
  state.activeTags = new Set();
  state.textFilter = "";
  $("#filter").value = "";
  $("#res-empty").hidden = true;
  $("#res-body").hidden = false;

  const sources = result.sources || [];
  $("#res-title").textContent = result.label || (sources[0] || "Hasil");
  const scope = result.sites_scope === "all" ? "semua situs (3000+)" : `top ${result.sites_scope} situs`;
  const srcTxt = sources.length > 1 ? `${sources.length} username` : "";
  $("#res-sub").textContent = [`${result.found_count} akun`, srcTxt, scope, `${result.duration}s`].filter(Boolean).join(" · ");

  const found = result.found || [];
  const tagSet = new Set(); found.forEach(f => (f.tags || []).forEach(t => tagSet.add(t)));

  $("#stats").innerHTML = statTiles([
    [found.length, "Akun Ditemukan"],
    [result.sites_scope === "all" ? "3000+" : result.sites_scope, "Situs Dicek"],
    [sources.length > 1 ? sources.length : tagSet.size, sources.length > 1 ? "Username" : "Kategori"],
    [result.duration + "s", "Durasi"],
  ]);

  // exports
  $("#exports").hidden = found.length === 0;
  const id = state.scanId || result._id;
  ["json", "csv", "html", "pdf"].forEach(fmt => {
    const a = $("#exp-" + fmt);
    a.href = `/api/export/${id}?format=${fmt}`;
    a.setAttribute("download", "");
  });

  // tag filter chips
  renderTagChips([...tagSet].sort());
  applyFilters();
}

function statTiles(items) {
  return items.map(([v, l]) => `<div class="stat"><div class="stat-val">${v}</div><div class="stat-lbl">${l}</div></div>`).join("");
}

function renderTagChips(tags) {
  const bar = $("#chips-bar"), box = $("#tag-chips");
  if (!tags.length) { bar.hidden = true; return; }
  bar.hidden = false;
  box.innerHTML = tags.map(t => `<button class="chip" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join("");
  $$(".chip", box).forEach(c => c.onclick = () => {
    const t = c.dataset.tag;
    if (state.activeTags.has(t)) state.activeTags.delete(t); else state.activeTags.add(t);
    c.classList.toggle("active", state.activeTags.has(t));
    applyFilters();
  });
}

$("#filter").oninput = e => { state.textFilter = e.target.value.toLowerCase(); applyFilters(); };

function visibleFound() {
  const found = state.result?.found || [];
  return found.filter(f => {
    if (state.activeTags.size && !(f.tags || []).some(t => state.activeTags.has(t))) return false;
    const q = state.textFilter;
    if (q && !(f.site.toLowerCase().includes(q) || f.url.toLowerCase().includes(q) ||
      (f.source || "").toLowerCase().includes(q) || (f.tags || []).some(t => t.toLowerCase().includes(q)))) return false;
    return true;
  });
}

function applyFilters() {
  const found = visibleFound();
  $("#count-pill").textContent = found.length;
  renderCards(found);
  drawGraph(state.result?.sources || [], found);
}

function renderCards(found) {
  const box = $("#cards");
  const multi = (state.result?.sources || []).length > 1;
  const sources = state.result?.sources || [];
  if (!found.length) { box.innerHTML = `<div class="empty" style="padding:40px">Tidak ada akun cocok.</div>`; return; }
  box.innerHTML = found.map(f => {
    const tags = (f.tags || []).slice(0, 4).map(t => `<span class="tag">${escapeHtml(t)}</span>`).join("");
    const badge = multi && f.source
      ? `<span class="src-badge" style="background:${sourceColor(sources, f.source)}22;color:${sourceColor(sources, f.source)};border-color:${sourceColor(sources, f.source)}55">@${escapeHtml(f.source)}</span>` : "";
    return `<a class="card" href="${f.url}" target="_blank" rel="noopener">
      <div class="mono-chip" style="background:${chipColor(f.site)}">${f.site[0].toUpperCase()}</div>
      <div class="card-body">
        <div class="card-site">${escapeHtml(f.site)} ${badge}</div>
        <div class="card-url">${escapeHtml(f.url)}</div>
        ${tags ? `<div class="card-tags">${tags}</div>` : ""}
      </div>
      <div class="card-open">↗</div></a>`;
  }).join("");
}

/* ---------- graph (single or multi-center constellation) ---------- */
function drawGraph(sources, found) {
  const svg = $("#graph");
  const W = svg.clientWidth || 480, H = 440;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = "";
  const NS = "http://www.w3.org/2000/svg";
  const cx = W / 2, cy = H / 2;
  const items = found.slice(0, 70);
  const multi = sources.length > 1;
  $("#graph-hint").textContent = multi ? `${sources.length} pusat • klik node` : "klik node untuk buka";

  const el = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };

  // source hub positions
  const hubs = {};
  if (multi) {
    const hubR = Math.min(W, H) * 0.17;
    sources.forEach((s, i) => {
      const a = (i / sources.length) * Math.PI * 2 - Math.PI / 2;
      hubs[s] = { x: cx + Math.cos(a) * hubR, y: cy + Math.sin(a) * hubR, col: sourceColor(sources, s) };
    });
  } else {
    hubs[sources[0] ?? "_"] = { x: cx, y: cy, col: "var(--accent)" };
  }

  // group items by source, contiguous arcs
  const bySource = {};
  items.forEach(f => (bySource[f.source ?? "_"] ??= []).push(f));
  const R = Math.min(W, H) / 2 - 46;
  const total = items.length || 1;
  let idx = 0;

  Object.entries(bySource).forEach(([src, list]) => {
    const hub = hubs[src] || hubs[sources[0] ?? "_"] || { x: cx, y: cy, col: "var(--accent)" };
    list.forEach((f) => {
      const ang = (idx / total) * Math.PI * 2 - Math.PI / 2;
      const r = R * (0.7 + 0.3 * ((idx % 3) / 2));
      const x = cx + Math.cos(ang) * r, y = cy + Math.sin(ang) * r;
      idx++;
      const col = multi ? hub.col : chipColor(f.site);

      const line = el("line", { x1: hub.x, y1: hub.y, x2: x, y2: y, stroke: col, "stroke-opacity": ".2", "stroke-width": "1" });
      svg.appendChild(line);

      const g = el("g", { class: "node-hit" });
      g.addEventListener("click", () => window.open(f.url, "_blank", "noopener"));
      g.addEventListener("mouseenter", () => line.setAttribute("stroke-opacity", ".75"));
      g.addEventListener("mouseleave", () => line.setAttribute("stroke-opacity", ".2"));
      g.appendChild(el("circle", { cx: x, cy: y, r: 6.5, fill: col, stroke: "var(--bg)", "stroke-width": "2" }));
      if (total <= 30) {
        const right = x >= cx;
        const t = el("text", { x: x + (right ? 11 : -11), y: y + 4, "text-anchor": right ? "start" : "end", class: "node-label" });
        t.textContent = f.site.length > 14 ? f.site.slice(0, 13) + "…" : f.site;
        g.appendChild(t);
      }
      svg.appendChild(g);
    });
  });

  // hubs on top
  Object.entries(hubs).forEach(([src, h]) => {
    if (src === "_" && !multi && !sources.length) { /* no username label */ }
    svg.appendChild(el("circle", { cx: h.x, cy: h.y, r: multi ? 16 : 22, fill: h.col, "fill-opacity": ".16", stroke: h.col }));
    const label = el("text", { x: h.x, y: h.y + 4, "text-anchor": "middle", class: "center-label" });
    const name = src === "_" ? "?" : src;
    label.textContent = "@" + (name.length > 11 ? name.slice(0, 10) + "…" : name);
    svg.appendChild(label);
  });

  // legend for multi
  const leg = $("#graph-legend");
  if (multi) {
    leg.hidden = false;
    leg.innerHTML = sources.map(s => {
      const c = sourceColor(sources, s), n = (state.result.per_source || {})[s] || 0;
      return `<span class="leg-item"><span class="leg-dot" style="background:${c}"></span>@${escapeHtml(s)} <b>${n}</b></span>`;
    }).join("");
  } else leg.hidden = true;
}

/* ---------- history ---------- */
async function loadHistory() {
  const box = $("#hist-list");
  box.innerHTML = `<div class="empty" style="padding:40px">memuat…</div>`;
  let rows;
  try { rows = await (await fetch("/api/history")).json(); }
  catch { box.innerHTML = `<div class="empty">gagal memuat</div>`; return; }
  if (!rows.length) { box.innerHTML = `<div class="empty"><div class="empty-ico">◷</div><p>Belum ada riwayat scan.</p></div>`; return; }

  const modeLabel = { username: "username", compare: "bandingkan", name: "nama", top: "top situs", all: "semua situs" };
  box.innerHTML = rows.map(r => `
    <div class="hist" data-id="${r.id}">
      <div class="hist-user"><span class="at">◈</span>${escapeHtml(r.username)}</div>
      <div class="hist-meta">
        <span><b>${r.found_count}</b> akun</span>
        <span><b>${r.duration}</b>s</span>
        <span>${modeLabel[r.mode] || r.mode || ""}</span>
        <span>${fmtDate(r.created_at)}</span>
      </div>
      <button class="hist-del" title="Hapus" data-del="${r.id}">🗑</button>
    </div>`).join("");

  $$(".hist", box).forEach(el => el.onclick = async e => {
    if (e.target.dataset.del) return;
    const d = await (await fetch("/api/history/" + el.dataset.id)).json();
    const result = d.result || {}; result._id = d.id; state.scanId = d.id;
    renderResult(result); showView("results");
  });
  $$(".hist-del", box).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    await fetch("/api/history/" + b.dataset.del, { method: "DELETE" });
    loadHistory();
  });
}

/* ---------- utils ---------- */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtDate(ts) {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}
