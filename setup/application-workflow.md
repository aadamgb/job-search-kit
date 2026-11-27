
### "application <company or tracker job>" — tailored LaTeX CV (+ letter) into the job tracker

Use the LaTeX CV templates and the local job tracker of this kit instead of the career-ops HTML/PDF pipeline for applications.

- Paths (relative to `career-ops/`): CVs in `../CV/<company_slug>/`; templates in `../CV/templates/`;
  automation script `../CV/make_application.py`; tracker (web + SQLite) in `../job_tracker/`
  (start with `../job_tracker/start.sh`, API on http://127.0.0.1:8765).
- Steps:
  1. `python3 ../CV/make_application.py list` → find the tracker job id.
  2. `python3 ../CV/make_application.py new <id>` → creates the folder, `cv_<role>.tex`,
     `cover_letter_<role>.tex` and `jd_<role>.md`; sets the job to Applying.
  3. Tailor `cv_<role>.tex` to the JD: title line, Profile, Core Competencies rows (one line each),
     bullet emphasis and the most relevant courses. Use ONLY facts from `cv.md` and what the candidate
     says in the conversation; never invent skills, numbers or authorship. Keep work experience
     newest-first and job titles identical to `cv.md`. One page, A4.
     Space/aerospace/defence roles get the Publications section (`\publicationstrue`, set
     automatically by `new`); trim less relevant entries to fit one page.
  4. Only if asked: fill the cover letter (it is skipped by the build while it contains TODO).
     Default style: short intro with degrees, then blue question headings (`\q{...}`) such as
     "Why would I like to join <company>?", "What drives me?", "What can differentiate me?",
     "What would I like to achieve?"; quote the company's own words from the JD; be honest about
     gaps; humble close ("Thank you for your time. Yours sincerely,"). One page.
  5. `python3 ../CV/make_application.py build <id>` → compiles, uploads to the tracker, prints the
     ATS % and missing keywords. Report the missing ones to the candidate; never add a skill they
     have not confirmed.
- Never submit an application for the candidate; they review and send it themselves.
