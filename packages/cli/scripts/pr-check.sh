#!/usr/bin/env bash
# PR kontrolü: base dalındaki snapshot ile head ölçümünü karşılaştırır.
# Girdiler (ortam): BASE_REF, SNAPSHOT_PATH, CONFIG_PATH, HEAD_BENCH, OUT_MD, CLI
# İsteğe bağlı: BASE_BENCH (taban dalının AYNI ortamda ölçülmüş bench çıktısı). Varsa commit'li snapshot yerine
# o kullanılır; derleyici/ortam farkından gelen gürültü ortadan kalkar.
# Çıktı: OUT_MD (markdown), GITHUB_OUTPUT'a status=pass|fail|no-baseline
# Çıkış kodu her zaman 0'dır; karar son adımda `status` ile verilir.
set -uo pipefail

: "${BASE_REF:?}" "${SNAPSHOT_PATH:?}" "${CONFIG_PATH:?}" "${HEAD_BENCH:?}" "${OUT_MD:?}" "${CLI:?}"
OUT="${GITHUB_OUTPUT:-/dev/stdout}"

# Güvenlik: dal adı ve yollar kabuğa/git'e enjeksiyon taşımamalı.
if ! [[ "$BASE_REF" =~ ^[A-Za-z0-9._/-]+$ ]] || [[ "$BASE_REF" == -* ]]; then
  echo "geçersiz BASE_REF" >&2; echo "status=error" >> "$OUT"; exit 0
fi
case "$SNAPSHOT_PATH" in /*|*..*|-*) echo "geçersiz SNAPSHOT_PATH" >&2; echo "status=error" >> "$OUT"; exit 0;; esac

BASE_SNAP="$(mktemp)"
BASELINE_NOTE=""
if [ -n "${BASE_BENCH:-}" ] && [ -f "${BASE_BENCH}" ]; then
  if node "$CLI" snapshot --bench "$BASE_BENCH" --out "$BASE_SNAP" --config "$CONFIG_PATH" >&2; then
    BASELINE_NOTE="_Baseline: taban dal bu çalıştırmada aynı ortamda yeniden ölçüldü._"
  else
    echo "BASE_BENCH okunamadı; commit'li snapshot'a düşülüyor" >&2
    BASE_BENCH=""
  fi
else
  BASE_BENCH=""
fi

if [ -z "${FLIGHTCHECK_SKIP_FETCH:-}" ] && [ -z "$BASE_BENCH" ]; then
  git fetch --no-tags --depth=1 origin "$BASE_REF" >&2 || true
fi

if [ -z "$BASE_BENCH" ] && ! git show "origin/${BASE_REF}:${SNAPSHOT_PATH}" > "$BASE_SNAP" 2>/dev/null; then
  {
    echo "<!-- flightcheck-diff -->"
    echo "### ✈️ FlightCheck Cost Diff"
    echo
    echo "Base dalında \`${SNAPSHOT_PATH}\` bulunamadı; karşılaştırma yapılamadı. İlk snapshot'ı \`flightcheck snapshot\` ile üretip commit edin."
  } > "$OUT_MD"
  echo "status=no-baseline" >> "$OUT"
  exit 0
fi

node "$CLI" diff --base "$BASE_SNAP" --head "$HEAD_BENCH" --config "$CONFIG_PATH" --md "$OUT_MD" >&2
rc=$?
if [ -n "$BASELINE_NOTE" ] && [ -f "$OUT_MD" ]; then printf '\n%s\n' "$BASELINE_NOTE" >> "$OUT_MD"; fi
case "$rc" in
  0) echo "status=pass" >> "$OUT" ;;
  1) echo "status=fail" >> "$OUT" ;;
  *) echo "status=error" >> "$OUT" ;;
esac
exit 0
