#!/usr/bin/env bash
# Explicit maintenance backup of ONLY the authenticated 11.7 local atc database.
set -euo pipefail
umask 077
config="${XDG_CONFIG_HOME:-$HOME/.config}/atc-local"
dest="${1:?Usage: backup-mongo.sh PRIVATE_BACKUP_DIRECTORY}"
container=atc-local-mongo
[[ "$(docker port "$container" 27017/tcp)" == '127.0.0.1:27018' ]] || exit 2
[[ -f "$config/db.env" && "$(stat -c %a "$config/db.env")" == 600 ]] || exit 2
if systemctl --user is-active --quiet atc-local-api.service; then
  echo 'Stop the local API and other local DB writers for maintenance; cloud stays online.' >&2
  exit 2
fi
# Trusted locally generated shell file; never source a cloud runtime env.
source "$config/db.env"
[[ "$ATC_ADMIN_PASSWORD" =~ ^[a-f0-9]{64}$ ]] || exit 2
mkdir -p "$dest"
[[ "$(stat -c %a "$dest")" == 700 ]] || { echo 'Backup directory must have mode 700.' >&2; exit 2; }
stage=$(mktemp -d "$dest/.mongo-partial-XXXXXXXX")
localconf="/tmp/atc-hybrid-dump-$(basename "$stage").yml"
drill="atc-restore-$(basename "$stage" | tr -cd 'a-zA-Z0-9')"
cleanup(){
  docker exec "$container" rm -f "$localconf" >/dev/null 2>&1 || true
  docker rm -fv "$drill" >/dev/null 2>&1 || true
  if [[ -d "$stage" ]]; then rm -rf -- "$stage"; fi
}
trap cleanup EXIT
printf 'uri: mongodb://atc-local-admin:%s@127.0.0.1:27017/?authSource=admin&directConnection=true\n' "$ATC_ADMIN_PASSWORD" |
  docker exec -i "$container" sh -c 'umask 077; cat > "$1"' sh "$localconf"
counts='const d=db.getSiblingDB("atc");print(JSON.stringify(Object.fromEntries(d.getCollectionNames().sort().map(n=>[n,d.getCollection(n).countDocuments({})]))))'
localcounts(){
  printf 'if(!db.getSiblingDB("admin").auth("atc-local-admin","%s"))quit(2);%s\n' "$ATC_ADMIN_PASSWORD" "$counts" |
    docker exec -i "$container" mongosh --quiet --file /dev/stdin
}
localcounts > "$stage/counts.json"
docker exec "$container" mongodump --config "$localconf" --db atc --archive --gzip > "$stage/atc.archive.gz"
gzip -t "$stage/atc.archive.gz"
localcounts > "$stage/after-counts.json"
cmp "$stage/counts.json" "$stage/after-counts.json"
# Disposable restore with no host ports/no network. No live database restore.
docker run --name "$drill" --network none -d "$(docker inspect "$container" --format '{{.Config.Image}}')" >/dev/null
for i in {1..45}; do
  docker exec "$drill" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1 && break
  sleep 1
done
docker exec -i "$drill" mongorestore --archive --gzip --nsInclude 'atc.*' < "$stage/atc.archive.gz"
docker exec "$drill" mongosh --quiet --eval "$counts" > "$stage/restored-counts.json"
cmp "$stage/counts.json" "$stage/restored-counts.json"
(cd "$stage"; sha256sum atc.archive.gz counts.json after-counts.json restored-counts.json > SHA256SUMS; sha256sum -c SHA256SUMS)
final="$dest/mongo-$(date -u +%Y%m%dT%H%M%SZ)-$(basename "$stage" | tail -c 9)"
mv -T "$stage" "$final"
echo "Local Mongo backup and disposable restore verified: $final"
