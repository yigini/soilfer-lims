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
  for number in "${chapters[@]}" 00; do node capture.cjs "$number" all; done
}

voices() {
  : "${PACK:?Set PACK to the extracted multilingual edition}"
  : "${VOICE_MASTERS:?Set VOICE_MASTERS to a new folder for the 70 WAV files}"
  mkdir -p "$VOICE_MASTERS"
  for lang in en fr pt es es-419; do
    for number in 00 "${chapters[@]}"; do
      stem="$number-$lang"
      seconds=128
      if [[ "$number" == 00 ]]; then seconds=198; fi
      ffmpeg -n -v error -i "$PACK/$lang/$stem.mp4" -map 0:a -t "$seconds" -ac 2 -ar 48000 \
        -c:a pcm_s16le "$VOICE_MASTERS/$stem.wav"
    done
  done
}

guide() {
  : "${VOICE_MASTERS:?Set VOICE_MASTERS to the folder of reviewed WAV files}"
  cd ../field-guide
  python package.py scripts
  for lang in en fr pt es es-419; do
    for number in 00 "${chapters[@]}"; do
      python build.py "$number/$lang"
      python mix.py "$number/$lang"
    done
  done
  python check.py
  python package.py zip
}

case "${1:-all}" in
  all) capture; guide ;;
  capture) capture ;;
  voices) voices ;;
  render) guide ;;
  verify) cd ../field-guide; python check.py ;;
  package) cd ../field-guide; python package.py zip ;;
  *) echo 'Usage: bash record.sh [all|capture|voices|render|verify|package]' >&2; exit 2 ;;
esac
