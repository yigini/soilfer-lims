"""Generate review scripts and offline training packs from the same five-language timeline."""

import json
import sys
import zipfile
from build import HERE, OUT, LANG, FONTS, title
from mix import PLAYER, captions
from narrate import destination
from week import build as checklists

PAGES = """launch/day-one-guide start/screen-tour admin/setup-wizard
reception/receive-one-sample reception/receive-consignment-box usage/preparation-and-custody
bench/enter-qc-and-evaluate bench/paste-or-import-results qc/handle-failed-qc-batch
review/review-and-select-reported-value review/amend-a-released-report usage/data-exchange
usage/equipment-inventory bench/shared-bench-and-returned-work""".split()
TASKS = [
    "Rehearse the journey from a loose label to a checked certificate, then plan the first five days.",
    "Find a bag by its field code and check whether it has reached reception.",
    "Choose the working mode, check the method and control settings and spot what still prevents opening.",
    "Match FIELD-2026-017 to its request and print two labels for the bag and tray.",
    "Check two bags against their Kobo records and decide when to set a bag aside.",
    "Read back a drying record and reconcile the masses before and after sieving.",
    "Enter the readings and check the blank, duplicate and reference soil before submission.",
    "Preview a file, check a pasted decimal and confirm a simulated spectrum matched one sample.",
    "Trace a failed instrument check to the affected results and record the manager’s decision.",
    "Compare two pH readings, justify the choice and check whether all tests have been accepted.",
    "Check a PDF, request an amendment and identify which published version to send.",
    "Apply approval filters and ask a viewer to reproduce and verify the download.",
    "Check calibration and trace a stock deduction to a reagent lot.",
    "Practise the handover from a shared workbench to the auditor in Simple mode.",
]
NUMBERS = [f"{i:02}" for i in range(14)]


def load(name):
    return json.loads((HERE / (name + ".json")).read_text())


def lessons():
    questions = load("ask1") | load("ask2")
    assert set(questions) == set(NUMBERS)
    result = []
    for i, n in enumerate(NUMBERS):
        j = load(n)
        j["help"] = PAGES[i] + ".md"
        assert (HERE.parents[1] / "book/src" / j["help"]).is_file()
        j["quiz"] = questions[n]
        assert all(len(j[field]) == len(LANG) for field in ("quiz", "title", "role"))
        assert all(len(q) == 4 and q[1] != q[2] for q in j["quiz"])
        assert len(j["scenes"]) == (12 if i else 19)
        assert all(len(s) == 7 and all(len(pair) == 2 for pair in s[2:]) for s in j["scenes"])
        result.append(j)
    return result


def stamp(t):
    return f"{t//60}:{t%60:02}"


def scripts(data):
    index = [
        "# SoilFER LIMS tutorial by role",
        "",
        "Version 1.28.1 · December 2026 · Demo Soil Lab",
        "",
        "Start with the [first-week explainer](../explainer/script.md) (3:18). Practise in a training copy with a colleague. Pause before each decision, compare with your local procedure and show each other the evidence you used.",
        "",
        "The offline player filters by role. Each chapter opens with a three-second title, includes a ten-second practice question and closes with a five-second manual card. All five versions have their own voice, captions and interface language.",
        "",
        "| Chapter | Audience | Length | Practice task |",
        "| --- | --- | ---: | --- |",
    ]
    for i, (n, j) in enumerate(zip(NUMBERS, data, strict=True)):
        dest = destination(n)
        dest.mkdir(exist_ok=True, parents=True)
        title = n + " · " + j["title"][0]
        if i:
            index.append(f'| [{title}]({dest.name}/script.md) | {j["role"][0]} | 2:08 | {TASKS[i]} |')
        end = 3 + len(j["scenes"]) * 10
        relative = "../../../" if i else "../../"
        lines = [
            "# " + title,
            "",
            f"SoilFER LIMS · Version 1.28.1, December 2026 · {stamp(end+5)} · Demo Soil Lab",
            "",
            TASKS[i],
            "",
            f'[Manual]({relative}book/src/{j["help"]}) · [Demo notes]({"../../" if i else "../"}README.md)',
            "",
            "Opening card at 0:00. The table gives each cue’s start and the corresponding capture or illustration. The final card begins at "
            + stamp(end)
            + ". The practice question below each script appears in the player.",
            "",
        ]
        for k, l in enumerate(LANG):
            (dest / (l + ".srt")).write_text(captions(n, l, j))
            lines += [
                "## " + FONTS[k] + " · " + j["title"][k],
                "",
                j["role"][k] + f" · [SRT]({l}.srt)",
                "",
                "| Time | Screen | Narration |",
                "| ---: | --- | --- |",
            ]
            for row, scene in enumerate(j["scenes"]):
                for h, voice in enumerate(scene[k + 2]):
                    assert "|" not in voice
                    lines.append(f"| {stamp(3+row*10+h*5)} | `{scene[h]}` | {voice} |")
            q, answer, _, reason = j["quiz"][k]
            lines += ["", "**" + q + "**", "", answer + " " + reason, ""]
        (dest / "script.md").write_text("\n".join(lines))
    (HERE.parent / "tutorial/index.md").write_text("\n".join(index) + "\n")


def page(data, language=None):
    html = (HERE / "player.html").read_text()
    for tag, obj in [
        ("__DATA__", data),
        ("__LANG__", LANG),
        ("__NAMES__", FONTS),
        ("__ONLY__", language),
    ]:
        html = html.replace(
            tag, json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
        )
    return html


def prepare(data):
    PLAYER.mkdir(parents=True, exist_ok=True)
    (PLAYER / "index.html").write_text(page(data))
    for l in LANG:
        for i, n in enumerate(NUMBERS):
            base = PLAYER / l
            base.mkdir(exist_ok=True)
            title(n, data[i], LANG.index(l)).save(base / (n + ".jpg"), quality=92, optimize=True)
            assert (
                (base / f"{n}-{l}.srt").read_text()
                == captions(n, l, data[i])
                == (destination(n) / (l + ".srt")).read_text()
            )
    checklists(PLAYER)


def archive(data, l=None):
    dest = OUT / ("SoilFER-LIMS-1.28.1-" + (l or "lab-training") + ".zip")
    with zipfile.ZipFile(dest.with_suffix(".partial"), "w") as bundle:
        bundle.writestr("index.html", page(data, l), compress_type=zipfile.ZIP_DEFLATED)
        for loc in ([l] if l else LANG):
            for ext in ("pdf", "html"):
                filename = f"week-{loc}.{ext}"
                bundle.write(PLAYER / filename, filename)
            for n in NUMBERS:
                for file in [f"{n}.jpg", f"{n}-{loc}.mp4", f"{n}-{loc}.srt"]:
                    bundle.write(PLAYER / loc / file, loc + "/" + file)
    dest.with_suffix(".partial").replace(dest)
    with zipfile.ZipFile(dest) as bundle:
        assert bundle.testzip() is None
        assert len(bundle.namelist()) == 1 + 44 * (1 if l else len(LANG))
    print(dest, dest.stat().st_size, flush=True)


if __name__ == "__main__":
    data = lessons()
    mode = sys.argv[1]
    if mode == "scripts":
        scripts(data)
    elif mode in ("zip", "player"):
        prepare(data)
        if mode == "zip":
            for l in [None] + LANG:
                archive(data, l)
    else:
        raise SystemExit("Choose scripts, player or zip")
