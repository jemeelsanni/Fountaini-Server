#!/usr/bin/env bash
# Stand Fountaini-Server up locally (API http://localhost:4000/api, docs /api/docs). Run from INSIDE the checkout:
#   bin/local-setup.sh [setup] [--plan] [--seed] [--demo] [--test-db] [--db-port N] [--no-docker]
#   bin/local-setup.sh start      DB up, refuse pending migrations, then npm run dev (foreground)
#   bin/local-setup.sh stop       stop this project's Postgres container (never another project's)
#   bin/local-setup.sh status     container, ports, migrations, /health
# setup: every check runs before the first change; anything wrong stops with "Nothing changed".
#   env      .env from .env.example when missing: fresh JWT_ACCESS_SECRET, DATABASE_URL on the chosen port.
#            An existing .env is never rewritten. Refuses a DATABASE_URL that is not on this machine.
#   db       Docker container fountaini-postgres (postgres:16, volume fountaini_postgres_data, same
#            user/password/db as docker-compose.yml). Own container instead of `docker compose up`
#            because compose pins host port 5432, often held by another project's Postgres.
#            Port: from .env, else the existing container, else 5432 if free, else first free 5434-5450.
#            --no-docker: you run Postgres yourself; only checks it answers.
#   deps     npm ci when node_modules is missing or older than package-lock.json.
#   schema   prisma migrate deploy + prisma generate (deploy, not dev: never prompts, never resets).
#   seed     --seed: npm run db:seed (idempotent: admin user + reference data).
#            --demo: also npm run db:seed:demo (refuses itself once students exist). It rewrites the
#            tracked docs/demo-credentials.md; restored afterwards when it was clean before.
#   test-db  --test-db: school_portal_test database, .env.test.local pointing at it, migrate deploy.
# Runs on macOS stock bash 3.2 and on Linux.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
die() { echo "error: $*" >&2; exit 1; }

CONTAINER="fountaini-postgres"
VOLUME="fountaini_postgres_data"
IMAGE="postgres:16"
DB_USER="postgres" DB_PASS="postgres" DB_NAME="school_portal" TEST_DB="school_portal_test"
API_PORT=4000

CMD=setup
case "${1:-}" in setup|start|stop|status) CMD="$1"; shift ;; esac
PLAN=0 SEED=0 DEMO=0 TEST=0 WANT_PORT="" DOCKER=1
while [ $# -gt 0 ]; do
  case "$1" in
    --plan)      PLAN=1; shift ;;
    --seed)      SEED=1; shift ;;
    --demo)      SEED=1; DEMO=1; shift ;;
    --test-db)   TEST=1; shift ;;
    --db-port)   WANT_PORT="${2:-}"; shift 2 ;;
    --no-docker) DOCKER=0; shift ;;
    *) die "unknown arg: $1" ;;
  esac
done
case "$WANT_PORT" in ""|[0-9]*) ;; *) die "--db-port takes a number" ;; esac
cd "$ROOT"

# ── checkout + tools ──────────────────────────────────────────────
for p in package.json package-lock.json prisma/schema.prisma .env.example; do
  [ -e "$p" ] || die "$ROOT has no $p: not a Fountaini-Server checkout. Nothing changed."
done
command -v node >/dev/null || die "node not found (need 20.19+, 22.13+ or 24+). Nothing changed."
command -v npm  >/dev/null || die "npm not found. Nothing changed."
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>=24||(a===22&&b>=13)||(a===20&&b>=19)?0:1)' \
  || die "node 20.19+, 22.13+ or 24+ needed, have $(node -v). Nothing changed."
if [ "$DOCKER" = 1 ] && [ "$CMD" != status ]; then
  command -v docker >/dev/null || die "docker not found: install Docker Desktop, or run Postgres yourself and pass --no-docker. Nothing changed."
  docker info >/dev/null 2>&1 || die "Docker daemon not running: start Docker Desktop and re-run. Nothing changed."
fi

# ── helpers ───────────────────────────────────────────────────────
env_get() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | tail -1 | tr -d "\"'" || true; }
url_host() { printf '%s' "$1" | sed -E 's#^[a-z+]+://([^@/]*@)?(\[[^]]*\]|[^/:?]+).*#\2#'; }
url_port() { local p; p="$(printf '%s' "$1" | sed -nE 's#^[a-z+]+://([^@/]*@)?(\[[^]]*\]|[^/:?]+):([0-9]+).*#\3#p')"; echo "${p:-5432}"; }
port_pid() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | head -1 || true; }
port_desc() {
  local pid; pid="$(port_pid "$1")"
  [ -z "$pid" ] && { echo "free"; return; }
  local who=""; command -v docker >/dev/null && who="$(docker ps --filter "publish=$1" --format '{{.Names}}' 2>/dev/null | head -1 || true)"
  [ -n "$who" ] && echo "in use (container $who)" || echo "in use (pid $pid: $(ps -o command= -p "$pid" | cut -c1-60))"
}
port_container() { docker ps --filter "publish=$1" --format '{{.Names}}' 2>/dev/null | head -1 || true; }
ctr_state() { local s; s="$(docker inspect -f '{{.State.Status}}' "$CONTAINER" 2>/dev/null | tr -d '[:space:]' || true)"; echo "${s:-absent}"; }
ctr_port() { docker inspect -f '{{range $p, $c := .HostConfig.PortBindings}}{{if eq $p "5432/tcp"}}{{(index $c 0).HostPort}}{{end}}{{end}}' "$CONTAINER" 2>/dev/null || true; }
need_install() { [ package-lock.json -nt node_modules/.package-lock.json ]; }  # true when node_modules missing too
wait_db() {
  local i=0
  # -h 127.0.0.1: the image's first-boot init server listens on the socket only, so TCP = really up
  until docker exec "$CONTAINER" pg_isready -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" >/dev/null 2>&1; do
    i=$((i+1)); [ "$i" -ge 60 ] && die "Postgres in $CONTAINER not ready after 60s: docker logs $CONTAINER"
    sleep 1
  done
}
db_answers() {  # TCP probe on the DATABASE_URL port, no psql needed
  node -e 'const s=require("net").connect(+process.argv[2],process.argv[1]);s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1));setTimeout(()=>process.exit(1),3000)' "$1" "$2"
}
health() {
  local c; c="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://localhost:$API_PORT/health" 2>/dev/null || true)"
  case "$c" in ""|000) echo "not running" ;; 200) echo "up (HTTP 200)" ;; *) echo "answers HTTP $c" ;; esac
}
local_host() { case "$1" in localhost|127.0.0.1|"[::1]"|host.docker.internal) return 0 ;; *) return 1 ;; esac; }
ensure_db() {  # start (or create) the container; caller has already validated port ownership
  case "$(ctr_state)" in
    running) ;;
    absent)
      docker run -d --name "$CONTAINER" --restart unless-stopped \
        -e POSTGRES_USER="$DB_USER" -e POSTGRES_PASSWORD="$DB_PASS" -e POSTGRES_DB="$DB_NAME" \
        -p "$DB_PORT:5432" -v "$VOLUME:/var/lib/postgresql/data" "$IMAGE" >/dev/null ;;
    *) docker start "$CONTAINER" >/dev/null ;;
  esac
  wait_db
}

# ── read state ────────────────────────────────────────────────────
DB_URL="$(env_get .env DATABASE_URL)"
HAVE_ENV=0; [ -f .env ] && HAVE_ENV=1
STATE="absent"; [ "$DOCKER" = 1 ] && command -v docker >/dev/null && STATE="$(ctr_state)"
CPORT=""; [ "$STATE" != absent ] && CPORT="$(ctr_port)"

if [ "$HAVE_ENV" = 1 ]; then
  [ -n "$DB_URL" ] || die ".env has no DATABASE_URL. Nothing changed."
  DB_HOST="$(url_host "$DB_URL")"; DB_PORT="$(url_port "$DB_URL")"
  local_host "$DB_HOST" || die ".env DATABASE_URL is on '$DB_HOST', not this machine: this script only manages a local dev database. Nothing changed."
  [ -z "$WANT_PORT" ] || [ "$WANT_PORT" = "$DB_PORT" ] || die "--db-port $WANT_PORT but .env already uses $DB_PORT: edit DATABASE_URL in .env yourself. Nothing changed."
else
  DB_HOST=localhost
  if [ -n "$WANT_PORT" ]; then DB_PORT="$WANT_PORT"
  elif [ -n "$CPORT" ]; then DB_PORT="$CPORT"
  elif [ -z "$(port_pid 5432)" ]; then DB_PORT=5432
  else
    DB_PORT=""; p=5434
    while [ "$p" -le 5450 ]; do [ -z "$(port_pid "$p")" ] && { DB_PORT="$p"; break; }; p=$((p+1)); done
    [ -n "$DB_PORT" ] || die "no free Postgres port in 5432, 5434-5450: pass --db-port. Nothing changed."
  fi
fi

# who holds the DB port must be us (docker mode) — never migrate into another project's Postgres
if [ "$DOCKER" = 1 ]; then
  [ -z "$CPORT" ] || [ "$CPORT" = "$DB_PORT" ] || die "container $CONTAINER publishes $CPORT but DATABASE_URL uses $DB_PORT: align them (edit .env, or docker rm $CONTAINER; data stays in volume $VOLUME). Nothing changed."
  HOLDER="$(port_container "$DB_PORT")"
  if [ -n "$(port_pid "$DB_PORT")" ] && [ "$HOLDER" != "$CONTAINER" ] && [ "$STATE" != running ]; then
    die "port $DB_PORT is $(port_desc "$DB_PORT"), not $CONTAINER. Pick another with --db-port (fresh .env only) or edit DATABASE_URL in .env. Nothing changed."
  fi
fi

# ── stop / status / start ─────────────────────────────────────────
if [ "$CMD" = stop ]; then
  [ "$DOCKER" = 1 ] || die "--no-docker: your Postgres is not managed here."
  case "$STATE" in running) docker stop "$CONTAINER" >/dev/null; echo "stopped $CONTAINER (data kept in volume $VOLUME)" ;; *) echo "$CONTAINER not running ($STATE)" ;; esac
  API_PID="$(port_pid $API_PORT)"; [ -n "$API_PID" ] && echo "API still on :$API_PORT (pid $API_PID): stop it with Ctrl-C in its terminal, or kill $API_PID"
  exit 0
fi

migrations() {  # prints pending/applied summary; needs DB up + deps
  if [ ! -d node_modules ]; then echo "unknown (deps not installed)"; return; fi
  local out; out="$(npx prisma migrate status 2>&1 || true)"
  if printf '%s' "$out" | grep -q "Database schema is up to date"; then echo "up to date"
  elif printf '%s' "$out" | grep -q "have not yet been applied"; then echo "pending: run bin/local-setup.sh"
  elif printf '%s' "$out" | grep -qi "can't reach\|P1001\|does not exist"; then echo "database not reachable"
  else echo "unknown: npx prisma migrate status"; fi
}

if [ "$CMD" = status ]; then
  cat <<EOF
Fountaini-Server local status
  checkout   $ROOT
  .env       $([ "$HAVE_ENV" = 1 ] && echo "present, db $DB_HOST:$DB_PORT/$DB_NAME" || echo "missing: run bin/local-setup.sh")
  container  $CONTAINER $STATE${CPORT:+ (port $CPORT)}
  db port    $DB_PORT $(port_desc "$DB_PORT")
  migrations $([ "$HAVE_ENV" = 1 ] && migrations || echo "unknown (no .env)")
  api        :$API_PORT $(health)
EOF
  exit 0
fi

if [ "$CMD" = start ]; then
  [ "$HAVE_ENV" = 1 ] || die "no .env: run bin/local-setup.sh first."
  need_install && die "deps out of date: run bin/local-setup.sh first."
  [ -z "$(port_pid $API_PORT)" ] || die "port $API_PORT is $(port_desc $API_PORT): API already running? bin/local-setup.sh status"
  if [ "$DOCKER" = 1 ]; then ensure_db
  else db_answers "${DB_HOST/localhost/127.0.0.1}" "$DB_PORT" || die "nothing answers on $DB_HOST:$DB_PORT: start your Postgres."
  fi
  M="$(migrations)"
  [ "$M" = "up to date" ] || die "migrations $M"
  echo "API      http://localhost:$API_PORT/api   docs http://localhost:$API_PORT/api/docs   health http://localhost:$API_PORT/health"
  exec npm run dev
fi

# ── setup: plan ───────────────────────────────────────────────────
if [ "$HAVE_ENV" = 1 ]; then ENV_PLAN="keep existing .env (db $DB_HOST:$DB_PORT)"
else ENV_PLAN="create from .env.example: new JWT_ACCESS_SECRET, DATABASE_URL on localhost:$DB_PORT"
fi
if [ "$DOCKER" = 0 ]; then DB_PLAN="--no-docker: expect Postgres on $DB_HOST:$DB_PORT"
else
  case "$STATE" in
    running) DB_PLAN="$CONTAINER running on $DB_PORT" ;;
    absent)  DB_PLAN="create $CONTAINER ($IMAGE) on $DB_PORT, volume $VOLUME" ;;
    *)       DB_PLAN="start $CONTAINER ($STATE) on $DB_PORT" ;;
  esac
fi
need_install && DEPS_PLAN="npm ci" || DEPS_PLAN="up to date, skip"
API_PID="$(port_pid $API_PORT)"
if need_install && [ -n "$API_PID" ]; then DEPS_PLAN="npm ci  (blocked: API running on :$API_PORT, pid $API_PID; stop it first)"; fi
SEED_PLAN="skip (--seed / --demo)"
[ "$SEED" = 1 ] && SEED_PLAN="npm run db:seed"
[ "$DEMO" = 1 ] && SEED_PLAN="npm run db:seed then db:seed:demo"

cat <<EOF
Fountaini-Server local setup
  checkout   $ROOT
  node       $(node -v), npm $(npm -v)
plan
  env        $ENV_PLAN
  db         $DB_PLAN
  deps       $DEPS_PLAN
  schema     prisma migrate deploy + generate
  seed       $SEED_PLAN
  test-db    $([ "$TEST" = 1 ] && echo "$TEST_DB + .env.test.local on port $DB_PORT" || echo "skip (--test-db)")
ports
  $DB_PORT postgres  $(port_desc "$DB_PORT")
  $API_PORT api       $(port_desc $API_PORT)
EOF
[ "$PLAN" = 1 ] && exit 0

# ── setup: apply ──────────────────────────────────────────────────
# npm ci deletes node_modules: never under a running tsx watch
if need_install && [ -n "$API_PID" ]; then die "deps need npm ci, but the API holds :$API_PORT (pid $API_PID). Stop it and re-run. Nothing changed."; fi
if [ "$DOCKER" = 0 ]; then
  db_answers "${DB_HOST/localhost/127.0.0.1}" "$DB_PORT" || die "nothing answers on $DB_HOST:$DB_PORT: start your Postgres. Nothing changed."
fi

if [ "$HAVE_ENV" = 0 ]; then
  SECRET="$(node -e 'console.log(require("crypto").randomBytes(48).toString("hex"))')"
  URL="postgresql://$DB_USER:$DB_PASS@localhost:$DB_PORT/$DB_NAME?schema=public"
  tmp="$(mktemp .env.XXXXXX)"
  sed -e "s#^DATABASE_URL=.*#DATABASE_URL=$URL#" -e "s#^JWT_ACCESS_SECRET=.*#JWT_ACCESS_SECRET=$SECRET#" .env.example > "$tmp"
  chmod 600 "$tmp"; mv "$tmp" .env
  echo "wrote .env (db localhost:$DB_PORT)"
fi

[ "$DOCKER" = 1 ] && ensure_db
if need_install; then npm ci; fi
npx prisma migrate deploy
npx prisma generate

if [ "$SEED" = 1 ]; then npm run db:seed; fi
if [ "$DEMO" = 1 ]; then
  CREDS=docs/demo-credentials.md
  CLEAN=0; git diff --quiet -- "$CREDS" 2>/dev/null && CLEAN=1
  npm run db:seed:demo
  # only the timestamp changes (password is static): keep the tracked file clean
  if [ "$CLEAN" = 1 ] && ! git diff --quiet -- "$CREDS" 2>/dev/null; then git checkout -- "$CREDS"; fi
fi

if [ "$TEST" = 1 ]; then
  [ "$DOCKER" = 1 ] || die "--test-db with --no-docker: create $TEST_DB yourself (see README, The test database)."
  docker exec "$CONTAINER" psql -U "$DB_USER" -tAc "SELECT 1 FROM pg_database WHERE datname='$TEST_DB'" | grep -q 1 \
    || docker exec "$CONTAINER" psql -U "$DB_USER" -qc "CREATE DATABASE $TEST_DB;"
  TURL="postgresql://$DB_USER:$DB_PASS@localhost:$DB_PORT/$TEST_DB?schema=public"
  if [ "$(env_get .env.test DATABASE_URL)" != "$TURL" ] && [ "$(env_get .env.test.local DATABASE_URL)" != "$TURL" ]; then
    tmp="$(mktemp .env.test.local.XXXXXX)"
    [ -f .env.test.local ] && { grep -v '^DATABASE_URL=' .env.test.local > "$tmp" || true; }
    echo "DATABASE_URL=$TURL" >> "$tmp"; mv "$tmp" .env.test.local
    echo "wrote .env.test.local (tests on port $DB_PORT)"
  fi
  DATABASE_URL="$TURL" npx prisma migrate deploy
fi

cat <<EOF

done
  start      bin/local-setup.sh start   (API http://localhost:$API_PORT/api, docs /api/docs)
  stop       Ctrl-C the API; bin/local-setup.sh stop for Postgres
  db         $CONTAINER on localhost:$DB_PORT ($DB_USER/$DB_PASS, $DB_NAME)
EOF
[ "$SEED" = 1 ] && echo "  admin      admin@school.test / ChangeMe123!  (unless SEED_ADMIN_* set)"
[ "$DEMO" = 1 ] && echo "  accounts   docs/demo-credentials.md  (all Demo@2026!)"
[ "$TEST" = 1 ] && echo "  tests      npm test"
echo "  frontend   cd ../fia-frontend && bin/local-setup.sh --api local"
