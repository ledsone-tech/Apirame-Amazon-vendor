#!/usr/bin/env bash
# =============================================================================
# Validates supabase/migrations against a THROWAWAY local PostgreSQL cluster.
#
# It creates its own cluster in a temp directory, applies the migrations, runs the
# constraint checks, prints the results and destroys the cluster. It NEVER connects
# to a remote database, and it never needs credentials.
#
# Why this exists: the migrations cannot be applied to Supabase without approval,
# but shipping unvalidated SQL is how a first apply fails. This found a real bug on
# its first run (a coalesce(text, uuid) type error in the audit trigger).
#
# Usage:   bash supabase/verify/run.sh [path-to-postgres-bin]
# Default bin: /c/Program Files/PostgreSQL/16/bin
# =============================================================================
set -euo pipefail

PGBIN="${1:-/c/Program Files/PostgreSQL/16/bin}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
DATA="$WORK/pgdata"
PORT="${PGPORT_OVERRIDE:-54399}"

if [[ ! -x "$PGBIN/initdb.exe" && ! -x "$PGBIN/initdb" ]]; then
  echo "error: no PostgreSQL binaries at '$PGBIN'." >&2
  echo "Pass the bin directory as the first argument." >&2
  exit 2
fi
EXE=""
[[ -x "$PGBIN/initdb.exe" ]] && EXE=".exe"

cleanup() {
  "$PGBIN/pg_ctl$EXE" -D "$DATA" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK" || true
}
trap cleanup EXIT

# A PGSSLMODE in the environment would force SSL on a local cluster that has none.
export PGSSLMODE=disable PGSSL=0
export PGHOST=127.0.0.1 PGPORT="$PORT" PGUSER=sqlcheck PGDATABASE=vendor_check

echo "==> initdb ($WORK)"
"$PGBIN/initdb$EXE" -D "$DATA" -U sqlcheck -A trust -E UTF8 >"$WORK/initdb.log" 2>&1

echo "==> start on port $PORT"
"$PGBIN/pg_ctl$EXE" -D "$DATA" \
  -o "-p $PORT -c listen_addresses=127.0.0.1" -l "$WORK/pg.log" start >/dev/null
for _ in $(seq 1 20); do
  "$PGBIN/pg_isready$EXE" >/dev/null 2>&1 && break
  sleep 0.5
done
"$PGBIN/pg_isready$EXE"

echo "==> create database"
"$PGBIN/createdb$EXE" vendor_check

echo "==> auth schema stub (stands in for Supabase's own auth schema)"
"$PGBIN/psql$EXE" -v ON_ERROR_STOP=1 -q -f "$REPO/supabase/verify/00_auth_stub.sql"

echo "==> apply migrations"
for f in "$REPO"/supabase/migrations/*.sql; do
  echo "    $(basename "$f")"
  "$PGBIN/psql$EXE" -v ON_ERROR_STOP=1 -q -f "$f"
done

# Every check file except the auth stub, which has already been applied above.
# Added as a loop so a new probe file is picked up without editing this script.
for f in "$REPO"/supabase/verify/[0-9]*.sql; do
  case "$(basename "$f")" in 00_*) continue ;; esac
  echo "==> $(basename "$f")"
  "$PGBIN/psql$EXE" -f "$f" 2>&1 \
    | grep -vE "^INSERT 0 |^SET$|^CREATE|^DO$|^BEGIN$|^ROLLBACK$|^DELETE [0-9]|^UPDATE [0-9]"
done

echo
echo "==> done. Cluster destroyed."
