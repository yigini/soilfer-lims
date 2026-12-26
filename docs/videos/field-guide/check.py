"""Decode the final films, verify the media format and compare caption text."""

from build import HERE, OUT, LANG, clock
import hashlib, json, subprocess, re


def validate(path):
    n, l = path.stem.split("-", 1)
    j = json.loads((HERE / (n + ".json")).read_text())
    lines = [line for s in j["scenes"] for line in s[LANG.index(l) + 2]]
    dur = 8 + len(lines) * 5
    assert dur == (198 if n == "00" else 128)
    subs = path.with_suffix(".srt").read_text().strip().split("\n\n")
    for i, (block, line) in enumerate(zip(subs, lines, strict=True)):
        seq, rng, *words = block.splitlines()
        assert int(seq) == i + 1 and rng == clock(3 + 5 * i) + " --> " + clock(7.98 + 5 * i)
        assert len(words) <= 2 and max(map(len, words)) <= 42
        assert " ".join(words) == line
    data = subprocess.check_output(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)])
    v, a = json.loads(data)["streams"]
    assert (v["codec_name"], v["width"], v["height"], v["pix_fmt"]) == ("h264", 1920, 1080, "yuv420p")
    assert v["avg_frame_rate"] == "30/1" and int(v["nb_frames"]) == dur * 30
    assert a["codec_name"] == "aac" and int(a["sample_rate"]) == 48000 and a["channels"] == 2
    assert abs(float(a["duration"]) - dur) < 0.05
    report = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-xerror",
            "-threads",
            "1",
            "-i",
            str(path),
            "-filter:a",
            "ebur128=peak=true:framelog=verbose",
            "-f",
            "null",
            "-",
        ],
        check=True,
        capture_output=True,
        text=True,
    ).stderr
    level = float(re.findall(r"I:\s+(-?[.\d]+) LUFS", report)[-1])
    peak = float(re.findall(r"Peak:\s+(-?[.\d]+) dBFS", report)[-1])
    assert abs(level + 16) <= 0.6 and peak < 0, (path, level, peak)
    print(
        path.stem, dur, len(subs), level, peak, hashlib.sha256(path.read_bytes()).hexdigest(), flush=True
    )


if __name__ == "__main__":
    for l in LANG:
        for i in range(14):
            validate(OUT / "course" / l / f"{i:02}-{l}.mp4")
