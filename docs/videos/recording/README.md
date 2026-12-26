# Record a SoilFER LIMS video guide

This edition uses the 1.28.1 application at `736700bc`, the [manual](../../book/src/SUMMARY.md), the [sample list](../../screenshot-shot-list.md) and the [release notes](../../../CHANGELOG.md). See the [demonstration notes](../README.md) for what each example can show. There is no production URL setting in the recorder.

## Prepare a private workspace

Use a fresh development checkout with no production environment variables, databases, external integrations or exposed ports. The examples below use Linux, Bash, Node 24, Python 3.12, Chromium, FFmpeg and ffprobe. The FFmpeg build needs libass, libx264, AAC and the ebur128 filter. Install Open Sans including Regular, Semibold, Bold and ExtraBold. On Debian the corresponding system packages include `chromium ffmpeg fonts-open-sans`.

Start at the repository root. In this revision `server/node_modules` may be a tracked symlink to a different machine. If present, move the link itself aside in this disposable checkout before installing. Keep it out of the changes you submit.

```bash
umask 077
export FILM="$(mktemp -d)"
export CHROMIUM="$(command -v chromium)"
export OPEN_SANS=/usr/share/fonts/truetype/open-sans
export OPENBLAS_NUM_THREADS=1
if [ -L server/node_modules ]; then mv server/node_modules "$FILM/original-server-link"; fi
(cd server && npm ci)
(cd client && npm ci && npm run build)
cd docs/videos/recording
python3.12 -m venv "$FILM/venv"
source "$FILM/venv/bin/activate"
python -m pip install -r requirements.txt
```

The English narration uses the Piper Jenny voice through sherpa-onnx on CPU. [Voice and dataset notes](https://github.com/dioco-group/jenny-tts-dataset) describe the source. Keep the model and its model card in the private work directory.

```bash
curl -fsSL https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-en_GB-jenny_dioco-medium.tar.bz2 -o "$FILM/jenny.tar.bz2"
echo "a0888024569bafbefc05a4b48ddf8419d8dbbf3205f4af37cf7c6f1a87cc20c5  $FILM/jenny.tar.bz2" | sha256sum --check
tar -xjf "$FILM/jenny.tar.bz2" -C "$FILM"
bash record.sh all
```

The last command runs the four stages below. Run the stages separately to inspect the screens before encoding. Leave the shell variables set for every stage.

| Command | Result |
| --- | --- |
| `bash record.sh capture` | Two fresh lab templates, a working database per take and PNGs plus click targets in `$FILM/{en,fr,pt}/NN`. |
| `bash record.sh render` | Scripts and SRTs here, plus WAVs, timing plans, review frames and 23 MP4s in the work directory. |
| `bash record.sh verify` | Subtitle, timing, codec and level checks, including a complete FFmpeg decode of each file. |
| `bash record.sh package` | The [chapter index](../tutorial/index.md) and `$FILM/SoilFER-LIMS-v1.28.1-videos.zip`. Only known media, scripts, captions, cover and navigation files enter the ZIP. |

## How a take works

1. `lab.cjs` creates private SQLite paths. It passes both `DATABASE_PATH` and the matching file URL to the server. One database uses the screenshots profile of `DEMO_SEED=1 npm run seed:demo`. The other starts at the empty schema with setup catalogue data. The script runs the seeds, reads the startup installers from [docker-entrypoint.sh](../../../docker-entrypoint.sh) in order, starts `node index.js` with `SERVE_CLIENT=true` and checks `/api/health`. It snapshots each template with SQLite backup. A new complete capture needs a fresh work directory.
2. Every `node capture.cjs NN` starts from a separate copy. Retakes leave the templates unchanged. The first screen of 01 and the labs for 02 and 13 come from the empty template. Chapter 04 populates an inactive Kobo fixture. Chapter 13 uses the policy service and test fixtures to populate its Simple lab. The scripts use localhost ports 4518–4519, 4600–4653 and 4701.
3. Seed output stays in memory. Credentials are rotated on each copy. Login happens off screen. Do not pipe seed output into files or enable browser traces. A guard checks the current origin, populated password fields and visible token patterns before saving a frame. Review frames for other sensitive material before sharing. Keep databases, generated files, caches and recordings outside Git.
4. Playwright captures the running interface at 1920 × 1080, light theme, 100% scale. Each selected state stays visible while the narration explains it. The renderer adds a moving pointer, highlight and click ring using the recorded control bounds. The explainer combines these states with illustrations. It needs the English captures from the tutorials first.
5. The rendering scripts use 30 frames per second, H.264 and 48 kHz stereo AAC. The opening lasts three seconds and the end card lasts five. Tutorial recaps last ten seconds. The six main explainer steps last five seconds each. `record.sh caption` separately renders the permanent English captions.

## Retake a chapter

Run from this directory after the first capture. For example, to replace chapter 03 in all interface languages, regenerate the explainer that uses some of those frames, then update the package, run the following.

```bash
for lang in en fr pt; do node capture.cjs 03 "$lang"; done
python narrate.py 03 00
python render.py 03 03/fr 03/pt 00
bash record.sh caption
bash record.sh verify
bash record.sh package
```

Edit the interactions in `NN.cjs` and the text and shot order in `NN.json`. Each scene lists the shot key, English narration, French and Portuguese. When the English voice has two cues, supply each translation as two phrases with the same meaning at the same break. Check the [French](../../../server/locales/fr.json) and [Portuguese](../../../server/locales/pt.json) catalogues against the live demo. Some labels are still English in a localised screen. Review the rendered result if a control moves or wraps.

The narration cache stores clips by spoken text. Use a new work directory or change the cache version in `speak` after changing the voice settings. Fresh synthesis can vary slightly in duration, so generate the SRTs and video together. Before a new release, review the installer list, sample stages, role permissions, date, titles, version strings, manual links and pilot statement. Update artwork, narration metadata and the offline player together. Run the checks and review each scene, pointing cue, name, number, pronunciation, translation and download result before distributing the new ZIP.

## Build notes for a restricted Cloud environment

This capture used a temporary dependency directory because the locked SheetJS CDN returned HTTP 403. The temporary client install used the npm redistribution `@e965/xlsx@0.20.3` as `xlsx`. The SHA-256 of `xlsx.mjs` was `1a0fb062ee9781b13f6687371b202aaefc53b6ce55b530c027e01f9c087b77db`. The repository manifests and lockfiles stayed unchanged. Use the normal locked install where available.

The Prisma engine download also returned HTTP 403. For an environment with the installed server dependencies but without the native schema binary, the following optional steps use the Prisma WebAssembly schema engine. Run from this directory before `capture`. Leave `VIDEO_EMPTY_SCHEMA` unset for a normal install. The fallback creates a new, empty file only.

```bash
server="$(cd ../../../server && pwd)"
(cd "$server" && PRISMA_SCHEMA_ENGINE_BINARY="$PWD/node_modules/prisma/build/schema_engine_bg.wasm" node node_modules/prisma/build/index.js generate)
mkdir "$FILM/schema"
cp schema.cjs "$FILM/schema/"
npm install --prefix "$FILM/schema" --no-audit --no-fund @prisma/schema-engine-wasm@7.10.0-4.0edf323efd1d98336f3f0a68684b56f689b900d3
export VIDEO_EMPTY_SCHEMA="$FILM/prisma.db"
node "$FILM/schema/schema.cjs" "$server" "$VIDEO_EMPTY_SCHEMA"
```
