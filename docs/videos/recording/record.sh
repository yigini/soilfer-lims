#!/usr/bin/env bash
# Run inside an isolated development environment. The build and voice must be ready.
set -euo pipefail
umask 077
: "${FILM:?Set FILM to a private, absolute scratch directory outside the repository}"
[[ "$FILM" == /* ]] || { echo 'Use an absolute FILM path' >&2; exit 1; }
cd "$(dirname "$0")"
export OPENBLAS_NUM_THREADS=1
chapters=(01 03 04 05 06 09 10 08 02 07 11 12 13)
localized=(03/fr 03/pt 04/fr 04/pt 05/fr 05/pt 06/fr 06/pt)

capture() {
  node lab.cjs
  for number in "${chapters[@]}" 00; do node capture.cjs "$number"; done
  for take in "${localized[@]}"; do node capture.cjs "${take%/*}" "${take#*/}"; done
}

caption() {
  ffmpeg -y -loglevel error -i "$FILM/masters/soilfer-explainer.mp4" \
    -vf "subtitles=../explainer/en.srt:force_style='FontName=Open Sans,FontSize=17,Outline=1,Shadow=0,BorderStyle=3,OutlineColour=&H30122032,MarginV=18,Bold=1'" \
    -c:v libx264 -preset veryfast -threads 3 -crf 15 -pix_fmt yuv420p -c:a copy -movflags +faststart \
    "$FILM/masters/soilfer-explainer-en-captioned.mp4"
}

render() {
  python narrate.py 00 "${chapters[@]}"
  python render.py 00 "${chapters[@]}" "${localized[@]}"
  caption
}

case "${1:-all}" in
  all) capture; render; python verify.py; python package.py ;;
  capture) capture ;;
  render) render ;;
  caption) caption ;;
  verify) python verify.py ;;
  package) python package.py ;;
  *) echo 'Usage: bash record.sh [all|capture|render|caption|verify|package]' >&2; exit 2 ;;
esac
