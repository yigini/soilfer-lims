"""Subtitle timing and chapter paths shared by the recorder and field guide."""

from pathlib import Path

HERE = Path(__file__).resolve().parent
NAMES = [
    "explainer",
    "finding-your-way",
    "setup",
    "one-sample",
    "receive-a-box",
    "preparation",
    "start-a-run",
    "import-and-spectra",
    "failed-checks",
    "review",
    "certificates",
    "data-results",
    "equipment",
    "simple-version",
]


def destination(n):
    return HERE.parent / ("tutorial/" + n + "-" + NAMES[int(n)] if n != "00" else "explainer")


def split_lines(text):
    if len(text) <= 42:
        return text
    parts = [
        (abs(len(text) - 2 * i) + (9 if text[i - 1 : i] in ".," and i < len(text) / 2 else 0), i)
        for i, ch in enumerate(text)
        if ch == " " and max(i, len(text) - i - 1) <= 42
    ]
    if not parts:
        return None
    i = min(parts)[1]
    return text[:i] + "\n" + text[i + 1 :]


def clock(t, sep=","):
    s, ms = divmod(round(t * 1000), 1000)
    return f"{s//3600:02}:{s//60%60:02}:{s%60:02}{sep}{ms:03}"
