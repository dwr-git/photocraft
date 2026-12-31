#!/usr/bin/env bash
# Небольшие нейросети AI Фото, которые работают прямо в браузере: «убрать объект» и «убрать фон».
# Складывает их в <папка>/ кусками по 8 МБ (большие файлы некоторые серверы и программы заливки режут).
# Папка не меняется от сборки к сборке, поэтому браузер скачивает её один раз.
#   erase   MI-GAN (Picsart AI Research, MIT): веса из github.com/Sanster/models, переведены в ONNX
#   cutout  U²-Net «silueta» (Apache-2.0): github.com/danielgatis/rembg, выпуск v0.0.0
#   ort     ONNX Runtime Web 1.31.1 (Microsoft, MIT): исполнитель, npm
set -euo pipefail
OUT="${1:?папка}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
get() { curl -fsSL --retry 4 -o "$TMP/$2" "$1"; echo "$3  $TMP/$2" | sha256sum -c --quiet; }
get https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx cutout 75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb
get https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.1.tgz ort.tgz bdccdb9fbb9ab537247c0c734e9b1d2b1b338b4f2a09faa58f0dc1cfa27c312c
tar xzf "$TMP/ort.tgz" -C "$TMP" package/dist/ort.wasm.bundle.min.mjs package/dist/ort-wasm-simd-threaded.wasm
cp "$ROOT/studio/ai/erase.onnx" "$TMP/erase"
mv "$TMP/package/dist/ort-wasm-simd-threaded.wasm" "$TMP/ort"
rm -rf "$OUT"; mkdir -p "$OUT"
sed 's#^//\# sourceMappingURL=.*##' "$TMP/package/dist/ort.wasm.bundle.min.mjs" >"$OUT/ort.js"
{
  printf '{'
  sep=''
  for f in erase cutout ort; do
    split -b 8388608 -d -a 2 --additional-suffix=.bin "$TMP/$f" "$OUT/$f."
    printf '%s"%s":{"size":%s,"parts":%s}' "$sep" "$f" "$(stat -c %s "$TMP/$f")" "$(find "$OUT" -name "$f.*.bin" | wc -l)"
    sep=','
  done
  printf '}\n'
} >"$OUT/list.json"
cp "$ROOT/studio/ai/LICENSES.txt" "$OUT/"
cat "$OUT/list.json"
