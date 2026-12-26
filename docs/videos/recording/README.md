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

## Capture the screens

Run `bash record.sh capture`. Leave the shell variables set for the following commands. Start each complete capture in a fresh private directory.

1. `lab.cjs` creates private SQLite paths, passes both `DATABASE_PATH` and the matching file URL to the server and checks the laboratory name on each copy. One template uses the screenshots profile of `DEMO_SEED=1 npm run seed:demo`. The other starts at the empty schema with setup catalogue data. The recorder runs the seeds and the installers from [docker-entrypoint.sh](../../../docker-entrypoint.sh) in order, starts `node index.js` with `SERVE_CLIENT=true`, checks `/api/health` and snapshots each template with SQLite backup.
2. Each `node capture.cjs NN` runs on a separate copy. The first screen of 01 and the labs for 02 and 13 come from the empty template. Chapter 04 populates an inactive Kobo fixture. Chapter 13 uses the policy service and test fixtures to populate its Simple lab. Reserve localhost ports 4518–4519, 4600–4653 and 4701.
3. Login happens off screen. Seed output stays in memory. Credentials rotate for each copy. Keep traces disabled. A guard checks the current origin, populated password fields and visible token patterns before saving a frame. Inspect each frame for sensitive material before sharing. Keep databases, generated files, caches and recordings outside Git.
4. Playwright records the light interface at 1920 × 1080 and 100% scale. Chapters 03–06 have dedicated French and Portuguese interaction passes. The `all` pass changes the locale through the mounted language provider, including while a modal obscures the language menu. It saves the translated control bounds alongside PNGs under `$FILM/<locale>/NN`. Check the provider lookup after React changes. Check that the barcode and table have finished loading before trusting a dialog’s coordinates.
5. The renderer shows the full screen for orientation, an enlarged crop, a pointer and a gold outline at the measured bounds. The explainer also uses illustrations and depends on completed tutorial captures. Inspect the proofs under `$FILM/launch/proof`.

## Prepare the voices and render

The source timelines are [field-guide/00.json](../field-guide/00.json) through [13.json](../field-guide/13.json). Each scene contains two shot identifiers followed by a pair of spoken lines per locale in the order `en`, `fr`, `pt`, `es`, `es-419`. A slash in a shot identifier selects a capture from another chapter. Each line occupies a five-second window. `recap` covers the last ten seconds of each tutorial.

Use a separate directory of reviewed stereo 48 kHz PCM16 WAVs named `00-en.wav` through `13-es-419.wav`. Include three seconds of quiet for the opening, then 38 spoken windows for the explainer or 24 for each tutorial, then five quiet seconds for the end card. The exact durations are 198 and 128 seconds. Aim for −16 LUFS integrated, with peak headroom for AAC. To reuse an unchanged voice from a distributed MP4, decode the matching file to WAV and trim to the exact duration. Prefer the original WAV masters when available.

```bash
export VOICE_MASTERS="$FILM/voices"
export PACK="/absolute/path/to/extracted/multilingual/pack"
# Optional. Run only when recreating the narration from the distributed MP4s.
bash record.sh voices
# Replace any changed narration with newly reviewed WAV files.
bash record.sh render
```

This edition used five approved Sound voices. The edit aligns the clips with the captions, uses clearer words from the same narrator for country names and some Spanish terms, and adjusts peaks and loudness. The opening and label demonstration include the approved audition clips. The companion state files and workspace voice IDs are private. The WAV input above lets another lab reproduce the timing with its own speakers.

| Command from this folder | Result |
| --- | --- |
| `bash record.sh voices` | Decode the audio of an existing multilingual pack into a new directory. Existing files are protected from overwrites. |
| `bash record.sh render` | Refresh the scripts, render the videos, verify them and make the packages. |
| `bash record.sh verify` | Compare every SRT to its timeline. Check streams, frame counts, duration, level and true peak. Decode every movie with FFmpeg. |
| `bash record.sh package` | Rebuild the offline player and printable sheets and test the ZIPs. The full download is `$FILM/launch/SoilFER-LIMS-1.28.1-lab-training.zip`. Five smaller downloads end with the locale. |

Each file uses 1080p H.264 at 30 fps and 48 kHz stereo AAC. The player and checklists use a fixed list of assets under `$FILM/launch/course`. The script generator writes the review tables and subtitle files to this repository.

## Retake one chapter

Update interactions in `NN.cjs` and the text and shot order in `../field-guide/NN.json`. Check the live demo and the [locale catalogues](../../../server/locales). Review the quiz, first-week checklist and manual references with the same change. Prepare revised WAVs if the spoken words change.

```bash
for lang in en fr pt all; do node capture.cjs 03 "$lang"; done
cd ../field-guide
python package.py scripts
for lang in en fr pt es es-419; do
  python build.py "03/$lang" "00/$lang"
  python mix.py "03/$lang" "00/$lang"
done
python check.py
python package.py zip
```

Recheck the pilot wording and version date for a new release. Listen to the finished media against each script, including sample codes and decimals. Confirm that captions track the voice to within half a second and that the highlighted control is visible. Open the extracted index, try a role filter, select a transcript line and check each answer and file link. Run `node ../field-guide/verify-player.cjs` to test the generated player in headless Chromium, or pass an extracted multilingual folder as the first argument.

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
