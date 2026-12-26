"""Check rendered tracks, frame counts, loudness, cue limits and subtitle boundaries."""
import hashlib
import json
import re
import subprocess
import sys
from narrate import FILM, FPS, HERE, LANG, destination


def seconds(timestamp):
    hh, mm, ss = timestamp.replace(',', '.').split(':')
    return 3600*int(hh) + 60*int(mm) + float(ss)


def check_srt(path):
    stamp = []
    for i, block in enumerate(path.read_text().strip().split('\n\n'), 1):
        number, span, *lines = block.splitlines()
        start, end = map(seconds, span.split(' --> '))
        assert int(number) == i and 0 <= start < end, (path, i)
        assert not stamp or stamp[-1][1] <= start, (path, i)
        assert 1 <= len(lines) <= 2 and max(map(len, lines)) <= 42, (path, i)
        stamp.append((start, end))
    return stamp


def check_subtitles(n, plan):
    times = {lang: check_srt(destination(n)/(lang+'.srt')) for lang in LANG}
    data = json.loads((HERE/(n+'.json')).read_text())
    assert plan['script'] == hashlib.sha256((HERE/(n+'.json')).read_bytes()).hexdigest()
    assert plan['scenes'][0]['start'] == FPS*3
    assert sum(s['frames'] for s in plan['scenes']) == plan['frames']-8*FPS
    for scene, (key, *scripts) in zip(plan['scenes'], data['scenes'], strict=True):
        assert key == scene['id']
        a, b = scene['start']/FPS, (scene['start']+scene['frames'])/FPS
        if key == 'recap':
            assert b-a > 9.99 and scene['frames'] == FPS*10
        if key in data.get('fiveSeconds', []):
            assert scene['frames'] == FPS*5
        windows = {}
        for lang, words in zip(LANG, scripts):
            track = times[lang]
            indices = [i for i, (start, end) in enumerate(track) if a <= start < end <= b]
            blocks = (destination(n)/(lang+'.srt')).read_text().strip().split('\n\n')
            actual = ' '.join(' '.join(blocks[i].splitlines()[2:]) for i in indices)
            assert actual == (' '.join(words) if isinstance(words, list) else words), (n, key, lang)
            windows[lang] = [track[i] for i in indices]
        for lang in LANG[1:]:
            alt = windows[lang]
            en = windows['en']
            assert abs(alt[0][0]-en[0][0]) <= .5 and abs(alt[-1][1]-en[-1][1]) <= .5
            assert alt == en, (n, key, lang)
    assert all(t == times['en'] for t in times.values())
    return len(times['en'])


def check_mp4(path, plan):
    info = subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(path)])
    v, a = json.loads(info)['streams']
    assert (v['codec_name'], v['width'], v['height'], v['pix_fmt']) == ('h264',1920,1080,'yuv420p')
    assert v['avg_frame_rate'] == f'{FPS}/1' and int(v['nb_frames']) == plan['frames']
    assert a['codec_name'] == 'aac' and int(a['sample_rate']) == 48000
    assert abs(float(a['duration'])-plan['frames']/FPS) < .05
    # Decode both streams. Log one EBU R128 summary for the final stereo AAC.
    report = subprocess.run(['ffmpeg','-hide_banner','-nostats','-xerror','-threads','2','-i',str(path),
        '-filter:a','ebur128=peak=true:framelog=verbose','-f','null','-'],
        check=True, capture_output=True, text=True).stderr
    level = float(re.findall(r'I:\s+(-?[.\d]+) LUFS', report)[-1])
    peak = float(re.findall(r'Peak:\s+(-?[.\d]+) dBFS', report)[-1])
    assert abs(level+16) <= .6 and peak < -1, (path, level, peak)
    print(f'{path.name}  {plan["frames"]/FPS:.3f}s  {level:.1f} LUFS  {peak:.1f} dBTP', flush=True)


if __name__ == '__main__':
    for i in range(14):
        n = f'{i:02}'
        plan = json.loads((FILM/(n+'.json')).read_text())
        if '--media-only' not in sys.argv:
            print(n, check_subtitles(n, plan), 'spoken cues', flush=True)
        if '--text-only' not in sys.argv:
            suffixes = ['']
            if i == 0:
                suffixes += ['-en-captioned']
            if 3 <= i <= 6:
                suffixes += ['-ui-fr','-ui-pt']
            for suffix in suffixes:
                check_mp4(FILM/'masters'/(plan['stem']+suffix+'.mp4'), plan)
