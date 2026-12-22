#!/usr/bin/env bash
# Separate disposable replica sets for suites with different ownership requirements.
set -euo pipefail
: "${GITHUB_ENV:?Run on a GitHub Actions runner}"

start_replica() {
  local prefix=$1 name=$2 port
  id=$(docker run -d -p 127.0.0.1::27017 mongo:8.0 --replSet "$name" --bind_ip_all)
  echo "${prefix}_MONGO_ID=$id" >> "$GITHUB_ENV"
  port=$(docker port "$id" 27017/tcp)
  [[ "$port" =~ ^127\.0\.0\.1:[0-9]+$ && "$port" != 127.0.0.1:27017 ]]

  for attempt in {1..30}; do
    if docker exec "$id" mongosh --quiet --eval 'db.adminCommand({ping:1})' >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  docker exec "$id" mongosh --quiet 'mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=30000' --eval "
    const result = rs.initiate({_id:'$name',members:[{_id:0,host:'127.0.0.1:27017'}]});
    if (!result.ok) throw new Error(JSON.stringify(result));
    const deadline = Date.now() + 30000;
    while (!db.hello().isWritablePrimary) {
      if (Date.now() >= deadline) throw new Error('no writable primary');
      sleep(250);
    }
  " >&2
  uri="mongodb://$port/?replicaSet=$name&directConnection=true"
}

start_replica PAPER task014rs
paper_uri=$uri
set_name=atc_bt_$(openssl rand -hex 8)
owner=$(openssl rand -hex 16)
start_replica BACKTEST "$set_name"
docker exec "$id" mongosh admin --quiet --eval "
  db.atc_backtest_test_owner.insertOne({token:'$owner'})
"
{
  echo "MONGODB_TEST_URI=$paper_uri"
  echo "BACKTEST_TEST_MONGO_URI=$uri"
  echo "BACKTEST_TEST_REPLICA_SET=$set_name"
  echo "BACKTEST_TEST_OWNER_TOKEN=$owner"
} >> "$GITHUB_ENV"
