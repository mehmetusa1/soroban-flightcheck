#!/usr/bin/env bash
# PR kontrolü: base dalındaki snapshot ile head ölçümünü karşılaştırır.
# Girdiler (ortam): BASE_REF, SNAPSHOT_PATH, CONFIG_PATH, HEAD_BENCH, OUT_MD, CLI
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

if [ -z "${FLIGHTCHECK_SKIP_FETCH:-}" ]; then
  git fetch --no-tags --depth=1 origin "$BASE_REF" >&2 || true
fi

BASE_SNAP="$(mktemp)"
if ! git show "origin/${BASE_REF}:${SNAPSHOT_PATH}" > "$BASE_SNAP" 2>/dev/null; then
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
case "$rc" in
  0) echo "status=pass" >> "$OUT" ;;
  1) echo "status=fail" >> "$OUT" ;;
  *) echo "status=error" >> "$OUT" ;;
esac
exit 0
