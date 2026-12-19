#!/bin/sh
# Applies the versioned Prisma migrations (never `db push`, never data loss) and exits.
# The migrate image runs it before every API start: the migrate service in docker compose,
# an init container in the Helm chart. The API image itself carries no Prisma CLI.
set -u
BASELINE="20260617000000_baseline"
PRISMA=./node_modules/.bin/prisma

out=$($PRISMA migrate deploy 2>&1)
status=$?
echo "$out"

if [ $status -ne 0 ]; then
  if echo "$out" | grep -q "P3005"; then
    # Database was created before migrations were versioned (via `db push`): adopt it as the baseline.
    echo "[migrate] Existing database without migration history: marking $BASELINE as applied"
    $PRISMA migrate resolve --applied "$BASELINE" || exit 1
    $PRISMA migrate deploy || exit 1
  else
    echo "[migrate] migrate deploy failed: the API is not started" >&2
    exit 1
  fi
fi
