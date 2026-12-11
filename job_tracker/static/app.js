"use strict";

// ============================================================ state & utils
const S = {
  jobs: [], documents: [], interviews: [], offers: [], statuses: [],
  sort: { key: "score", dir: "desc" }, editingId: null, tab: "jobs",
  upload: null,          // { jobId, kind } waiting for the file picker
  rejectId: null, jdId: null,
};
const JOBS_TAB_STATUSES = ["To review", "Evaluated", "Applying", "Applied", "Discarded"];
const IN_JOBS_TAB = new Set(["To review", "Evaluated", "Applying", "Discarded"]);
const FILTER_IDS = ["f-search", "f-country", "f-field", "f-status", "f-score", "f-savings", "f-starred", "f-hide-closed"];

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = (n) => (n == null ? "—" : `${Number(n).toLocaleString("en-GB")} €`);
const money = (n, cur) => (n == null ? "—" : `${Number(n).toLocaleString("en-GB", { maximumFractionDigits: 0 })} ${esc(cur || "")}`.trim());
const midnight = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const daysUntil = (iso) => Math.round((new Date(iso + "T00:00:00") - midnight()) / 86400000);
const niceDate = (iso) => (iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
const job = (id) => S.jobs.find((j) => j.id === Number(id));
const docsOf = (id, kind) => S.documents.filter((d) => d.job_id === id && (!kind || d.kind === kind));

async function api(method, url, body, headers = {}) {
  const isRaw = body instanceof Blob;
  const res = await fetch(url, {
    method,
    headers: body && !isRaw ? { "Content-Type": "application/json", ...headers } : headers,
    body: body ? (isRaw ? body : JSON.stringify(body)) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg, bad = false) {
  const t = document.createElement("div");
  t.className = "toast" + (bad ? " bad" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

async function reload() {
  const st = await api("GET", "/api/state");
  Object.assign(S, { jobs: st.jobs, documents: st.documents, interviews: st.interviews, offers: st.offers, statuses: st.statuses });
  fillSelects();
  renderAll();
}

function replaceJob(updated) {
  S.jobs = S.jobs.map((j) => (j.id === updated.id ? { ...j, ...updated } : j));
}

async function setStatus(id, status, extra = {}) {
  const updated = await api("PUT", `/api/jobs/${id}`, { status, ...extra });
  replaceJob(updated);
  renderAll();
  const where = { Applied: "Applied", Interview: "Interview", Offer: "Offer", Rejected: "Rejected" }[status];
  toast(where && S.tab !== where.toLowerCase() ? `Moved to the ${where} tab` : `Status → ${status}`);
}

// ============================================================ tabs
function showTab(tab) {
  if (!["jobs", "applied", "interview", "offer", "rejected"].includes(tab)) tab = "jobs";
  S.tab = tab;
  $$(".view").forEach((v) => (v.hidden = v.id !== `view-${tab}`));
  $$("#tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  renderAll();
}

function renderCounts() {
  const n = (st) => S.jobs.filter((j) => j.status === st).length;
  const counts = {
    jobs: S.jobs.filter((j) => IN_JOBS_TAB.has(j.status) && j.status !== "Discarded").length,
    applied: n("Applied"), interview: n("Interview"), offer: n("Offer"), rejected: n("Rejected"),
  };
  $$("[data-count]").forEach((b) => { const c = counts[b.dataset.count]; b.textContent = c || ""; b.hidden = !c; });
}

function renderAll() {
  renderCounts();
  if (S.tab === "jobs") renderJobs();
  if (S.tab === "applied") renderApplied();
  if (S.tab === "interview") renderInterview();
  if (S.tab === "offer") renderOffer();
  if (S.tab === "rejected") renderRejected();
}

// ============================================================ shared bits
function uniqueSorted(key) {
  return [...new Set(S.jobs.map((j) => j[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function fillSelects() {
  const opts = (vals) => vals.map((v) => `<option>${esc(v)}</option>`).join("");
  const keep = { c: $("#f-country").value, f: $("#f-field").value, s: $("#f-status").value };
  $("#f-country").innerHTML = `<option value="">All countries</option>${opts(uniqueSorted("country"))}`;
  $("#f-field").innerHTML = `<option value="">All fields</option>${opts(uniqueSorted("field"))}`;
  $("#f-status").innerHTML = `<option value="">All statuses</option>${opts([...IN_JOBS_TAB])}`;
  $("#f-country").value = keep.c; $("#f-field").value = keep.f; $("#f-status").value = keep.s;
  $("#countries").innerHTML = opts(uniqueSorted("country"));
  $("#fields").innerHTML = opts(uniqueSorted("field"));
  $("#job-form [name=status]").innerHTML = opts(S.statuses);
}

function scoreBadge(s) {
  if (s == null) return `<span class="score na">—</span>`;
  return `<span class="score ${s >= 4 ? "hi" : s >= 3 ? "mid" : "lo"}">${Number(s).toFixed(1)}</span>`;
}

function deadlineCell(iso) {
  if (!iso) return `<span class="deadline">—</span>`;
  const d = daysUntil(iso);
  if (d < 0) return `<span class="deadline past">${niceDate(iso)}</span>`;
  const label = d === 0 ? "today" : d === 1 ? "tomorrow" : `in ${d} days`;
  return `<span class="deadline ${d <= 10 ? "soon" : ""}">${niceDate(iso)}<small>${label}</small></span>`;
}

function posLink(j) {
  return j.url ? `<a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.position)}</a>` : esc(j.position);
}

function docChip(d) {
  const icon = { cv: "📄", letter: "✉️", other: "📎" }[d.kind];
  return `<button class="chip" data-view-doc="${d.id}" title="Preview">${icon} ${esc(d.name)}</button>`;
}

function atsRing(j, size = 64) {
  const v = j.ats_score;
  const color = v == null ? "var(--border)" : v >= 70 ? "var(--good)" : v >= 45 ? "var(--warn)" : "var(--bad)";
  const deg = v == null ? 0 : Math.round(v * 3.6);
  return `<div class="ring" style="--size:${size}px;--deg:${deg}deg;--ring:${color}">
            <span>${v == null ? "—" : v + "%"}</span></div>`;
}

// ============================================================ JOBS view
function readFilters() {
  return {
    q: $("#f-search").value.trim().toLowerCase(), country: $("#f-country").value, field: $("#f-field").value,
    status: $("#f-status").value, minScore: parseFloat($("#f-score").value),
    minSavings: parseInt($("#f-savings").value, 10), hideClosed: $("#f-hide-closed").checked,
    starredOnly: $("#f-starred").checked,
  };
}

function filteredJobs() {
  const f = readFilters();
  const list = S.jobs.filter((j) => {
    if (!IN_JOBS_TAB.has(j.status)) return false;
    if (f.q && ![j.company, j.position, j.notes, j.city, j.country, j.field].join(" ").toLowerCase().includes(f.q)) return false;
    if (f.country && j.country !== f.country) return false;
    if (f.field && j.field !== f.field) return false;
    if (f.status && j.status !== f.status) return false;
    if (f.hideClosed && !f.status && j.status === "Discarded") return false;
    if (f.starredOnly && !j.starred) return false;
    if (f.minScore > 0 && (j.score ?? 0) < f.minScore) return false;
    if (f.minSavings > 0 && (j.savings_eur ?? 0) < f.minSavings) return false;
    return true;
  });
  const { key, dir } = S.sort;
  const mul = dir === "asc" ? 1 : -1;
  return list.sort((a, b) => {
    // "Applying" jobs always float to the top so the application panel stays in view
    if ((a.status === "Applying") !== (b.status === "Applying")) return a.status === "Applying" ? -1 : 1;
    const va = a[key], vb = b[key];
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return (typeof va === "number" ? va - vb : String(va).localeCompare(String(vb))) * mul;
  });
}

function jobRow(j) {
  const opts = JOBS_TAB_STATUSES.map((s) => `<option ${s === j.status ? "selected" : ""}>${esc(s)}</option>`).join("");
  const report = j.report ? `<a class="report" href="/report/${encodeURIComponent(j.report)}" target="_blank">📄 Full report</a>` : "";
  const notes = j.notes ? `<div class="clip" title="Click to expand">${esc(j.notes)}</div>` : "";
  const main = `
    <tr class="${j.status === "Discarded" ? "dim" : ""} ${j.status === "Applying" ? "applying" : ""}">
      <td class="star-col"><button class="star ${j.starred ? "on" : ""}" data-star="${j.id}" title="${j.starred ? "Unstar" : "Star"}" aria-label="${j.starred ? "Unstar" : "Star"} this job" aria-pressed="${j.starred ? "true" : "false"}">${j.starred ? "★" : "☆"}</button></td>
      <td>${scoreBadge(j.score)}</td>
      <td class="company">${esc(j.company)}</td>
      <td class="position">${posLink(j)}</td>
      <td class="place">${esc(j.country || "—")}${j.city ? `<span class="city">${esc(j.city)}</span>` : ""}</td>
      <td>${j.field ? `<span class="tag">${esc(j.field)}</span>` : "—"}</td>
      <td class="money ${j.savings_eur == null ? "none" : ""}">${eur(j.savings_eur)}</td>
      <td>${deadlineCell(j.deadline)}</td>
      <td><select class="status-select" data-status-for="${j.id}" data-status="${esc(j.status)}">${opts}</select></td>
      <td class="notes">${notes}${report}</td>
      <td class="row-actions">
        <button class="icon-btn" data-edit="${j.id}" title="Edit">✎</button>
        <button class="icon-btn danger" data-del="${j.id}" title="Delete">🗑</button>
      </td>
    </tr>`;
  return j.status === "Applying" ? main + applyPanel(j) : main;
}

function docCard(j, kind, label) {
  const d = docsOf(j.id, kind).at(-1);
  if (!d) {
    return `<button class="doc-card empty" data-upload="${j.id}" data-kind="${kind}">
              <span class="doc-icon">${kind === "cv" ? "📄" : "✉️"}</span>
              <span class="doc-label">${label}</span><span class="doc-hint">Click to upload</span></button>`;
  }
  return `<div class="doc-card">
            <button class="doc-open" data-view-doc="${d.id}">
              <span class="doc-icon">${kind === "cv" ? "📄" : "✉️"}</span>
              <span class="doc-label">${label}</span><span class="doc-name">${esc(d.name)}</span>
            </button>
            <div class="doc-tools">
              <button class="mini" data-upload="${j.id}" data-kind="${kind}">Replace</button>
              <button class="mini danger" data-del-doc="${d.id}">Remove</button>
            </div>
          </div>`;
}

function applyPanel(j) {
  const others = docsOf(j.id, "other");
  const det = j.ats_detail;
  const hasJd = !!(j.jd_text || "").trim();
  const atsBody = det
    ? `<div class="kw"><span class="kw-title">✓ In your CV (${det.present.length})</span>${det.present.map((k) => `<span class="pill ok">${esc(k)}</span>`).join("")}</div>
       <div class="kw"><span class="kw-title">✗ Missing (${det.missing.length})</span>${det.missing.map((k) => `<span class="pill no">${esc(k)}</span>`).join("") || "<em>none</em>"}</div>`
    : `<p class="muted small">${hasJd ? "Upload the tailored CV, then run the check." : "Add the job requirements first."}</p>`;
  return `
    <tr class="apply-row"><td colspan="11">
      <div class="apply-panel">
        <div class="ats-box">
          <div class="ats-top">
            ${atsRing(j)}
            <div>
              <div class="ats-label">ATS match</div>
              <div class="muted small">CV keywords vs. job requirements</div>
              <button class="mini" data-ats="${j.id}">${det ? "Re-run check" : "Run ATS check"}</button>
            </div>
          </div>
          <div class="jd-line">
            <span class="${hasJd ? "ok-text" : "warn-text"}">${hasJd ? `✓ Requirements saved (${j.jd_text.length.toLocaleString()} chars)` : "⚠ No job requirements yet"}</span>
            ${j.url ? `<button class="mini" data-fetch-jd="${j.id}">Fetch from link</button>` : ""}
            <button class="mini" data-edit-jd="${j.id}">${hasJd ? "View / edit" : "Paste"}</button>
          </div>
          ${atsBody}
        </div>
        ${docCard(j, "cv", "Tailored CV")}
        ${docCard(j, "letter", "Cover letter")}
        <div class="others">
          <div class="others-title">Other attachments</div>
          <div class="chips">${others.map((d) => `<span class="chip-wrap">${docChip(d)}<button class="x" data-del-doc="${d.id}" title="Remove">×</button></span>`).join("")}</div>
          <button class="doc-card plus" data-upload="${j.id}" data-kind="other" title="Add attachment">+</button>
        </div>
        <div class="apply-actions">
          <button class="btn primary" data-applied="${j.id}">✓ Mark as applied</button>
          <span class="muted small">Moves it to the Applied tab with today's date</span>
        </div>
      </div>
    </td></tr>`;
}

function renderStats(visible) {
  const active = S.jobs.filter((j) => j.status !== "Discarded" && j.status !== "Rejected");
  const sent = S.jobs.filter((j) => ["Applied", "Interview", "Offer"].includes(j.status)).length;
  const withSav = visible.filter((j) => j.savings_eur > 0);
  const avg = withSav.length ? Math.round(withSav.reduce((s, j) => s + j.savings_eur, 0) / withSav.length) : null;
  const next = S.jobs.filter((j) => j.deadline && daysUntil(j.deadline) >= 0 && IN_JOBS_TAB.has(j.status) && j.status !== "Discarded")
    .sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
  const applying = S.jobs.filter((j) => j.status === "Applying").length;
  $("#stats").innerHTML = `
    <div class="stat"><div class="label">Tracked jobs</div><div class="value">${S.jobs.length}</div><div class="hint">${active.length} active</div></div>
    <div class="stat"><div class="label">Strong matches</div><div class="value">${active.filter((j) => (j.score ?? 0) >= 4).length}</div><div class="hint">score ≥ 4.0</div></div>
    <div class="stat"><div class="label">Applying now</div><div class="value">${applying}</div><div class="hint">${sent} already sent</div></div>
    <div class="stat"><div class="label">Avg savings (shown)</div><div class="value">${eur(avg)}</div><div class="hint">per month, estimated</div></div>
    <div class="stat"><div class="label">Next deadline</div><div class="value">${next ? daysUntil(next.deadline) + " d" : "—"}</div><div class="hint">${next ? esc(next.company) : "none set"}</div></div>`;
}

function renderJobs() {
  const visible = filteredJobs();
  $("#jobs tbody").innerHTML = visible.map(jobRow).join("");
  $("#empty").hidden = visible.length > 0;
  $("#count").textContent = `Showing ${visible.length} jobs not yet applied to (${S.jobs.length} tracked in total)`;
  $("#f-score-val").textContent = Number($("#f-score").value).toFixed(1);
  $("#f-savings-val").textContent = eur(parseInt($("#f-savings").value, 10));
  $$("th[data-sort]").forEach((th) => {
    th.classList.remove("sorted-asc", "sorted-desc");
    if (th.dataset.sort === S.sort.key) th.classList.add(`sorted-${S.sort.dir}`);
  });
  renderStats(visible);
  saveFilters();
}

function saveFilters() {
  try {
    const obj = {};
    FILTER_IDS.forEach((id) => { const el = $("#" + id); obj[id] = el.type === "checkbox" ? el.checked : el.value; });
    localStorage.setItem("jt-filters", JSON.stringify({ filters: obj, sort: S.sort }));
  } catch { /* storage unavailable */ }
}

function restoreFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem("jt-filters") || "null");
    if (!saved) return;
    Object.entries(saved.filters || {}).forEach(([id, v]) => {
      const el = $("#" + id);
      if (el) el.type === "checkbox" ? (el.checked = v) : (el.value = v);
    });
    if (saved.sort) S.sort = saved.sort;
  } catch { /* ignore */ }
}

// ============================================================ APPLIED view
function cardHead(j, extra = "") {
  return `<div class="card-head">
      <div>
        <div class="card-company">${esc(j.company)} ${scoreBadge(j.score)}</div>
        <div class="card-pos">${posLink(j)}</div>
        <div class="muted small">${esc([j.city, j.country].filter(Boolean).join(", ") || "—")}${j.savings_eur ? ` · ~${eur(j.savings_eur)}/mo savings` : ""}</div>
      </div>
      ${extra}
    </div>`;
}

function docsRow(j) {
  const docs = docsOf(j.id);
  const report = j.report ? `<a class="chip" href="/report/${encodeURIComponent(j.report)}" target="_blank">📊 Evaluation report</a>` : "";
  const jd = (j.jd_text || "").trim() ? `<button class="chip" data-edit-jd="${j.id}">📋 Job requirements</button>` : "";
  return `<div class="chips">${docs.map(docChip).join("")}${jd}${report}${!docs.length && !report && !jd ? '<span class="muted small">No documents attached</span>' : ""}</div>`;
}

// ============================================================ APPLIED: activity chart
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
// 0 = none, then 1 · 2–3 · 4–5 · 6+ applications on a day
const activityLevel = (n) => (n >= 6 ? 4 : n >= 4 ? 3 : n >= 2 ? 2 : n >= 1 ? 1 : 0);

function renderActivity() {
  // Every job that was ever sent counts, also the ones that moved on to Interview, Offer or Rejected.
  const sent = S.jobs.filter((j) => j.applied_date);
  const byDay = new Map();
  for (const j of sent) {
    if (!byDay.has(j.applied_date)) byDay.set(j.applied_date, []);
    byDay.get(j.applied_date).push(j.company);
  }

  // Grid: weeks as columns (Monday first), the last 26 weeks or since the first application if earlier.
  const today = midnight();
  const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
  const earliest = sent.reduce((m, j) => (j.applied_date < m ? j.applied_date : m), isoDay(today));
  let start = monday(addDays(today, -25 * 7));
  const first = monday(new Date(earliest + "T00:00:00"));
  if (first < start) start = first;
  const weeks = Math.round((monday(today) - start) / (7 * 86400000)) + 1;

  let cells = "", months = "", lastMonth = -1;
  for (let w = 0; w < weeks; w++) {
    const weekStart = addDays(start, w * 7);
    if (weekStart.getMonth() !== lastMonth) {
      lastMonth = weekStart.getMonth();
      // Skip a label on the first column when the next column already starts a new month (labels would overlap).
      const squeezed = w === 0 && addDays(weekStart, 7).getMonth() !== lastMonth;
      if (!squeezed) months += `<span style="grid-column:${w + 1}">${weekStart.toLocaleDateString("en-GB", { month: "short" })}</span>`;
    }
    for (let d = 0; d < 7; d++) {
      const day = addDays(weekStart, d);
      const pos = `grid-column:${w + 1};grid-row:${d + 1}`;
      if (day > today) { cells += `<span class="day future" style="${pos}"></span>`; continue; }
      const iso = isoDay(day);
      const names = byDay.get(iso) || [];
      const label = `${names.length || "No"} application${names.length === 1 ? "" : "s"} on ${day.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })}`;
      const tip = names.length ? `${label}\n${names.join(", ")}` : label;
      cells += `<span class="day l${activityLevel(names.length)}${iso === isoDay(today) ? " today" : ""}" style="${pos}" title="${esc(tip)}" aria-label="${esc(label)}"></span>`;
    }
  }

  // Stats row
  const last30 = sent.filter((j) => -daysUntil(j.applied_date) < 30).length;
  const best = [...byDay.entries()].sort((a, b) => b[1].length - a[1].length || b[0].localeCompare(a[0]))[0];
  const interviews = sent.filter((j) => ["Interview", "Offer"].includes(j.status)).length;
  const answered = sent.filter((j) => ["Interview", "Offer", "Rejected"].includes(j.status)).length;
  $("#applied-stats").innerHTML = `
    <div class="stat"><div class="label">Applications sent</div><div class="value">${sent.length}</div><div class="hint">on ${byDay.size} different day${byDay.size === 1 ? "" : "s"}</div></div>
    <div class="stat"><div class="label">Last 30 days</div><div class="value">${last30}</div><div class="hint">${sent.filter((j) => -daysUntil(j.applied_date) < 7).length} in the last 7 days</div></div>
    <div class="stat"><div class="label">Best day</div><div class="value">${best ? best[1].length : "—"}</div><div class="hint">${best ? niceDate(best[0]) : "no applications yet"}</div></div>
    <div class="stat"><div class="label">Interviews</div><div class="value">${interviews}</div><div class="hint">${sent.length ? Math.round((interviews / sent.length) * 100) : 0}% of sent · ${answered} answered</div></div>`;

  $("#activity").innerHTML = `
    <div class="activity-scroll">
      <div class="activity-grid" style="--weeks:${weeks}">
        <div class="activity-months">${months}</div>
        <div class="activity-days"><span style="grid-row:1">Mon</span><span style="grid-row:3">Wed</span><span style="grid-row:5">Fri</span></div>
        <div class="activity-cells">${cells}</div>
      </div>
    </div>
    <div class="activity-legend"><span>${sent.length} application${sent.length === 1 ? "" : "s"} since ${niceDate(isoDay(start))}</span>
      <span class="legend-scale">Less <i class="day l0"></i><i class="day l1"></i><i class="day l2"></i><i class="day l3"></i><i class="day l4"></i> More</span></div>`;
}

function renderApplied() {
  renderActivity();
  const list = S.jobs.filter((j) => j.status === "Applied").sort((a, b) => (b.applied_date || "").localeCompare(a.applied_date || ""));
  $("#applied-list").innerHTML = list.length ? list.map((j) => {
    const days = j.applied_date ? -daysUntil(j.applied_date) : null;
    const waiting = days == null ? "" : `<div class="since ${days >= 21 ? "late" : ""}">Applied ${niceDate(j.applied_date)}<small>${days === 0 ? "today" : `${days} days ago`}${days >= 21 ? " · consider a follow-up" : ""}</small></div>`;
    return `<article class="card">
      ${cardHead(j, waiting)}
      <div class="card-row">${j.ats_score != null ? `<span class="muted small">ATS match</span> ${atsRing(j, 40)}` : ""}${docsRow(j)}</div>
      <div class="card-actions">
        <button class="btn good" data-move="${j.id}" data-to="Interview">🎤 Got an interview</button>
        <button class="btn danger-ghost" data-reject="${j.id}">✗ Rejected</button>
        <button class="btn ghost" data-move="${j.id}" data-to="Applying" title="Back to the Jobs tab">↩ Undo</button>
      </div>
    </article>`;
  }).join("") : emptyState("No applications sent yet.", "Set a job to Applying on the Jobs tab, attach your CV and letter, then mark it as applied.");
}

// ============================================================ INTERVIEW view
const PREP_TEMPLATE = `[ ] Re-read the job description and my evaluation report
[ ] Research the company: products, recent news, team
[ ] Prepare 4–6 STAR stories that match the key requirements
[ ] Prepare answers: "Tell me about yourself", "Why us?", "Why this role?"
[ ] Review technical topics the role asks for
[ ] Prepare 3–5 questions to ask them
[ ] Know my salary expectation and earliest start date
[ ] Check time zone, link / address, and travel`;

function prepList(j) {
  const text = j.prep_notes ?? PREP_TEMPLATE;
  return text.split("\n").map((line, i) => {
    const m = line.match(/^\[( |x)\]\s?(.*)$/i);
    if (!m) return line.trim() ? `<p class="prep-text">${esc(line)}</p>` : "";
    return `<label class="prep-item ${m[1].toLowerCase() === "x" ? "done" : ""}">
              <input type="checkbox" data-prep="${j.id}" data-line="${i}" ${m[1].toLowerCase() === "x" ? "checked" : ""}> ${esc(m[2])}</label>`;
  }).join("");
}

function renderInterview() {
  const list = S.jobs.filter((j) => j.status === "Interview");
  $("#interview-list").innerHTML = list.length ? list.map((j) => {
    const rounds = S.interviews.filter((r) => r.job_id === j.id);
    const next = rounds.filter((r) => r.date && daysUntil(r.date) >= 0).sort((a, b) => a.date.localeCompare(b.date))[0];
    const nextBox = next ? `<div class="since soon">Next: ${esc(next.stage || "interview")}<small>${niceDate(next.date)} · ${daysUntil(next.date) === 0 ? "today" : `in ${daysUntil(next.date)} days`}</small></div>` : "";
    return `<article class="card">
      ${cardHead(j, nextBox)}
      <div class="two-col">
        <div>
          <h3>Interview rounds</h3>
          <table class="mini-table">
            <thead><tr><th>Date</th><th>Stage</th><th>With</th><th>Notes / outcome</th><th></th></tr></thead>
            <tbody>
              ${rounds.map((r) => `<tr>
                <td><input type="date" value="${esc(r.date || "")}" data-round="${r.id}" data-f="date"></td>
                <td><input value="${esc(r.stage || "")}" placeholder="e.g. HR call" data-round="${r.id}" data-f="stage"></td>
                <td><input value="${esc(r.with_whom || "")}" placeholder="Name / role" data-round="${r.id}" data-f="with_whom"></td>
                <td><input value="${esc(r.notes || "")}" placeholder="Questions asked, how it went" data-round="${r.id}" data-f="notes"></td>
                <td><button class="icon-btn danger" data-del-round="${r.id}" title="Delete round">🗑</button></td></tr>`).join("")}
            </tbody>
          </table>
          <button class="mini" data-add-round="${j.id}">+ Add round</button>
          <h3>Documents</h3>${docsRow(j)}
        </div>
        <div>
          <h3>What to prepare</h3>
          <div class="prep">${prepList(j)}</div>
          <details class="prep-edit"><summary>Edit checklist</summary>
            <textarea rows="9" data-prep-text="${j.id}">${esc(j.prep_notes ?? PREP_TEMPLATE)}</textarea>
            <p class="muted small">One item per line. Start a line with [ ] for a checkbox, [x] when done.</p>
          </details>
        </div>
      </div>
      <div class="card-actions">
        <button class="btn good" data-move="${j.id}" data-to="Offer">🎉 Got an offer</button>
        <button class="btn danger-ghost" data-reject="${j.id}">✗ Rejected</button>
        <button class="btn ghost" data-move="${j.id}" data-to="Applied">↩ Back to Applied</button>
      </div>
    </article>`;
  }).join("") : emptyState("No interviews yet.", "When a company invites you, press “Got an interview” on the Applied tab.");
}

// ============================================================ OFFER view
const offerOf = (id) => S.offers.find((o) => o.job_id === id) || { job_id: id };
const yearly = (o) => (o.salary == null ? null : o.period === "month" ? o.salary * 12 : o.salary);

function renderOffer() {
  const list = S.jobs.filter((j) => j.status === "Offer");
  if (list.length > 1) {
    $("#offer-compare").innerHTML = `<div class="table-wrap compare"><table>
      <thead><tr><th>Company</th><th>Salary / year</th><th>Salary / month</th><th>Bonus</th><th>Start date</th><th>Vacation</th><th>Decide by</th></tr></thead>
      <tbody>${list.map((j) => { const o = offerOf(j.id); const y = yearly(o); return `<tr>
        <td class="company">${esc(j.company)}</td><td class="money">${money(y, o.currency)}</td>
        <td class="money">${money(y == null ? null : y / 12, o.currency)}</td><td>${esc(o.bonus || "—")}</td>
        <td>${niceDate(o.start_date)}</td><td>${o.vacation_days != null ? o.vacation_days + " days" : "—"}</td>
        <td>${deadlineCell(o.decision_deadline)}</td></tr>`; }).join("")}</tbody></table></div>`;
  } else {
    $("#offer-compare").innerHTML = "";
  }
  $("#offer-list").innerHTML = list.length ? list.map((j) => {
    const o = offerOf(j.id);
    const y = yearly(o);
    const field = (name, label, type = "text", attrs = "") =>
      `<label>${label}<input type="${type}" ${attrs} value="${esc(o[name] ?? "")}" data-offer="${j.id}" data-f="${name}"></label>`;
    return `<article class="card">
      ${cardHead(j, y != null ? `<div class="since good">${money(y, o.currency)} / year<small>${money(y / 12, o.currency)} / month gross</small></div>` : "")}
      <div class="offer-grid">
        ${field("salary", "Gross salary", "number", 'step="100" min="0"')}
        <label>Currency<input list="currencies" value="${esc(o.currency ?? "EUR")}" data-offer="${j.id}" data-f="currency"></label>
        <label>Per<select data-offer="${j.id}" data-f="period">
          <option value="year" ${o.period !== "month" ? "selected" : ""}>year</option>
          <option value="month" ${o.period === "month" ? "selected" : ""}>month</option></select></label>
        ${field("bonus", "Bonus", "text", 'placeholder="e.g. 10% target, sign-on 5k"')}
        ${field("start_date", "Start date", "date")}
        ${field("vacation_days", "Vacation days / year", "number", 'min="0"')}
        ${field("decision_deadline", "Decide by", "date")}
        <label class="wide">Other benefits<input value="${esc(o.benefits ?? "")}" placeholder="Housing, flights, relocation, insurance, pension…" data-offer="${j.id}" data-f="benefits"></label>
        <label class="wide">Notes<textarea rows="2" data-offer="${j.id}" data-f="notes">${esc(o.notes ?? "")}</textarea></label>
      </div>
      <div class="card-row">${docsRow(j)}</div>
      <div class="card-actions">
        <button class="btn danger-ghost" data-reject="${j.id}">✗ Declined / withdrawn</button>
        <button class="btn ghost" data-move="${j.id}" data-to="Interview">↩ Back to Interview</button>
      </div>
    </article>`;
  }).join("") + `<datalist id="currencies"><option>EUR</option><option>AED</option><option>USD</option><option>NOK</option><option>SEK</option><option>CHF</option><option>SGD</option><option>GBP</option><option>QAR</option><option>SAR</option></datalist>`
    : emptyState("No offers yet.", "When one arrives, press “Got an offer” and record the salary, start date, vacation and bonuses here.");
}

// ============================================================ REJECTED view
function renderRejected() {
  const list = S.jobs.filter((j) => j.status === "Rejected").sort((a, b) => (b.rejected_date || "").localeCompare(a.rejected_date || ""));
  $("#rejected-table tbody").innerHTML = list.map((j) => `<tr>
      <td class="company">${esc(j.company)}</td>
      <td class="position">${posLink(j)}</td>
      <td><span class="tag bad">${esc(j.rejected_stage || "—")}</span></td>
      <td>${niceDate(j.rejected_date)}</td>
      <td class="feedback"><textarea rows="2" data-feedback="${j.id}" placeholder="What did they say? What would you do differently?">${esc(j.feedback || "")}</textarea></td>
      <td><button class="btn ghost small-btn" data-move="${j.id}" data-to="Applied" title="Undo">↩ Undo</button></td>
    </tr>`).join("");
  $("#rejected-empty").hidden = list.length > 0;
}

function emptyState(title, text) {
  return `<div class="empty-state"><div class="empty-icon">○</div><strong>${esc(title)}</strong><p>${esc(text)}</p></div>`;
}

// ============================================================ dialogs
function openEditor(j) {
  S.editingId = j ? j.id : null;
  $("#editor-title").textContent = j ? `Edit · ${j.company}` : "Add job";
  const form = $("#job-form");
  form.reset();
  $("#form-error").textContent = "";
  const data = j || { status: "To review" };
  for (const el of form.elements) if (el.name) el.value = data[el.name] ?? "";
  $("#editor").showModal();
}

async function saveEditor(ev) {
  ev.preventDefault();
  const body = {};
  for (const el of $("#job-form").elements) if (el.name) body[el.name] = el.value;
  try {
    if (S.editingId) replaceJob(await api("PUT", `/api/jobs/${S.editingId}`, body));
    else S.jobs.push(await api("POST", "/api/jobs", body));
    $("#editor").close();
    toast(S.editingId ? "Job updated" : "Job added");
    fillSelects();
    renderAll();
  } catch (e) { $("#form-error").textContent = e.message; }
}

function viewDoc(id) {
  const d = S.documents.find((x) => x.id === Number(id));
  if (!d) return;
  const url = `/files/${d.id}`;
  const ext = d.name.split(".").pop().toLowerCase();
  $("#viewer-title").textContent = d.name;
  $("#viewer-open").href = url;
  let body;
  if (["png", "jpg", "jpeg"].includes(ext)) body = `<img src="${url}" alt="${esc(d.name)}">`;
  else if (ext === "docx") body = `<div class="empty-state"><strong>Word files can't be previewed in the browser.</strong><p><a href="${url}" download>Download ${esc(d.name)}</a></p></div>`;
  else body = `<iframe src="${url}" title="${esc(d.name)}"></iframe>`;
  $("#viewer-body").innerHTML = body;
  $("#viewer").showModal();
}

function openJd(id) {
  S.jdId = Number(id);
  $("#jd-form [name=jd_text]").value = job(id).jd_text || "";
  $("#jd-error").textContent = "";
  $("#jd-dialog").showModal();
}

// ============================================================ events
async function onClick(ev) {
  const t = ev.target;
  const hit = (sel) => t.closest(sel);
  let el;
  try {
    if ((el = hit("[data-close]"))) return el.closest("dialog").close();
    if ((el = hit(".clip"))) return el.parentElement.classList.toggle("open");
    if ((el = hit("[data-star]"))) {
      const j = job(el.dataset.star);
      replaceJob(await api("PUT", `/api/jobs/${j.id}`, { starred: j.starred ? 0 : 1 }));
      return renderAll();
    }
    if ((el = hit("[data-edit]"))) return openEditor(job(el.dataset.edit));
    if ((el = hit("[data-view-doc]"))) return viewDoc(el.dataset.viewDoc);
    if ((el = hit("[data-edit-jd]"))) return openJd(el.dataset.editJd);
    if ((el = hit("[data-upload]"))) {
      S.upload = { jobId: Number(el.dataset.upload), kind: el.dataset.kind };
      $("#file-input").value = "";
      return $("#file-input").click();
    }
    if ((el = hit("[data-del]"))) {
      const j = job(el.dataset.del);
      if (!confirm(`Delete "${j.position}" at ${j.company} and its documents? This cannot be undone.`)) return;
      await api("DELETE", `/api/jobs/${j.id}`);
      S.jobs = S.jobs.filter((x) => x.id !== j.id);
      S.documents = S.documents.filter((d) => d.job_id !== j.id);
      fillSelects(); renderAll(); return toast("Job deleted");
    }
    if ((el = hit("[data-del-doc]"))) {
      const d = S.documents.find((x) => x.id === Number(el.dataset.delDoc));
      if (!confirm(`Remove ${d.name}?`)) return;
      await api("DELETE", `/api/documents/${d.id}`);
      S.documents = S.documents.filter((x) => x.id !== d.id);
      if (d.kind === "cv") replaceJob({ id: d.job_id, ats_score: null, ats_detail: null });
      renderAll(); return toast("Document removed");
    }
    if ((el = hit("[data-ats]"))) {
      el.disabled = true; el.textContent = "Checking…";
      const r = await api("POST", `/api/jobs/${el.dataset.ats}/ats`);
      replaceJob({ id: Number(el.dataset.ats), ats_score: r.score, ats_detail: r });
      renderAll(); return toast(`ATS match: ${r.score}%`);
    }
    if ((el = hit("[data-fetch-jd]"))) {
      el.disabled = true; el.textContent = "Fetching…";
      const r = await api("POST", `/api/jobs/${el.dataset.fetchJd}/fetch-jd`);
      replaceJob({ id: Number(el.dataset.fetchJd), jd_text: r.jd_text, ats_score: null, ats_detail: null });
      renderAll(); return toast("Job requirements fetched");
    }
    if ((el = hit("[data-applied]"))) return setStatus(el.dataset.applied, "Applied");
    if ((el = hit("[data-move]"))) return setStatus(el.dataset.move, el.dataset.to);
    if ((el = hit("[data-reject]"))) {
      S.rejectId = Number(el.dataset.reject);
      $("#reject-form").reset();
      const stage = { Applied: "Application (CV screening)", Interview: "First interview", Offer: "Offer declined / withdrawn" }[job(S.rejectId).status];
      if (stage) $("#reject-form [name=rejected_stage]").value = stage;
      return $("#reject-dialog").showModal();
    }
    if ((el = hit("[data-add-round]"))) {
      const r = await api("POST", `/api/jobs/${el.dataset.addRound}/interviews`, { stage: "" });
      S.interviews.push(r); return renderAll();
    }
    if ((el = hit("[data-del-round]"))) {
      if (!confirm("Delete this interview round?")) return;
      await api("DELETE", `/api/interviews/${el.dataset.delRound}`);
      S.interviews = S.interviews.filter((r) => r.id !== Number(el.dataset.delRound));
      return renderAll();
    }
  } catch (e) {
    toast(e.message, true);
    renderAll();
  }
}

async function onChange(ev) {
  const t = ev.target;
  try {
    if (t.matches("[data-status-for]")) return setStatus(t.dataset.statusFor, t.value);
    if (t.matches("[data-round]")) {
      const r = await api("PUT", `/api/interviews/${t.dataset.round}`, { [t.dataset.f]: t.value });
      S.interviews = S.interviews.map((x) => (x.id === r.id ? r : x));
      if (t.dataset.f === "date") renderAll();
      return;
    }
    if (t.matches("[data-offer]")) {
      const id = Number(t.dataset.offer);
      const o = await api("PUT", `/api/offers/${id}`, { [t.dataset.f]: t.value });
      S.offers = [...S.offers.filter((x) => x.job_id !== id), o];
      renderAll(); return toast("Offer saved");
    }
    if (t.matches("[data-feedback]")) {
      replaceJob(await api("PUT", `/api/jobs/${t.dataset.feedback}`, { feedback: t.value }));
      return toast("Feedback saved");
    }
    if (t.matches("[data-prep-text]")) {
      replaceJob(await api("PUT", `/api/jobs/${t.dataset.prepText}`, { prep_notes: t.value }));
      return renderAll();
    }
    if (t.matches("[data-prep]")) {
      const j = job(t.dataset.prep);
      const lines = (j.prep_notes ?? PREP_TEMPLATE).split("\n");
      lines[t.dataset.line] = lines[t.dataset.line].replace(/^\[( |x)\]/i, t.checked ? "[x]" : "[ ]");
      replaceJob(await api("PUT", `/api/jobs/${j.id}`, { prep_notes: lines.join("\n") }));
      return renderAll();
    }
  } catch (e) { toast(e.message, true); renderAll(); }
}

async function onFile() {
  const file = $("#file-input").files[0];
  if (!file || !S.upload) return;
  const { jobId, kind } = S.upload;
  try {
    const d = await api("POST", `/api/jobs/${jobId}/documents`, file, {
      "X-Kind": kind, "X-Filename": encodeURIComponent(file.name),
    });
    if (kind !== "other") S.documents = S.documents.filter((x) => !(x.job_id === jobId && x.kind === kind));
    S.documents.push(d);
    if (kind === "cv") replaceJob({ id: jobId, ats_score: null, ats_detail: null });
    renderAll();
    toast(`${{ cv: "CV", letter: "Cover letter", other: "Attachment" }[kind]} uploaded`);
  } catch (e) { toast(e.message, true); }
}

function bind() {
  document.addEventListener("click", onClick);
  document.addEventListener("change", onChange);
  $("#file-input").addEventListener("change", onFile);
  window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));

  FILTER_IDS.forEach((id) => $("#" + id).addEventListener("input", renderJobs));
  $("#f-reset").addEventListener("click", () => {
    ["f-search", "f-country", "f-field", "f-status"].forEach((id) => ($("#" + id).value = ""));
    $("#f-score").value = 0; $("#f-savings").value = 0; $("#f-hide-closed").checked = true; $("#f-starred").checked = false;
    renderJobs();
  });
  $$("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const key = th.dataset.sort, numeric = ["score", "savings_eur", "starred"].includes(key);
    S.sort = S.sort.key === key ? { key, dir: S.sort.dir === "asc" ? "desc" : "asc" } : { key, dir: numeric ? "desc" : "asc" };
    renderJobs();
  }));

  $("#add-btn").addEventListener("click", () => openEditor(null));
  $("#job-form").addEventListener("submit", saveEditor);
  $("#jd-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      replaceJob(await api("PUT", `/api/jobs/${S.jdId}`, { jd_text: $("#jd-form [name=jd_text]").value }));
      $("#jd-dialog").close(); renderAll(); toast("Requirements saved");
    } catch (e) { $("#jd-error").textContent = e.message; }
  });
  $("#reject-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = $("#reject-form");
    $("#reject-dialog").close();
    try {
      await setStatus(S.rejectId, "Rejected", { rejected_stage: f.rejected_stage.value, feedback: f.feedback.value });
    } catch (e) { toast(e.message, true); }
  });
  $("#viewer").addEventListener("close", () => ($("#viewer-body").innerHTML = ""));
}

restoreFilters();
bind();
reload()
  .then(() => showTab(location.hash.slice(1) || "jobs"))
  .catch((e) => { $("#count").textContent = `Could not load: ${e.message}. Is server.py running?`; });
