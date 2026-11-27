#!/bin/sh
set -e

# Only the migrating service (RUN_MIGRATIONS=1) applies migrations + seeds, so
# multiple services (web + worker) don't race. Applies prisma/migrations; a
# database created by the older `db push` setup is baselined once automatically
# (see scripts/migrate.ts). For Postgres see docs/MIGRATION.md.
if [ "$RUN_MIGRATIONS" = "1" ]; then
  echo "[entrypoint] applying database migrations..."
  npm run db:migrate
  echo "[entrypoint] seeding (idempotent)..."
  npm run seed || echo "[entrypoint] seed skipped/failed (continuing)"
fi

exec "$@"
