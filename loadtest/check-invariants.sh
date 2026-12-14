#!/usr/bin/env bash
# Run loadtest/sql/invariants.sql against the db service; exit 1 if any query returns a row.
# DB_EXEC="docker exec -i <db container>" ./check-invariants.sh   (default: docker compose exec -T db)
set -euo pipefail
cd "$(dirname "$0")"
EXPECTED=$(python3 -c "import json;print(json.load(open('results/counters.json'))['expected_confirmed'])" 2>/dev/null \
  || python -c "import json;print(json.load(open('results/counters.json'))['expected_confirmed'])")
OUT=$(${DB_EXEC:-docker compose exec -T db} sh -c 'psql -X -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v expected='"$EXPECTED"' -f -' < sql/invariants.sql)
echo "$OUT"
# psql prints "(0 rows)" per query; any other "(N rows)" is a violation.
if echo "$OUT" | grep -E '^\([0-9]+ rows?\)' | grep -vqE '^\(0 rows\)'; then echo "INVARIANT VIOLATED"; exit 1; fi
echo "all 6 invariants hold (expected_confirmed=$EXPECTED)"
