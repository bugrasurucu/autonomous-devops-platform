#!/bin/sh
# Applies versioned Prisma migrations (never `db push`, never data loss) and starts the API.
set -u
BASELINE="20260617000000_baseline"

out=$(npx prisma migrate deploy 2>&1)
status=$?
echo "$out"

if [ $status -ne 0 ]; then
  if echo "$out" | grep -q "P3005"; then
    # Database was created before migrations were versioned (via `db push`): adopt it as the baseline.
    echo "[entrypoint] Existing database without migration history — marking $BASELINE as applied"
    npx prisma migrate resolve --applied "$BASELINE" || exit 1
    npx prisma migrate deploy || exit 1
  else
    echo "[entrypoint] migrate deploy failed — refusing to start" >&2
    exit 1
  fi
fi

exec node dist/main.js
