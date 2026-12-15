---
name: server-setup
description: Set up, start, stop or check the Fountaini-Server API locally (http://localhost:4000/api, docs /api/docs) with its own Docker Postgres, migrations, seed and demo data, and test database. Use when user asks to set up, run, start, stop or seed the backend/server/API locally, after pulling new migrations, or when fia-frontend needs a local API. Run from inside the Fountaini-Server checkout.
---

Thin wrapper → `bin/local-setup.sh`. Setup runs every check before the first change; anything off stops with "Nothing changed".

| command | does |
|---|---|
| `bin/local-setup.sh --plan` | what setup would change, ports; no change |
| `bin/local-setup.sh [--seed] [--demo] [--test-db]` | `.env` if missing, Postgres container, `npm ci`, `prisma migrate deploy` + `generate`, optional seeds/test DB |
| `bin/local-setup.sh start` | DB up, refuses pending migrations, then `npm run dev` (foreground: use run_in_background, wait on `curl localhost:4000/health` = 200) |
| `bin/local-setup.sh status` | container, db port, migrations, `/health` |
| `bin/local-setup.sh stop` | stops this project's Postgres container only; API = Ctrl-C / kill its pid |

**Database:** container `fountaini-postgres` (postgres:16, volume `fountaini_postgres_data`, postgres/postgres, db `school_portal`). Not `docker compose up`: compose pins host port 5432, and other projects' Postgres often hold it. Port comes from `.env`, else the existing container, else 5432 if free, else first free 5434-5450. Script refuses a port held by another container and a `DATABASE_URL` not on this machine. `--no-docker` = user runs Postgres themselves.

**Seeds:** `--seed` = `db:seed` (idempotent: `admin@school.test` / `ChangeMe123!`, surahs, rating levels). `--demo` = also `db:seed:demo` (full demo school, every login `Demo@2026!`, list in `docs/demo-credentials.md`); refuses once students exist. Demo seed rewrites tracked `docs/demo-credentials.md`; script restores it. Ask before seeding a database that already has data. Never point any of this at staging/production.

**Tests:** `--test-db` creates `school_portal_test`, writes gitignored `.env.test.local` with the right port, migrates it. Then `npm test`.

**Frontend:** `cd ../fia-frontend && bin/local-setup.sh --api local` (its own skill `local-setup`), then `npm run dev`.

- `.env` is never rewritten once it exists. Change the port by editing `DATABASE_URL` and recreating the container (`docker rm fountaini-postgres`; data stays in the volume).
- Reset local data: `docker exec fountaini-postgres psql -U postgres -c "DROP DATABASE school_portal WITH (FORCE)" -c "CREATE DATABASE school_portal"`, then setup again. Confirm with user first.
- Migrations: `deploy` only (never prompts or resets). New migration while editing schema = `npx prisma migrate dev --name ...`, not this script.
- School data (fees, classes, contacts): `docs/school-info.md` per CLAUDE.md.
