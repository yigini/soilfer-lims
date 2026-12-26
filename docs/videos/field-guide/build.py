"""Localize the lab rehearsal. Read genuine 100% Playwright captures and its timed script."""

import json, sys, os, time
from pathlib import Path
from fractions import Fraction
import av
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "recording"))
from artwork import face, set_text, point, land, INK, PAPER, GOLD, DARK, GRAY, RUST, W, H
from explainer import icon
from narrate import split_lines, clock

FILM = Path(os.environ["FILM"]).resolve()
OUT = FILM / "launch"
LANG = ["en", "fr", "pt", "es", "es-419"]
STILLS = OUT / "proof"
BUILD = OUT / "video"
for dest in (STILLS, BUILD):
    dest.mkdir(exist_ok=True, parents=True)
FPS = 30
FONTS = ["English", "Français", "Português", "Español · España", "Español · América Latina"]
TAGS = [
    "Lab rehearsal",
    "Exercice pratique",
    "Treino prático",
    "Práctica de laboratorio",
    "Práctica de laboratorio",
]
REPEAT = [
    "Try it together",
    "À vous de jouer",
    "Agora é a sua vez",
    "Practicad en pareja",
    "Practiquen en pareja",
]
MANUAL = ["User manual", "Manuel", "Manual", "Manual", "Manual"]
PROMPTS = [
    "One bag, two codes",
    "Un sac, deux codes",
    "Um saco, dois códigos",
    "Una bolsa, dos códigos",
    "Una bolsa, dos códigos",
]
SYMBOLS = [
    "field",
    "field",
    "flask",
    "bag",
    "field",
    "sieve",
    "flask",
    "grid",
    "bars",
    "pass",
    "report",
    "grid",
    "flask",
    "pass",
]
# Figures belong only to the particular rehearsal shown, never to policy.
NOTES = [
    ["FIELD-2026-017", "DEMO-26-0015", "KoboToolbox", " /   LIMS", "10 – 20", "1   /   5"],
    [
        "FIELD-2026-001",
        "DEMO-26-0001",
        "FIELD-2026-001",
        "DEMO-26-0001",
        "FIELD-2026-001",
        "DEMO-26-0001",
    ],
    ["pH  ·  H2O", "1 / 10", "pH  ·  H2O", "1 / 10", "6.42  ·  6.46", "Δ  0.04"],
    [
        "FIELD-2026-017",
        "DEMO-26-0015",
        "FIELD-2026-017",
        "DEMO-26-0015",
        "FIELD-2026-017",
        "DEMO-26-0015",
    ],
    ["KoboToolbox", "2 × 600 g", "2 × 600 g", "1 + 1", "2 × 600 g", "1 + 1"],
    ["DEMO-26-0002", "38 °C", "DEMO-26-0003", "35 g + 450 g", "35 g + 450 g", "485 g"],
    ["0007   /   0008", "Walkley–Black", "18.3   /   14.8", "g/kg", "18.3   /   18.5", "g/kg"],
    ["DEMO-26-0005", "20.4 mg/kg", "DEMO-26-0007", "0.38", "1   /   1", "λ"],
    ["P  ·  Olsen", "DEMO-26-0011", "22.4   ≠   31.8", "P  ·  Olsen", "22.4   ≠   31.8", "DEMO-26-0011"],
    ["DEMO-26-0005", "pH", "DEMO-26-0010", "6.42  /  6.46", "DEMO-26-0012", "10 / 10"],
    ["DEMO-26-0012", "V1", "0 – 20 cm", "1 + 1", "DEMO-26-0013", "V1  /  V2"],
    ["DEMO-26-0013", "XLSX", "DEMO-26-0013", "CSV", "DEMO-26-0013", "CSV  ·  V2"],
    ["01", "02", "01", "02", "25 L − 0.5 L", "24.5 L"],
    ["01", "02", "01", "02", "01", "02"],
]


def put(d, x, y, s, size=30, c=INK, w="Bold", a="lt"):
    d.text((x, y), s, font=face(size, w), fill=c, anchor=a)


def heading(d, text, x, y, width, size, lines=2, color=INK):
    while size > 14:
        f = face(size, "ExtraBold")
        rows = []
        for word in text.split():
            if rows and f.getlength(rows[-1] + " " + word) <= width:
                rows[-1] += " " + word
            else:
                rows.append(word)
        if len(rows) <= lines and max(f.getlength(r) for r in rows) <= width:
            break
        size -= 1
    return set_text(d, (x, y), text, size, width, color, "ExtraBold", int(0.22 * size))


def title(n, j, k, last=False):
    im = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(im)
    land(d, int(n))
    d.rectangle((95, 85, 110, 135), GOLD)
    put(d, 132, 84, "SoilFER LIMS", 50, INK, "ExtraBold")
    put(d, 1825, 100, "Version 1.28.1, December 2026", 29, GRAY, "Semibold", "rt")
    d.line((95, 181, 1825, 181), "#DCD3C6", 2)
    put(d, 96, 257, n + "    /   " + (MANUAL[k] if last else TAGS[k]).upper(), 31, RUST)
    d.line((96, 313, 196, 313), GOLD, 9)
    b = heading(d, j["title"][k], 92, 360, 1075, 87, 3, DARK)
    set_text(
        d,
        (96, b + 28),
        "github.com/yigini/soilfer-lims/tree/main/docs/book/src" if last else j["role"][k],
        32 if last else 38,
        1060,
        GRAY,
        "Semibold",
    )
    return im


def progress(im, n, j, k, i):
    d = ImageDraw.Draw(im)
    count = 2 * len(j["scenes"])
    d.rectangle((0, 0, W, 105), fill=INK)
    d.rectangle((51, 32, 62, 69), fill=GOLD)
    put(d, 82, 33, "SoilFER LIMS", 36, "white", "ExtraBold")
    put(d, 406, 38, n + "    /   " + j["title"][k], 31, "white", "Semibold")
    put(d, 1858, 35, f"{i//2+1:02}   /   {count//2:02}", 32, GOLD, "Bold", "rt")
    for dot in range(count // 2):
        a, b = [round(1920 * x / (count // 2)) for x in (dot, dot + 1)]
        d.rectangle((a, 105, b - 3, 115), GOLD if dot <= i // 2 else "#DDD4C8")


def lower(im, txt):
    d = ImageDraw.Draw(im)
    d.rectangle((0, 892, W, H), INK)
    rows = split_lines(txt)
    assert rows, txt
    for z, line in enumerate(rows.splitlines()):
        put(d, 960, (951 if "\n" in rows else 985) + z * 65, line, 49, "white", "Semibold", "mm")


def app(n, j, k, i, slug):
    src, key = slug.split("/") if "/" in slug else (n, slug)
    loc = LANG[k]
    path = FILM / loc / src
    screen = Image.open(path / (key + ".png")).convert("RGB")
    box = json.loads((path / "targets.json").read_text())[key]
    assert screen.size == (1920, 1080) and box
    x, y, w, h = [box[q] for q in ("x", "y", "width", "height")]
    # Show the location on the whole page and enlarge the relevant region.
    # A margin around the recorded bounds retains labels and nearby rows.
    zoom = min(1.81, 1270 / (w + 62), 674 / (h + 60))
    cw, ch = round(1324 / zoom), round(716 / zoom)
    x0 = max(0, min(1920 - cw, round(x + w / 2 - cw * 0.5)))
    y0 = max(0, min(1080 - ch, round(y + h / 2 - ch * 0.53)))
    crop = (x0, y0, x0 + cw, y0 + ch)
    pane = screen.crop(crop).resize((1324, 716), Image.Resampling.LANCZOS)
    coords = dict(
        x=501 + (x - x0) * 1324 / cw,
        y=145 + (y - y0) * 716 / ch,
        width=w * 1324 / cw,
        height=h * 716 / ch,
    )
    im = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(im)
    progress(im, n, j, k, i)
    # Continuous wide context and chapter-specific exercise notes.
    d.rectangle((495, 139, 1830, 866), "#DAD1C3")
    im.paste(pane, (501, 145))
    d.rectangle((42, 187, 438, 412), "#DAD1C3")
    im.paste(screen.resize((392, 221), Image.Resampling.LANCZOS), (44, 189))
    d.rectangle(
        (
            44 + round(x0 * 392 / 1920),
            189 + round(y0 * 221 / 1080),
            44 + round((x0 + cw) * 392 / 1920),
            189 + round((y0 + ch) * 221 / 1080),
        ),
        outline=RUST,
        width=4,
    )
    d.ellipse((135, 451, 345, 661), GOLD)
    icon(d, SYMBOLS[int(n)], 240, 556, 99)
    a, b = {"05": (10, 17), "06": (8, 13), "07": (9, 14), "09": (5, 17), "11": (10, 16)}.get(n, (8, 16))
    idx = 2 * ((i >= a) + (i >= b))
    notes = NOTES[int(n)][idx : idx + 2]
    if n == "00":
        notes = (
            ["FIELD-2026-017", "DEMO-26-0015"]
            if i in (2, 3, 10, 28)
            else (["22.4  ≠  31.8", "P  ·  Olsen"] if i in (16, 17) else ["Demo Soil Lab", "1.28.1"])
        )
    if n in ("13", "12") and notes == ["01", "02"]:
        notes = ["Demo Soil Lab", FONTS[k]]
    put(d, 240, 722, notes[0], 36, RUST, "ExtraBold", "mm")
    put(d, 240, 783, notes[1], 28 if len(notes[1]) > 18 else 35, INK, "Semibold", "mm")
    for t in (0, 0.09, 0.19, 0.3, 0.43, 0.51, 0.59, 0.68, 0.78, 0.9, 1):
        yield point(im, coords, t), 3 if t < 1 else 120


def illustration(n, j, k, i, slug):
    labels = {
        "opening": ("FIELD-2026-017", "bag"),
        "origin": ("FIELD-2026-017   /  DEMO-26-0015", "field"),
        "route": ("KoboToolbox   /  SoilFER LIMS   /  XLSX", "grid"),
        "restore": (
            [
                "Database + files",
                "Base de données + fichiers",
                "Base de dados + arquivos",
                "Base de datos + archivos",
                "Base de datos + archivos",
            ][k],
            "grid",
        ),
        "scan": ("DEMO-26-0015  +  FIELD-2026-017", "bag"),
        "box": ("10 – 20", "grid"),
        "parallel": ("1    2    3    4    5", "grid"),
        "resolve": ("ID    /   6.46    /   pH", "report"),
        "pilot": (
            [
                "Tunisia  ·  Mozambique",
                "Tunisie  ·  Mozambique",
                "Tunísia  ·  Moçambique",
                "Túnez  ·  Mozambique",
                "Túnez  ·  Mozambique",
            ][k],
            "field",
        ),
        "network": ("MIT   /  EN   FR   PT   ES   ES-419", "field"),
        "manual": ("docs/book/src/launch/day-one-guide.md", "report"),
        "recap": (REPEAT[k], SYMBOLS[int(n)]),
    }
    main, kind = labels[slug]
    im = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(im)
    progress(im, n, j, k, i)
    d.ellipse((1220, 218, 1760, 758), fill=GOLD)
    icon(d, kind, 1490, 484, 243)
    put(d, 106, 261, ("Demo Soil Lab" if slug != "recap" else j["role"][k]).upper(), 31, RUST)
    d.line((108, 328, 274, 328), fill=GOLD, width=10)
    bottom = heading(d, main, 103, 386, 1060, 77, 2, DARK)
    detail = {
        "opening": PROMPTS[k],
        "origin": PROMPTS[k],
        "pilot": [
            "Possible start  /  January 2027",
            "Début possible  /  Janvier 2027",
            "Início possível  /  Janeiro de 2027",
            "Posible inicio  /  Enero de 2027",
            "Posible inicio  /  Enero de 2027",
        ][k],
        "network": "SoilFER LIMS   /  1.28.1",
        "manual": MANUAL[k],
        "restore": [
            "Backup   /  Restore",
            "Sauvegarde   /  Restauration",
            "Cópia   /  Restauração",
            "Copia   /  Restauración",
            "Respaldo   /  Restauración",
        ][k],
        "scan": PROMPTS[k],
        "parallel": "LIMS  +  XLSX",
        "box": "01    /   Demo Soil Lab",
        "resolve": "PDF   +   XLSX",
        "route": "LIMS   /   Laboratory Information Management System",
        "recap": j["title"][k],
    }.get(slug)
    if detail:
        heading(d, detail, 106, bottom + 42, 1050, 43, 2, GRAY)
    yield im, 150


def render(n, l):
    k = LANG.index(l)
    j = json.loads((HERE / (n + ".json")).read_text())
    stem = n + "-" + l
    start = time.monotonic()
    target = BUILD / (stem + ".mp4")
    with av.open(str(target.with_suffix(".tmp.mp4")), "w") as container:
        st = container.add_stream("libx264", rate=FPS)
        st.cctx.width, st.cctx.height = W, H
        st.cctx.pix_fmt = "yuv420p"
        st.cctx.thread_count = 2
        st.cctx.options = {
            "preset": "ultrafast",
            "crf": "15",
            "g": "150",
            "x264-params": "scenecut=40:aq-mode=1",
        }
        at = 0

        def display(img, count, sample=None):
            nonlocal at
            if sample:
                img.resize((640, 360), Image.Resampling.LANCZOS).save(
                    STILLS / (stem + "-" + sample + ".jpg"), quality=92
                )
            frame = av.VideoFrame.from_image(img).reformat(format="yuv420p")
            frame.time_base = Fraction(1, FPS)
            for _ in range(count):
                frame.pts = at
                for packet in st.encode(frame):
                    container.mux(packet)
                at += 1

        display(title(n, j, k), 90, "title")
        for idx, scene in enumerate(j["scenes"]):
            for half in [0, 1]:
                i = idx * 2 + half
                slug = scene[half]
                fn = illustration if slug == "recap" or (n == "00" and "/" not in slug) else app
                for im, duration in fn(n, j, k, i, slug):
                    lower(im, scene[k + 2][half])
                    display(im, duration, f"{i:02}" if duration >= 120 else None)
        display(title(n, j, k, True), 150, "end")
        assert at == (len(j["scenes"]) * 10 + 8) * FPS
        for packet in st.encode():
            container.mux(packet)
    target.with_suffix(".tmp.mp4").replace(target)
    print(stem, at, "frames in", round(time.monotonic() - start, 1), "seconds", flush=True)


if __name__ == "__main__":
    for opt in sys.argv[1:]:
        render(*opt.split("/"))
