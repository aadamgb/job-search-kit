#!/usr/bin/env python3
"""Job Tracker — a local website + SQLite database for your job search.

Run:   python3 server.py            (then open http://127.0.0.1:8765)
       python3 server.py --port 9000

Only the Python standard library is used. Data lives in jobs.db next to this file;
uploaded CVs, cover letters and attachments live in files/<job id>/.
"""
import argparse
import json
import mimetypes
import os
import re
import shutil
import sqlite3
import subprocess
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

import ats

BASE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE, "jobs.db")
STATIC = os.path.join(BASE, "static")
FILES = os.path.join(BASE, "files")
REPORTS = os.path.realpath(os.path.join(BASE, "..", "career-ops", "reports"))
FETCH_JD = os.path.realpath(os.path.join(BASE, "..", "career-ops", "fetch-jd.mjs"))

# Pipeline order. The Jobs tab edits the first five; the other tabs move jobs onward.
STATUSES = ["To review", "Evaluated", "Applying", "Applied", "Discarded",
            "Interview", "Offer", "Rejected"]
DOC_KINDS = ["cv", "letter", "other"]
DOC_EXTS = {".pdf", ".html", ".htm", ".md", ".txt", ".docx", ".png", ".jpg", ".jpeg"}
MAX_UPLOAD = 25 * 1024 * 1024

JOB_TEXT = ["company", "field", "country", "city", "position", "url", "deadline", "status",
            "notes", "report", "jd_text", "applied_date", "prep_notes",
            "rejected_date", "rejected_stage", "feedback"]
JOB_NUM = {"score": float, "savings_eur": lambda v: int(float(v)),
           "starred": lambda v: 1 if str(v).lower() in ("1", "true", "yes") else 0}
DATE_FIELDS = {"deadline", "applied_date", "rejected_date"}

INTERVIEW_TEXT = ["date", "stage", "with_whom", "notes", "outcome"]
OFFER_TEXT = ["currency", "period", "bonus", "start_date", "benefits", "decision_deadline", "notes"]
OFFER_NUM = {"salary": float, "vacation_days": lambda v: int(float(v))}

SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    company     TEXT NOT NULL,
    field       TEXT,
    country     TEXT,
    city        TEXT,
    position    TEXT NOT NULL,
    url         TEXT,
    deadline    TEXT,
    status      TEXT NOT NULL DEFAULT 'To review',
    score       REAL,
    savings_eur INTEGER,
    notes       TEXT,
    report      TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS documents (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id      INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,               -- cv | letter | other
    name        TEXT NOT NULL,
    path        TEXT NOT NULL,               -- relative to files/
    uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS interviews (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id      INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    date        TEXT,
    stage       TEXT,
    with_whom   TEXT,
    notes       TEXT,
    outcome     TEXT
);
CREATE TABLE IF NOT EXISTS offers (
    job_id            INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    salary            REAL,
    currency          TEXT,
    period            TEXT,                -- year | month
    bonus             TEXT,
    start_date        TEXT,
    vacation_days     INTEGER,
    benefits          TEXT,
    decision_deadline TEXT,
    notes             TEXT
);
"""
# Columns added after the first version: (name, type)
JOB_MIGRATIONS = [("jd_text", "TEXT"), ("applied_date", "TEXT"), ("prep_notes", "TEXT"),
                  ("rejected_date", "TEXT"), ("rejected_stage", "TEXT"), ("feedback", "TEXT"),
                  ("ats_score", "INTEGER"), ("ats_detail", "TEXT"),
                  ("starred", "INTEGER NOT NULL DEFAULT 0")]


def connect():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA)
    have = {r["name"] for r in conn.execute("PRAGMA table_info(jobs)")}
    for name, typ in JOB_MIGRATIONS:
        if name not in have:
            conn.execute(f"ALTER TABLE jobs ADD COLUMN {name} {typ}")
    return conn


def clean(payload, text_fields, num_fields, required=(), partial=False):
    """Validate an incoming dict. Returns (data, error)."""
    if not isinstance(payload, dict):
        return None, "Body must be a JSON object"
    data = {}
    for key in text_fields:
        if key in payload:
            val = "" if payload[key] is None else str(payload[key]).strip()
            data[key] = val or None
    for key, cast in num_fields.items():
        if key in payload:
            val = payload[key]
            if val in (None, ""):
                data[key] = None
            else:
                try:
                    data[key] = cast(val)
                except (TypeError, ValueError):
                    return None, f"{key} must be a number"
    if data.get("score") is not None and not 0 <= data["score"] <= 5:
        return None, "score must be between 0 and 5"
    if data.get("status") and data["status"] not in STATUSES:
        return None, f"status must be one of: {', '.join(STATUSES)}"
    for key in DATE_FIELDS | {"date", "start_date", "decision_deadline"}:
        if data.get(key) and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", data[key]):
            return None, f"{key} must be YYYY-MM-DD"
    if data.get("url") and not re.match(r"https?://", data["url"]):
        return None, "url must start with http:// or https://"
    if not partial:
        for req in required:
            if not data.get(req):
                return None, f"{req} is required"
    return data, None


def safe_name(name):
    name = os.path.basename(name or "file")
    name = re.sub(r"[^A-Za-z0-9._ -]", "_", name).strip(" .") or "file"
    return name[:120]


def job_cv_path(conn, job_id):
    row = conn.execute(
        "SELECT path FROM documents WHERE job_id = ? AND kind = 'cv' ORDER BY id DESC LIMIT 1", (job_id,)
    ).fetchone()
    return os.path.join(FILES, row["path"]) if row else None


class Handler(BaseHTTPRequestHandler):
    server_version = "JobTracker/2.0"

    # ---------- helpers ----------
    def send_json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, full, ctype=None, inline_name=None):
        ctype = ctype or mimetypes.guess_type(full)[0] or "application/octet-stream"
        if ctype.startswith("text/") and "charset" not in ctype:
            ctype += "; charset=utf-8"
        with open(full, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        if inline_name:
            self.send_header("Content-Disposition", f'inline; filename="{inline_name}"')
        self.end_headers()
        self.wfile.write(body)

    def read_body(self, limit):
        length = int(self.headers.get("Content-Length") or 0)
        if length > limit:
            return None
        return self.rfile.read(length)

    def read_json(self):
        raw = self.read_body(2_000_000)
        try:
            return json.loads(raw or b"{}")
        except (json.JSONDecodeError, TypeError):
            return None

    def log_message(self, fmt, *args):
        if self.path.startswith("/api/"):
            super().log_message(fmt, *args)

    def route(self):
        return [p for p in urlparse(self.path).path.split("/") if p]

    # ---------- GET ----------
    def do_GET(self):
        parts = self.route()
        if parts == ["api", "state"]:
            with connect() as conn:
                jobs = [dict(r) for r in conn.execute("SELECT * FROM jobs ORDER BY score DESC, id")]
                docs = [dict(r) for r in conn.execute("SELECT id, job_id, kind, name, uploaded_at FROM documents ORDER BY id")]
                interviews = [dict(r) for r in conn.execute("SELECT * FROM interviews ORDER BY date, id")]
                offers = [dict(r) for r in conn.execute("SELECT * FROM offers")]
            for j in jobs:
                j["ats_detail"] = json.loads(j["ats_detail"]) if j.get("ats_detail") else None
            return self.send_json({"jobs": jobs, "documents": docs, "interviews": interviews,
                                   "offers": offers, "statuses": STATUSES})
        if len(parts) == 2 and parts[0] == "files" and parts[1].isdigit():
            with connect() as conn:
                row = conn.execute("SELECT name, path FROM documents WHERE id = ?", (int(parts[1]),)).fetchone()
            full = os.path.realpath(os.path.join(FILES, row["path"])) if row else ""
            if not row or not full.startswith(os.path.realpath(FILES) + os.sep) or not os.path.isfile(full):
                return self.send_json({"error": "File not found"}, 404)
            ctype = "text/plain" if full.lower().endswith(".md") else None
            if full.lower().endswith((".html", ".htm")):
                ctype = "text/plain"  # show uploaded HTML as source, never run it
            return self.send_file(full, ctype, safe_name(row["name"]))
        if len(parts) >= 2 and parts[0] == "report":
            rel = unquote("/".join(parts[1:]))
            full = os.path.realpath(os.path.join(BASE, "..", rel))
            if not full.startswith(REPORTS + os.sep) or not full.endswith(".md") or not os.path.isfile(full):
                return self.send_json({"error": "Report not found"}, 404)
            return self.send_file(full, "text/plain")
        return self.serve_static(urlparse(self.path).path)

    def serve_static(self, path):
        rel = "index.html" if path in ("", "/") else unquote(path).lstrip("/")
        full = os.path.realpath(os.path.join(STATIC, rel))
        if not full.startswith(os.path.realpath(STATIC) + os.sep) or not os.path.isfile(full):
            self.send_response(404)
            self.end_headers()
            return
        self.send_file(full)

    # ---------- POST ----------
    def do_POST(self):
        parts = self.route()
        if parts == ["api", "jobs"]:
            data, err = clean(self.read_json(), JOB_TEXT, JOB_NUM, required=("company", "position"))
            if err:
                return self.send_json({"error": err}, 400)
            data.setdefault("status", "To review")
            with connect() as conn:
                cols, marks = ", ".join(data), ", ".join("?" for _ in data)
                cur = conn.execute(f"INSERT INTO jobs ({cols}) VALUES ({marks})", list(data.values()))
                row = conn.execute("SELECT * FROM jobs WHERE id = ?", (cur.lastrowid,)).fetchone()
            return self.send_json(dict(row), 201)

        if len(parts) == 4 and parts[:2] == ["api", "jobs"] and parts[2].isdigit():
            job_id, action = int(parts[2]), parts[3]
            with connect() as conn:
                job = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not job:
                return self.send_json({"error": "Job not found"}, 404)
            if action == "documents":
                return self.upload(job_id)
            if action == "ats":
                return self.run_ats(dict(job))
            if action == "fetch-jd":
                return self.fetch_jd(dict(job))
            if action == "interviews":
                data, err = clean(self.read_json(), INTERVIEW_TEXT, {})
                if err:
                    return self.send_json({"error": err}, 400)
                with connect() as conn:
                    cols = ", ".join(["job_id", *data])
                    marks = ", ".join("?" for _ in range(len(data) + 1))
                    cur = conn.execute(f"INSERT INTO interviews ({cols}) VALUES ({marks})", [job_id, *data.values()])
                    row = conn.execute("SELECT * FROM interviews WHERE id = ?", (cur.lastrowid,)).fetchone()
                return self.send_json(dict(row), 201)
        return self.send_json({"error": "Not found"}, 404)

    def upload(self, job_id):
        kind = self.headers.get("X-Kind", "other")
        name = safe_name(unquote(self.headers.get("X-Filename", "file")))
        ext = os.path.splitext(name)[1].lower()
        if kind not in DOC_KINDS:
            return self.send_json({"error": "kind must be cv, letter or other"}, 400)
        if ext not in DOC_EXTS:
            return self.send_json({"error": f"Allowed file types: {', '.join(sorted(DOC_EXTS))}"}, 400)
        raw = self.read_body(MAX_UPLOAD)
        if raw is None:
            return self.send_json({"error": "File too large (max 25 MB)"}, 413)
        if not raw:
            return self.send_json({"error": "Empty file"}, 400)
        if kind in ("cv", "letter"):  # one current CV and one current letter per job
            with connect() as conn:
                for old in conn.execute("SELECT id, path FROM documents WHERE job_id = ? AND kind = ?", (job_id, kind)).fetchall():
                    try:
                        os.remove(os.path.join(FILES, old["path"]))
                    except OSError:
                        pass
                    conn.execute("DELETE FROM documents WHERE id = ?", (old["id"],))
                if kind == "cv":
                    conn.execute("UPDATE jobs SET ats_score = NULL, ats_detail = NULL WHERE id = ?", (job_id,))
        folder = os.path.join(FILES, str(job_id))
        os.makedirs(folder, exist_ok=True)
        stem, n = os.path.splitext(name)[0], 1
        while os.path.exists(os.path.join(folder, name)):
            n += 1
            name = f"{stem}-{n}{ext}"
        with open(os.path.join(folder, name), "wb") as f:
            f.write(raw)
        with connect() as conn:
            cur = conn.execute("INSERT INTO documents (job_id, kind, name, path) VALUES (?,?,?,?)",
                               (job_id, kind, name, f"{job_id}/{name}"))
            row = conn.execute("SELECT id, job_id, kind, name, uploaded_at FROM documents WHERE id = ?", (cur.lastrowid,)).fetchone()
        return self.send_json(dict(row), 201)

    def run_ats(self, job):
        if not (job.get("jd_text") or "").strip():
            return self.send_json({"error": "Add the job requirements first (fetch them from the link or paste them)."}, 400)
        with connect() as conn:
            cv = job_cv_path(conn, job["id"])
        if not cv:
            return self.send_json({"error": "Upload a CV for this job first."}, 400)
        text = ats.doc_text(cv)
        if not text.strip():
            return self.send_json({"error": "Could not read text from the CV file (use PDF, HTML, MD, TXT or DOCX)."}, 400)
        result = ats.match(job["jd_text"], text)
        if result["score"] is None:
            return self.send_json({"error": "No recognisable skills found in the job text."}, 400)
        with connect() as conn:
            conn.execute("UPDATE jobs SET ats_score = ?, ats_detail = ?, updated_at = datetime('now') WHERE id = ?",
                         (result["score"], json.dumps(result), job["id"]))
        return self.send_json(result)

    def fetch_jd(self, job):
        url = job.get("url") or ""
        if not re.match(r"https?://", url):
            return self.send_json({"error": "This job has no link to fetch from."}, 400)
        if not (shutil.which("node") and os.path.isfile(FETCH_JD)):
            return self.send_json({"error": "career-ops fetch-jd.mjs not available; paste the text instead."}, 400)
        try:
            out = subprocess.run(["node", FETCH_JD, url], capture_output=True, text=True, timeout=60,
                                 cwd=os.path.dirname(FETCH_JD))
        except subprocess.TimeoutExpired:
            return self.send_json({"error": "Fetching timed out; paste the text instead."}, 504)
        text = (out.stdout or "").strip()
        if out.returncode != 0 or not text:
            return self.send_json({"error": "This job board can't be read automatically; paste the requirements instead."}, 422)
        with connect() as conn:
            conn.execute("UPDATE jobs SET jd_text = ?, ats_score = NULL, ats_detail = NULL, updated_at = datetime('now') WHERE id = ?",
                         (text, job["id"]))
        return self.send_json({"jd_text": text})

    # ---------- PUT ----------
    def do_PUT(self):
        parts = self.route()
        if len(parts) == 3 and parts[:2] == ["api", "jobs"] and parts[2].isdigit():
            data, err = clean(self.read_json(), JOB_TEXT, JOB_NUM, partial=True)
            if err:
                return self.send_json({"error": err}, 400)
            if not data:
                return self.send_json({"error": "Nothing to update"}, 400)
            if data.get("status") == "Applied":
                data.setdefault("applied_date", date.today().isoformat())
            if data.get("status") == "Rejected":
                data.setdefault("rejected_date", date.today().isoformat())
            if "jd_text" in data:
                data["ats_score"] = data["ats_detail"] = None
            return self.update("jobs", "id", int(parts[2]), data, touch=True)
        if len(parts) == 3 and parts[:2] == ["api", "interviews"] and parts[2].isdigit():
            data, err = clean(self.read_json(), INTERVIEW_TEXT, {}, partial=True)
            if err:
                return self.send_json({"error": err}, 400)
            return self.update("interviews", "id", int(parts[2]), data)
        if len(parts) == 3 and parts[:2] == ["api", "offers"] and parts[2].isdigit():
            job_id = int(parts[2])
            data, err = clean(self.read_json(), OFFER_TEXT, OFFER_NUM, partial=True)
            if err:
                return self.send_json({"error": err}, 400)
            if data.get("period") and data["period"] not in ("year", "month"):
                return self.send_json({"error": "period must be year or month"}, 400)
            with connect() as conn:
                if not conn.execute("SELECT 1 FROM jobs WHERE id = ?", (job_id,)).fetchone():
                    return self.send_json({"error": "Job not found"}, 404)
                conn.execute("INSERT OR IGNORE INTO offers (job_id, currency, period) VALUES (?, 'EUR', 'year')", (job_id,))
            return self.update("offers", "job_id", job_id, data) if data else self.send_json({"job_id": job_id})
        return self.send_json({"error": "Not found"}, 404)

    def update(self, table, key, value, data, touch=False):
        if not data:
            return self.send_json({"error": "Nothing to update"}, 400)
        sets = ", ".join(f"{k} = ?" for k in data) + (", updated_at = datetime('now')" if touch else "")
        with connect() as conn:
            cur = conn.execute(f"UPDATE {table} SET {sets} WHERE {key} = ?", [*data.values(), value])
            if cur.rowcount == 0:
                return self.send_json({"error": "Not found"}, 404)
            row = dict(conn.execute(f"SELECT * FROM {table} WHERE {key} = ?", (value,)).fetchone())
        if "ats_detail" in row:
            row["ats_detail"] = json.loads(row["ats_detail"]) if row["ats_detail"] else None
        return self.send_json(row)

    # ---------- DELETE ----------
    def do_DELETE(self):
        parts = self.route()
        if len(parts) != 3 or parts[0] != "api" or not parts[2].isdigit():
            return self.send_json({"error": "Not found"}, 404)
        kind, rid = parts[1], int(parts[2])
        with connect() as conn:
            if kind == "jobs":
                shutil.rmtree(os.path.join(FILES, str(rid)), ignore_errors=True)
                cur = conn.execute("DELETE FROM jobs WHERE id = ?", (rid,))
            elif kind == "documents":
                row = conn.execute("SELECT job_id, kind, path FROM documents WHERE id = ?", (rid,)).fetchone()
                if row:
                    try:
                        os.remove(os.path.join(FILES, row["path"]))
                    except OSError:
                        pass
                    if row["kind"] == "cv":
                        conn.execute("UPDATE jobs SET ats_score = NULL, ats_detail = NULL WHERE id = ?", (row["job_id"],))
                cur = conn.execute("DELETE FROM documents WHERE id = ?", (rid,))
            elif kind == "interviews":
                cur = conn.execute("DELETE FROM interviews WHERE id = ?", (rid,))
            else:
                return self.send_json({"error": "Not found"}, 404)
        if cur.rowcount == 0:
            return self.send_json({"error": "Not found"}, 404)
        return self.send_json({"deleted": rid})


def main():
    parser = argparse.ArgumentParser(description="Local job tracker")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    os.makedirs(FILES, exist_ok=True)
    connect().close()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"Job Tracker running at http://127.0.0.1:{args.port}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
