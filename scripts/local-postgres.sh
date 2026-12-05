#!/usr/bin/env bash
# Throwaway PostgreSQL 16 cluster for local integration tests and demos, built from the
# installed server binaries (no Docker needed). Data lives under /tmp and is deleted on stop.
#
#   scripts/local-postgres.sh start   # prints the TEST_DATABASE_URL to export
#   scripts/local-postgres.sh stop
set -euo pipefail

PG_BIN="${PG_BIN:-$(pg_config --bindir 2>/dev/null || echo /usr/lib/postgresql/16/bin)}"
PG_DIR="${PG_DIR:-/tmp/event-package-booking-pg}"
PG_PORT="${PG_PORT:-55432}"
PG_PASSWORD="${PG_PASSWORD:-postgres}"

# initdb refuses to run as root; fall back to the postgres system user when needed.
as_owner() {
  if [ "$(id -u)" -eq 0 ]; then
    runuser -u postgres -- "$@"
  else
    "$@"
  fi
}

url() {
  echo "postgres://postgres:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/postgres"
}

start() {
  if [ -f "${PG_DIR}/data/postmaster.pid" ]; then
    echo "Already running. TEST_DATABASE_URL=$(url)"
    return
  fi
  rm -rf "${PG_DIR}"
  mkdir -p "${PG_DIR}"
  [ "$(id -u)" -eq 0 ] && chown postgres "${PG_DIR}"
  local pwfile="${PG_DIR}/pwfile"
  as_owner bash -c "printf '%s' '${PG_PASSWORD}' > '${pwfile}'"
  as_owner "${PG_BIN}/initdb" -D "${PG_DIR}/data" -U postgres --auth=scram-sha-256 \
    --pwfile="${pwfile}" --encoding=UTF8 --locale=C.UTF-8 >/dev/null
  as_owner "${PG_BIN}/pg_ctl" -D "${PG_DIR}/data" -l "${PG_DIR}/server.log" -w \
    -o "-p ${PG_PORT} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${PG_DIR} -c max_connections=200 -c fsync=off" \
    start >/dev/null
  echo "PostgreSQL $("${PG_BIN}/postgres" --version | awk '{print $3}') running on port ${PG_PORT}."
  echo "export TEST_DATABASE_URL=$(url)"
}

stop() {
  if [ -d "${PG_DIR}/data" ]; then
    as_owner "${PG_BIN}/pg_ctl" -D "${PG_DIR}/data" -m fast stop >/dev/null || true
  fi
  rm -rf "${PG_DIR}"
  echo "Stopped and removed ${PG_DIR}."
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  url) url ;;
  *) echo "usage: $0 start|stop|url" >&2; exit 2 ;;
esac
