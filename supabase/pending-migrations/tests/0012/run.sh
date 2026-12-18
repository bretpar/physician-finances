#!/usr/bin/env sh
# Runs the checks for pending migration 0012 on a THROWAWAY PostgreSQL server.
# Never point this at the app's database: it creates roles and drops databases.
#
#   sh supabase/pending-migrations/tests/0012/run.sh [migration.sql]
#
# PSQL must connect as a superuser of the throwaway server, for example:
#   PSQL="psql -h /tmp/pgiso -p 54399 -U postgres" sh .../run.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
MIGRATION=${1:-"$HERE/../../0012_annual_financial_setup.sql"}
PSQL=${PSQL:-"psql -h /tmp/pgiso -p 54399 -U postgres"}
status=0
for suite in security approval; do
  $PSQL -d postgres -qc "DROP DATABASE IF EXISTS afs0012_$suite" -c "CREATE DATABASE afs0012_$suite" || exit 2
  $PSQL -d "afs0012_$suite" -q -v ON_ERROR_STOP=1 -v here="$HERE" -f "$HERE/setup.sql" >/dev/null || { echo "FAIL  $suite: setup"; status=1; continue; }
  $PSQL -d "afs0012_$suite" -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null || { echo "FAIL  $suite: the migration did not apply"; status=1; continue; }
  out=$($PSQL -d "afs0012_$suite" -q -v fixture="$HERE/approval_fixture.json" -f "$HERE/$suite.sql" 2>&1)
  echo "$out" | grep -v '^$'
  echo "$out" | grep -Eq '^(FAIL|psql:.*ERROR)' && status=1
  echo "-- $suite: $(echo "$out" | grep -c '^PASS') passed, $(echo "$out" | grep -Ec '^(FAIL|psql:.*ERROR)') failed"
done
exit $status
