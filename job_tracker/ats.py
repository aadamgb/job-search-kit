"""ATS-style keyword match between a job description and a CV document.

Extracts the keywords an applicant-tracking system would screen for (known skills,
tools, standards and acronyms found in the job text) and checks which of them
appear in the CV. Diagnostic only: it measures wording overlap, not real ability.
"""
import html
import re
import shutil
import subprocess
import zipfile

# canonical keyword -> extra spellings that also count as a match in the CV
VOCAB = {
    # programming & software
    "python": [], "c++": ["c/c++", "cpp"], "c": ["c/c++", "in c "], "matlab": [], "simulink": [],
    "julia": [], "sql": [], "lua": [], "bash": [], "linux": ["embedded linux"], "git": ["gitlab", "github"],
    "ci/cd": ["continuous integration", "gitlab-ci"], "docker": [], "pytest": [],
    "automated testing": ["test automation", "automation of", "automated tests"],
    "test automation": ["automated testing", "automation of", "automated tests"],
    "ros": ["ros2", "ros node"], "ros2": [], "px4": [], "opencv": [], "pytorch": [], "tensorflow": [],
    "labview": [], "excel": [], "yaml": [], "json": [],
    # control, GNC, robotics, ML
    "control theory": ["control systems", "controller", "controllers", "control engineering"],
    "control systems": ["control theory", "controller", "controllers"],
    "state-space": ["state space", "linear systems"], "robust control": ["optimal and robust control"],
    "digital control": [], "model predictive control": ["mpc"], "mpc": ["model predictive control"],
    "kalman filter": [], "estimation": [], "gnc": ["guidance, navigation", "guidance navigation"],
    "flight dynamics": ["flight mechanics"],
    "flight mechanics": ["flight dynamics"], "orbital mechanics": [], "dynamics": [],
    "simulation": ["simulator"], "modelling": ["modeling", "modelling"], "modeling": ["modelling"],
    "reinforcement learning": ["rl policies", "rl "], "machine learning": ["neural network", "reinforcement learning"],
    "deep learning": ["neural network"], "multi-agent": ["marl"], "robotics": ["robot"],
    "autonomous systems": ["autonomous"], "drones": ["drone", "uav", "quadrotor"], "uav": ["drone", "quadrotor"],
    # test & verification
    "hil": ["hardware-in-the-loop", "hardware in the loop"], "hardware-in-the-loop": ["hil"],
    "sil": ["software-in-the-loop"], "mil": ["model-in-the-loop"],
    "verification": ["verifying", "validation"], "validation": ["validated", "validate"],
    "requirements": ["requirement"], "systems engineering": ["system engineering"],
    "integration": ["integrated", "integrating"], "ait": ["assembly, integration"], "testing": ["test", "tests"],
    "embedded systems": ["embedded", "stm32", "microcontroller"], "embedded": ["stm32", "microcontroller"],
    "rtos": [], "stm32": [], "fpga": [], "avionics": [], "telemetry": [],
    # safety & quality
    "risk assessment": [], "risk management": ["risk assessment"], "safety": ["safety-critical"],
    "safety-critical": [], "hse": [], "root cause analysis": [], "fmea": [], "fmeca": [], "fdir": [],
    "fault tree analysis": [], "reliability": [], "quality": [], "iso 26262": [], "aspice": [],
    "sotif": [], "ecss": [], "do-178c": [], "osha": [], "audits": ["audit"], "compliance": [],
    # mechanical / thermal / propulsion / energy
    "thermodynamics": [], "fluid dynamics": ["fluid mechanics"], "fluid mechanics": ["fluid dynamics"],
    "heat transfer": [], "propulsion": [], "turbomachinery": [], "cryogenic": [], "cad": ["solidworks"],
    "solidworks": [], "fea": ["finite element"], "cfd": [], "structures": ["structural"],
    "thermal": [], "mechanical": [], "electrical": ["electronics"], "electronics": [],
    "drilling": [], "well operations": ["well ops"], "well intervention": [], "subsea": [], "offshore": [], "petroleum": [], "data analysis": ["analyse data", "analyze data", "data processing"],
    "data processing": ["process data", "process engineering data", "post-processed"],
    "logistics": [], "field operations": ["field campaigns", "launch campaign"],
    "project management": [], "satellite": ["spacecraft"], "spacecraft": ["satellite"],
    # languages
    "english": [], "german": [], "french": [], "arabic": [], "spanish": [], "norwegian": [], "swedish": [],
}

# uppercase tokens that are ordinary words, not skills
NOT_ACRONYMS = {
    "A", "I", "AN", "AND", "OR", "THE", "WE", "YOU", "OUR", "TO", "OF", "IN", "ON", "FOR", "WITH", "IS",
    "ARE", "BE", "AS", "AT", "BY", "IT", "US", "ALL", "NEW", "WHAT", "WHO", "WHY", "HOW", "NICE", "HAVE",
    "LOVE", "JOIN", "ABOUT", "ROLE", "YOUR", "CV", "EU", "EEA", "UK", "USA", "UAE", "OK", "AM", "PM",
    "FAQ", "HR", "KEY", "NB", "PS", "MUST", "CEO", "CTO", "LLC", "GMBH", "SAS", "SA", "INC", "LTD", "ID", "JR", "SR", "TBD", "ASAP",
}


def doc_text(path):
    """Plain text of a CV/letter file (pdf, html, md, txt, docx)."""
    low = path.lower()
    try:
        if low.endswith(".pdf"):
            if not shutil.which("pdftotext"):
                return ""
            out = subprocess.run(["pdftotext", "-layout", path, "-"], capture_output=True, text=True, timeout=30)
            return out.stdout
        if low.endswith(".docx"):
            xml = zipfile.ZipFile(path).read("word/document.xml").decode("utf-8", "ignore")
            return html.unescape(re.sub(r"<[^>]+>", " ", xml))
        with open(path, encoding="utf-8", errors="ignore") as f:
            text = f.read()
        if low.endswith((".html", ".htm")):
            text = html.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"(?s)<(script|style).*?</\1>", " ", text)))
        return text
    except (OSError, zipfile.BadZipFile, subprocess.SubprocessError):
        return ""


def _norm(text):
    text = re.sub(r"([a-z])-\n\s*([a-z])", r"\1\2", text)  # re-join words hyphenated at line breaks
    text = text.replace("‐", "-").replace("–", "-").replace("—", "-").replace("’", "'")
    return " " + re.sub(r"\s+", " ", text.lower()) + " "


def _has(norm_text, term):
    pattern = r"(?<![a-z0-9+])" + re.escape(term.strip()) + r"(?![a-z0-9+])"
    return re.search(pattern, norm_text) is not None


def extract_keywords(jd):
    norm = _norm(jd)
    found = [k for k in VOCAB if _has(norm, k)]
    # drop a generic keyword when a more specific one containing it was found
    found = [k for k in found if not any(k != o and len(o) > len(k) and _has(" " + o + " ", k) for o in found)]
    # synonyms (e.g. "hil" / "hardware-in-the-loop") count once
    kept = []
    for k in found:
        if not any(k in VOCAB.get(o, []) or o in VOCAB.get(k, []) for o in kept):
            kept.append(k)
    found = kept
    seen = {k.lower() for k in found} | {s for k in found for s in VOCAB.get(k, [])}
    for line in jd.splitlines():
        letters = [c for c in line if c.isalpha()]
        if letters and sum(c.isupper() for c in letters) / len(letters) > 0.6 and len(line.split()) > 2:
            continue  # SHOUTED HEADING LINE, not a skill
        for tok in re.findall(r"\b[A-Z][A-Z0-9]{1,5}(?:[-/][A-Z0-9]{1,6})?\b", line):
            if tok in NOT_ACRONYMS or tok.lower() in seen:
                continue
            seen.add(tok.lower())
            found.append(tok)
    return found


def match(jd, cv_text):
    keywords = extract_keywords(jd)
    norm_cv = _norm(cv_text)
    present, missing = [], []
    for k in keywords:
        spellings = [k.lower()] + VOCAB.get(k, [])
        (present if any(_has(norm_cv, s) for s in spellings) else missing).append(k)
    score = round(100 * len(present) / len(keywords)) if keywords else None
    return {"score": score, "present": present, "missing": missing, "total": len(keywords)}
