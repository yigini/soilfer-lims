"""Mux reviewed dialogue and write matching review captions for each film."""

import sys, os, subprocess, json
from pathlib import Path
import numpy as np
from scipy.io import wavfile
import pyloudnorm as pyln
from build import HERE, OUT, BUILD, LANG, split_lines, clock
from narrate import destination

RATE = 48000
PLAYER = OUT / "course"

meter = pyln.Meter(RATE)


def read(f):
    sr, x = wavfile.read(f)
    assert sr == RATE and x.ndim == 2 and x.shape[1] == 2 and x.dtype == np.int16
    return x.astype(np.float32) / 32768


def captions(n, l, j):
    k = LANG.index(l)
    paragraphs = []
    for i, line in enumerate(t for s in j["scenes"] for t in s[k + 2]):
        t = 3 + 5 * i
        txt = split_lines(line)
        assert txt, line
        paragraphs.append(f"{i+1}\n{clock(t)} --> {clock(t+4.98)}\n{txt}")
    return "\n\n".join(paragraphs) + "\n"


def mix(n, l):
    j = json.loads((HERE / (n + ".json")).read_text())
    stem = n + "-" + l
    path = PLAYER / l
    path.mkdir(exist_ok=True, parents=True)
    text = captions(n, l, j)
    (destination(n) / (l + ".srt")).write_text(text)
    (path / (stem + ".srt")).write_text(text)
    out = path / (stem + ".mp4")
    scratch = Path(os.environ["VOICE_MASTERS"]) / (stem + ".wav")
    y = read(scratch)
    assert len(y) == RATE * (8 + 10 * len(j["scenes"]))
    print(
        stem, len(y) // RATE, round(meter.integrated_loudness(y), 2), round(abs(y).max(), 3), flush=True
    )
    temp = out.with_suffix(".tmp.mp4")
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-i",
            str(BUILD / (stem + ".mp4")),
            "-i",
            str(scratch),
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-metadata",
            "title=SoilFER LIMS · " + j["title"][LANG.index(l)],
            "-metadata:s:a:0",
            "language=" + ["eng", "fra", "por", "spa", "spa"][LANG.index(l)],
            "-movflags",
            "+faststart",
            str(temp),
        ],
        check=True,
    )
    temp.replace(out)


if __name__ == "__main__":
    for opt in sys.argv[1:]:
        mix(*opt.split("/"))
