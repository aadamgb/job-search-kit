#!/usr/bin/env python3
"""Set up, build and upload a tailored application (CV + cover letter) for a tracker job.

Workflow
  1. python3 make_application.py new <job_id>
       Creates CV/<company_slug>/ with cv_<role>.tex, cover_letter_<role>.tex (from
       templates/) and jd_<role>.md (the job description stored in the tracker).
  2. Tailor the two .tex files to the job description (by hand or with Claude).
  3. python3 make_application.py build <job_id>
       Compiles both PDFs, checks they are one page, uploads them to the job in the
       tracker (CV + Letter cards) and prints the ATS match with missing keywords.

  python3 make_application.py list    shows tracker jobs with their ids.

Needs the job tracker running (job_tracker/start.sh) for steps that talk to it.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATES = os.path.join(HERE, "templates")
API = os.environ.get("JOB_TRACKER_URL", "http://127.0.0.1:8765")


# ---------------------------------------------------------------- helpers
def api(method, path, body=None, headers=None):
    req = urllib.request.Request(API + path, method=method, data=body, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            return json.loads(res.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("error", str(e))
        except ValueError:
            msg = str(e)
        sys.exit(f"Tracker error: {msg}")
    except urllib.error.URLError:
        sys.exit(f"Job tracker not reachable at {API}. Start it with job_tracker/start.sh")


def get_job(job_id):
    state = api("GET", "/api/state")
    job = next((j for j in state["jobs"] if j["id"] == job_id), None)
    if not job:
        sys.exit(f"No job with id {job_id}. Run: python3 make_application.py list")
    return job


def slug(text, sep="_", maxlen=40):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"\(.*?\)", " ", text.lower())
    words = [w for w in re.split(r"[^a-z0-9]+", text) if w]
    out = []
    for w in words:  # cut on a word boundary, never mid-word
        if out and len(sep.join(out + [w])) > maxlen:
            break
        out.append(w)
    return sep.join(out) or "job"


def tex_escape(text):
    for a, b in (("\\", r"\textbackslash{}"), ("&", r"\&"), ("%", r"\%"), ("$", r"\$"),
                 ("#", r"\#"), ("_", r"\_"), ("{", r"\{"), ("}", r"\}")):
        text = text.replace(a, b)
    return text


SPACE_WORDS = ("space", "aerospace", "satellite", "rocket", "launch", "defence", "defense", "orbital", "aviation")


def is_space_role(job):
    """Space/aerospace roles get the Publications section in the CV."""
    text = " ".join(str(job.get(k) or "") for k in ("field", "company", "position")).lower()
    return any(w in text for w in SPACE_WORDS)


def paths(job):
    folder = os.path.join(HERE, slug(job["company"]))
    role = slug(job["position"], maxlen=30)
    return folder, f"cv_{role}", f"cover_letter_{role}", f"jd_{role}.md"


def pages(pdf):
    # The PDF can still be settling on disk right after latexmk; retry briefly.
    for _ in range(5):
        out = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout
        m = re.search(r"Pages:\s+(\d+)", out)
        if m:
            return int(m.group(1))
        time.sleep(0.5)
    return None


def compile_tex(folder, name):
    tex = os.path.join(folder, name + ".tex")
    if not os.path.isfile(tex):
        return None
    subprocess.run(["latexmk", "-pdf", "-interaction=nonstopmode", "-silent", name + ".tex"],
                   cwd=folder, capture_output=True)
    subprocess.run(["latexmk", "-c", name + ".tex"], cwd=folder, capture_output=True)
    for junk in (name + ".synctex.gz",):
        try:
            os.remove(os.path.join(folder, junk))
        except OSError:
            pass
    pdf = os.path.join(folder, name + ".pdf")
    return pdf if os.path.isfile(pdf) else None


def upload(job_id, pdf, kind):
    with open(pdf, "rb") as f:
        data = f.read()
    return api("POST", f"/api/jobs/{job_id}/documents", data,
               {"X-Kind": kind, "X-Filename": os.path.basename(pdf), "Content-Type": "application/pdf"})


# ---------------------------------------------------------------- commands
def cmd_list(_):
    state = api("GET", "/api/state")
    for j in sorted(state["jobs"], key=lambda j: -(j["score"] or 0)):
        if j["status"] in ("Discarded", "Rejected"):
            continue
        print(f"{j['id']:>4}  {j['score'] or '-':>4}  {j['status']:<10}  {j['company']} — {j['position']}")


def cmd_new(args):
    job = get_job(args.job_id)
    folder, cv, letter, jd = paths(job)
    os.makedirs(folder, exist_ok=True)
    location = ", ".join(x for x in (job.get("city"), job.get("country")) if x) or "—"
    values = {
        "{{COMPANY}}": job["company"], "{{ROLE}}": job["position"], "{{LOCATION}}": location,
        "{{COMPANY_TEX}}": tex_escape(job["company"]), "{{ROLE_TEX}}": tex_escape(job["position"]),
        "{{LOCATION_TEX}}": tex_escape(location), "{{CV_FILE}}": cv, "{{LETTER_FILE}}": letter,
        "{{DATE}}": date.today().strftime("%-d %B %Y"),
        "{{PUBLICATIONS}}": r"\publicationstrue" if is_space_role(job) else r"\publicationsfalse",
    }
    for template, name in (("cv_template.tex", cv), ("cover_letter_template.tex", letter)):
        target = os.path.join(folder, name + ".tex")
        if os.path.exists(target):
            print(f"  kept     {os.path.relpath(target, HERE)} (already exists)")
            continue
        text = open(os.path.join(TEMPLATES, template), encoding="utf-8").read()
        for k, v in values.items():
            text = text.replace(k, v)
        open(target, "w", encoding="utf-8").write(text)
        print(f"  created  {os.path.relpath(target, HERE)}")
    jd_text = (job.get("jd_text") or "").strip()
    if not jd_text and job.get("url"):
        print("  fetching job description from the posting link…")
        jd_text = (api("POST", f"/api/jobs/{job['id']}/fetch-jd").get("jd_text") or "").strip()
    jd_path = os.path.join(folder, jd)
    with open(jd_path, "w", encoding="utf-8") as f:
        f.write(f"# {job['company']} — {job['position']}\n\nLink: {job.get('url') or '—'}\n\n{jd_text or '(no job description stored: paste it in the tracker)'}\n")
    print(f"  saved    {os.path.relpath(jd_path, HERE)}")
    api("PUT", f"/api/jobs/{job['id']}", json.dumps({"status": "Applying"}).encode(),
        {"Content-Type": "application/json"})
    print(f"\nJob #{job['id']} set to Applying. Next: tailor the .tex files, then run\n"
          f"  python3 make_application.py build {job['id']}")


def cmd_build(args):
    job = get_job(args.job_id)
    folder, cv, letter, _ = paths(job)
    if not os.path.isdir(folder):
        sys.exit(f"No folder {folder}. Run: python3 make_application.py new {job['id']}")
    ok = True
    for name, kind in ((cv, "cv"), (letter, "letter")):
        tex = os.path.join(folder, name + ".tex")
        if os.path.isfile(tex) and "TODO" in open(tex, encoding="utf-8").read():
            print(f"  · {name}.tex still has TODO placeholders: skipped (fill it in or delete it)")
            continue
        pdf = compile_tex(folder, name)
        if not pdf:
            print(f"  ✗ {name}.tex did not compile (open it in your LaTeX editor to see the error)")
            ok = False
            continue
        n = pages(pdf)
        print(f"  {'✓' if n == 1 else '!'} {name}.pdf — {n} page(s)" + ("" if n == 1 else " — trim it to one page"))
        if n != 1:
            ok = False
            continue  # never upload a document that is longer than one page
        if not args.no_upload:
            upload(job["id"], pdf, kind)
    if args.no_upload:
        return
    result = api("POST", f"/api/jobs/{job['id']}/ats")
    print(f"\nATS match: {result['score']}%  ({len(result['present'])}/{result['total']} keywords)")
    if result["missing"]:
        print("Missing:", ", ".join(result["missing"]))
    if not ok:
        sys.exit(1)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list", help="list tracker jobs and their ids")
    p = sub.add_parser("new", help="create the application folder from the templates")
    p.add_argument("job_id", type=int)
    p = sub.add_parser("build", help="compile, upload to the tracker and run the ATS check")
    p.add_argument("job_id", type=int)
    p.add_argument("--no-upload", action="store_true", help="only compile")
    args = ap.parse_args()
    {"list": cmd_list, "new": cmd_new, "build": cmd_build}[args.cmd](args)


if __name__ == "__main__":
    if not shutil.which("latexmk"):
        print("warning: latexmk not found; build will fail", file=sys.stderr)
    main()
