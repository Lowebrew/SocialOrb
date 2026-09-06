#!/bin/sh
set -e

# Only the migrating service (RUN_MIGRATIONS=1) syncs the schema + seeds, so multiple
# services (web + worker) don't race. `prisma db push` works for both SQLite and
# Postgres; for Postgres, switch the schema provider first (see docs/MIGRATION.md).
if [ "$RUN_MIGRATIONS" = "1" ]; then
  echo "[entrypoint] syncing database schema..."
  npx prisma db push --skip-generate
  echo "[entrypoint] seeding (idempotent)..."
  npm run seed || echo "[entrypoint] seed skipped/failed (continuing)"
fi

exec "$@"
