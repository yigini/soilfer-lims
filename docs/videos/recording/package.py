"""Write the role index and a portable media ZIP using only known outputs."""
import json
from zipfile import ZipFile, ZIP_DEFLATED
from narrate import FILM, FPS, HERE, LANG, destination

films = []
rows = ['# SoilFER LIMS tutorial by role', '',
        'Version 1.28.1 · December 2026 · Demo Soil Lab', '',
        'Choose a title for the timed script. Each chapter folder includes English, French and Portuguese subtitles. '
        'Chapters 03–06 also have French and Portuguese screen recordings with the same English narration.', '',
        '| Chapter | Audience | Length | Task |', '| --- | --- | ---: | --- |']
target = FILM/'SoilFER-LIMS-v1.28.1-videos.zip'
with ZipFile(target, 'w', compression=ZIP_DEFLATED, compresslevel=2) as archive:
    for i in range(14):
        n = f'{i:02}'
        meta = json.loads((HERE/(n+'.json')).read_text())
        plan = json.loads((FILM/(n+'.json')).read_text())
        path = destination(n)
        folder = path.name
        m, s = divmod(round(plan['frames']/FPS), 60)
        duration = f'{m}:{s:02}'
        if i:
            rows.append(f'| [{n} · {meta["title"]}]({folder}/script.md) | {meta["role"]} | {duration} | {meta["summary"]} |')
        versions = {'English': ''}
        if i == 0:
            versions['English captions on screen'] = '-en-captioned'
        if 3 <= i <= 6:
            versions.update({'Français':'-ui-fr', 'Português':'-ui-pt'})
        files = {}
        tracks = {lang: (path/(lang+'.srt')).read_text() for lang in LANG}
        for key, suffix in versions.items():
            stem = plan['stem']+suffix
            files[key] = f'{folder}/{stem}.mp4'
            archive.write(FILM/'masters'/(stem+'.mp4'), files[key])
            if not suffix.endswith('-captioned'):
                for lang, captions in tracks.items():
                    archive.writestr(f'{folder}/{stem}.{lang}.srt', captions)
        archive.write(path/'script.md',f'{folder}/script.md')
        films.append(dict(number=n, title=meta['title'], role=meta['role'], task=meta['summary'],
                          length=duration, sources=files, tracks=tracks))
    index = HERE.parent/'tutorial/index.md'
    index.write_text('\n'.join(rows)+'\n')
    # Preserve the relative script links when the Markdown index is opened offline.
    archive.write(index, 'chapters.md')
    archive.write(FILM/'review/soilfer-explainer/00-opening.jpg', 'cover.jpg')
    template = (HERE/'player.html').read_text()
    markup = template.replace('/* FILMS */',json.dumps(films, ensure_ascii=False).replace('</','<\\/'))
    archive.writestr('index.html', markup)
print(target)
