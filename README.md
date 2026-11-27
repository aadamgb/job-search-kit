# Job Search Kit

A local job-search setup that works with [Claude Code](https://claude.com/claude-code):

- **[career-ops](https://github.com/career-ops-hq/career-ops)** (cloned separately): AI agent that scans job boards, evaluates and scores offers against your CV.
- **Job tracker** (`job_tracker/`): a local website + SQLite database to track jobs by status (To review → Evaluated → Applying → Applied → Interview → Offer / Rejected), with filters, starred jobs, tailored CV/letter previews, an ATS keyword match, interview prep notes and offer comparison.
- **LaTeX CV & cover letter templates** (`CV/`) + `make_application.py`, which creates a tailored CV and letter for any tracked job, compiles them and uploads them to the tracker.

Everything runs on your computer. Your data never leaves it unless you share it.

## Requirements

- Linux or macOS (Windows: use WSL)
- Python 3.10+ (standard library only for the tracker)
- Node.js 18+ (for career-ops)
- A LaTeX distribution with `latexmk` (e.g. `sudo apt install texlive-full latexmk`, or MacTeX) and `pdfinfo` (`poppler-utils`)
- [Claude Code](https://claude.com/claude-code)

## Setup

```bash
git clone <this-repo-url> job-search-kit
cd job-search-kit
git clone https://github.com/career-ops-hq/career-ops.git
cd career-ops && npm install && cd ..
```

The folder layout must stay like this (the tracker and the script find each other by relative paths):

```
job-search-kit/
├── career-ops/      # cloned above, your personal data lives here (git-ignored)
├── job_tracker/     # local website + database
├── CV/              # templates + make_application.py; one folder per company is created here
├── setup/
└── photo.jpg        # your CV photo (optional, git-ignored)
```

### 1. Onboard career-ops
Open Claude Code inside `career-ops/` and say **"set up my profile"**. It will ask for your CV, target roles, locations and salary and create `cv.md`, `config/profile.yml`, `modes/_profile.md` and `portals.yml`.

### 2. Add the application workflow
```bash
cat setup/application-workflow.md >> career-ops/modes/_custom.md
```
This teaches the agent the `application <job>` workflow: a tailored LaTeX CV and cover letter for a tracked job.

### 3. Make the CV templates yours
Edit `CV/templates/cv_template.tex` and `CV/templates/cover_letter_template.tex`: replace "Your Name", contact details and the example sections with your own (or ask Claude to fill them from your `cv.md`). Put your photo at `job-search-kit/photo.jpg`, or remove the photo block.

### 4. Start the tracker
```bash
./job_tracker/start.sh
```
Opens http://127.0.0.1:8765. The database (`job_tracker/jobs.db`) is created empty on first run.

## Daily use (in Claude Code, inside `career-ops/`)

- **"Find jobs in <country/sector> that match my profile and add them to the tracker"**
- Paste a job URL: **"evaluate this offer and add it to the tracker"**
- **"application <company>"**: tailored CV + cover letter, compiled and uploaded to the tracker with an ATS score
- **"prepare me for the interview at <company>"**

Manual commands:

```bash
python3 CV/make_application.py list          # jobs in the tracker
python3 CV/make_application.py new <id>      # create tailored CV/letter files
python3 CV/make_application.py build <id>    # compile + upload + ATS check
```

## Rules the agent follows

- Your CV content comes only from `cv.md` and what you tell it. Keywords are rephrased, never invented.
- It never submits an application for you: you review and send everything yourself.

## Privacy

Your CV, tracker database, generated documents and photo are git-ignored. Before pushing a fork, run `git status` and check that no personal file is listed.
