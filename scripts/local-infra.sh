#!/usr/bin/env bash
# Local-only, authenticated single-node replica. No cloud credentials, no trading.
set -euo pipefail
umask 077
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
state="${XDG_CONFIG_HOME:-$HOME/.config}/atc-local"
store="${XDG_DATA_HOME:-$HOME/.local/share}/atc-local"
container=atc-local-mongo
vol=atc-local-mongo-data
keyvol=atc-local-mongo-key
mkdir -p "$state" "$store/backups"
chmod 700 "$state" "$store" "$store/backups"
valid=atc-local
old=atc-mongo
db=atc
node=$(command -v node)
npm=$(command -v npm)
export PATH="$(dirname "$node"):$PATH"
fail(){ printf '%s\n' "$*" >&2; exit 1; }
# Credentials are generated locally, never passed to a command argument or committed.
provision(){
  [[ ! -e "$state/db.env" && ! -e "$state/bootstrap-login.txt" ]] || fail 'Existing local credentials: refuse to overwrite; inspect existing installation.'
  ! docker container inspect "$container" >/dev/null 2>&1 || fail 'Secure container already exists.'
  ! docker volume inspect "$vol" >/dev/null 2>&1 || fail 'Secure data volume already exists.'
  ! docker volume inspect "$keyvol" >/dev/null 2>&1 || fail 'Secure key volume already exists.'
  docker inspect "$old" --format '{{.State.Running}}' | grep -qx true || fail 'Expected legacy local container is not running.'
  docker exec "$old" mongosh --quiet --eval 'if(db.hello().setName!=="rs0"||!db.hello().isWritablePrimary)quit(2)' >/dev/null
  backup="$store/backups/atc-before-secure-$(date -u +%Y%m%dT%H%M%SZ).archive.gz"
  docker exec "$old" mongodump --db "$db" --archive --gzip > "$backup"
  [[ -s "$backup" ]] || fail 'Empty backup.'
  gzip -t "$backup"
  sha256sum "$backup" > "$backup.sha256"
  docker exec "$old" mongosh --quiet --eval 'const d=db.getSiblingDB("atc");print(JSON.stringify(Object.fromEntries(d.getCollectionNames().sort().map(n=>[n,d.getCollection(n).countDocuments({})]))))' > "$backup.counts.json"
  # Named volumes retained on failure, and legacy database stays untouched until explicit cutover.
  docker volume create "$vol" >/dev/null
  docker volume create "$keyvol" >/dev/null
  openssl rand -base64 756 | docker run --rm -i -v "$keyvol:/key" --entrypoint sh mongo:8.0 -c 'umask 077; cat > /key/replica; chown 999:999 /key/replica; chmod 400 /key/replica'
  admin=$(openssl rand -hex 32)
  app=$(openssl rand -hex 32)
  password=$(openssl rand -hex 18)
  session=$(openssl rand -hex 32)
  hash=$(printf '%s' "$password" | (cd "$root"; node --input-type=module -e 'import bcrypt from "bcryptjs";import fs from "node:fs";console.log(bcrypt.hashSync(fs.readFileSync(0,"utf8"),12))'))
  printf 'ATC_ADMIN_PASSWORD=%s\nATC_APP_PASSWORD=%s\n' "$admin" "$app" > "$state/db.env"
  printf 'URL: http://127.0.0.1:3000\nUsername: local-research\nPassword: %s\n' "$password" > "$state/bootstrap-login.txt"
  cat > "$state/runtime.env" <<ENV
NODE_ENV=development
LOG_LEVEL=info
API_HOST=127.0.0.1
API_PORT=4000
API_URL=http://127.0.0.1:4000
WEB_URL=http://127.0.0.1:3000
NEXT_PUBLIC_API_URL=http://127.0.0.1:4000
MONGODB_URI=mongodb://atc-local-app:$app@127.0.0.1:27018/atc?authSource=atc&replicaSet=atc-local&directConnection=true
MONGODB_DB=atc
AUTH_MODE=session
AUTH_USERNAME=local-research
AUTH_PASSWORD_HASH=$hash
SESSION_SECRET=$session
TRADING_MODE=research
LIVE_TRADING_ENABLED=false
MT5_OBSERVER_ENABLED=true
ENABLE_SCHEDULER=false
PRIVATE_KNOWLEDGE_ENABLED=false
AI_PROVIDER=disabled
ENV
  docker run -d --name "$container" --restart unless-stopped -p 127.0.0.1:27018:27017 -v "$vol:/data/db" -v "$keyvol:/key:ro" mongo:8.0 --replSet "$valid" --bind_ip_all --keyFile /key/replica --auth >/dev/null
  for i in {1..45}; do docker exec "$container" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1 && break; sleep 1; done
  docker exec "$container" mongosh --quiet --eval 'rs.initiate({_id:"atc-local",members:[{_id:0,host:"localhost:27017"}]})' >/dev/null
  for i in {1..45}; do docker exec "$container" mongosh --quiet --eval 'if(!db.hello().isWritablePrimary) quit(2)' >/dev/null 2>&1 && break; sleep 1; done
  printf 'db.getSiblingDB("admin").createUser({user:"atc-local-admin",pwd:"%s",roles:[{role:"root",db:"admin"}]});\n' "$admin" | docker exec -i "$container" mongosh --quiet --file /dev/stdin >/dev/null
  printf 'db.getSiblingDB("admin").auth("atc-local-admin","%s"); db.getSiblingDB("atc").createUser({user:"atc-local-app",pwd:"%s",roles:[{role:"readWrite",db:"atc"}]});\n' "$admin" "$app" | docker exec -i "$container" mongosh --quiet --file /dev/stdin >/dev/null
  # Restore only the old local atc database, never admin/config/local or hosted data.
  conf=/tmp/atc-restore-config.yml
  trap 'docker exec "$container" rm -f "$conf" >/dev/null 2>&1 || true' EXIT
  printf 'uri: mongodb://atc-local-admin:%s@127.0.0.1:27017/?authSource=admin&directConnection=true\n' "$admin" | docker exec -i "$container" sh -c 'umask 077; cat > /tmp/atc-restore-config.yml'
  docker exec -i "$container" mongorestore --config "$conf" --archive --gzip --nsInclude 'atc.*' < "$backup"
  docker exec "$container" rm -f "$conf"
  trap - EXIT
  printf 'db.getSiblingDB("atc").auth("atc-local-app","%s");const d=db.getSiblingDB("atc");print(JSON.stringify(Object.fromEntries(d.getCollectionNames().sort().map(n=>[n,d.getCollection(n).countDocuments({})]))))\n' "$app" | docker exec -i "$container" mongosh --quiet --file /dev/stdin > "$backup.restored-counts.json"
  cmp "$backup.counts.json" "$backup.restored-counts.json"
  docker exec "$container" mongosh --quiet --eval 'try {db.getSiblingDB("atc").getCollectionNames();quit(2)} catch(e){if(e.code!==13)quit(3)}'
  printf '%s\n' "$backup" > "$state/verified-backup"
  echo 'Secure local replica restored; collection counts match; unauthenticated database access denied.'
}

cutover(){
  [[ -s "$state/verified-backup" && -s "$state/runtime.env" ]] || fail 'Verified migration required.'
  backup=$(cat "$state/verified-backup")
  sha256sum -c "$backup.sha256" >/dev/null
  [[ "$(docker port "$container" 27017/tcp)" == '127.0.0.1:27018' ]] || fail 'Unexpected secure port binding.'
  [[ "$(docker inspect "$container" --format '{{.State.Running}}')" == true ]] || fail 'Secure replica not running.'
  "$node" --env-file="$state/runtime.env" "$root/scripts/verify-local-db.mjs"
  # Preserve old container/volume as rollback, but prevent insecure port publication on next boot.
  docker update --restart=no "$old" >/dev/null
  docker stop "$old" >/dev/null
  echo 'Legacy database stopped, intact; secure local database is active.'
}

install_services(){
  [[ -s "$state/runtime.env" ]] || fail 'Provision local database first.'
  [[ -f "$root/apps/api/dist/index.js" && -f "$root/apps/web/.next/BUILD_ID" ]] || fail 'Build API and web with local URL first.'
  units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  mkdir -p "$units"
  [[ "$root" != *$'\n'* && "$root" != *'"'* && "$root" != *'%'* ]] || fail 'Unsupported checkout path.'
  cat > "$units/atc-local-api.service" <<UNIT
[Unit]
Description=ATC local research API (loopback only)
After=network-online.target
[Service]
Type=simple
WorkingDirectory=$root/apps/api
EnvironmentFile=$state/runtime.env
ExecStart="$node" "$root/apps/api/dist/index.js"
Restart=on-failure
RestartSec=8
NoNewPrivileges=true
UMask=0077
[Install]
WantedBy=default.target
UNIT
  cat > "$units/atc-local-web.service" <<UNIT
[Unit]
Description=ATC local research web (loopback only)
After=atc-local-api.service
Wants=atc-local-api.service
[Service]
Type=simple
WorkingDirectory=$root/apps/web
Environment=NODE_ENV=production
Environment=NEXT_PUBLIC_API_URL=http://127.0.0.1:4000
ExecStart="$node" "$root/node_modules/next/dist/bin/next" start -H 127.0.0.1 -p 3000
Restart=on-failure
RestartSec=8
NoNewPrivileges=true
UMask=0077
[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now atc-local-api.service atc-local-web.service
  echo 'Local services enabled for user manager startup; check loginctl Linger for boot without login.'
}
case "${1:-}" in
  provision) provision ;;
  cutover) cutover ;;
  services) install_services ;;
  *) fail 'Usage: scripts/local-infra.sh provision|cutover|services' ;;
esac
