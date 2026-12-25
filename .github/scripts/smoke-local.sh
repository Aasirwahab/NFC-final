#!/usr/bin/env bash
set -euo pipefail

[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
cli=node_modules/.bin/supabase
cleanup() {
  if [[ -n "${app_pid:-}" ]]; then kill "$app_pid" || true; fi
  "$cli" stop --no-backup
}
trap cleanup EXIT
"$cli" start --exclude realtime,storage-api,imgproxy,inbucket,studio,edge-runtime,logflare,vector,supavisor,postgres-meta >/dev/null
config=$("$cli" status -o json)
url=$(jq -er '.API_URL' <<<"$config")
[[ "$url" == http://127.0.0.1:54321 ]]
key=$(jq -er '.SERVICE_ROLE_KEY' <<<"$config")
echo "::add-mask::$key"
export SUPABASE_URL="$url" SUPABASE_SERVICE_ROLE_KEY="$key"
export NEXT_PUBLIC_SUPABASE_URL="$url" NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000
NEXT_PUBLIC_SUPABASE_ANON_KEY=$(jq -er '.ANON_KEY' <<<"$config")
export NEXT_PUBLIC_SUPABASE_ANON_KEY

curl -fsS "$url/auth/v1/admin/users" -H "apikey: $key" -H "Authorization: Bearer $key" \
  -H 'Content-Type: application/json' --data "{\"email\":\"ci@example.test\",\"password\":\"$(openssl rand -hex 24)\",\"email_confirm\":true}" >/dev/null
docker exec -i supabase_db_taplead psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/seed.sql

node_modules/.bin/next start --hostname 127.0.0.1 --port 3000 &
app_pid=$!
curl -fsS --retry 10 --retry-connrefused --retry-delay 2 "$NEXT_PUBLIC_APP_URL/api/health" \
  | jq -e '.checks.database == "ok" and .checks.queue == "ok"'
page=$(curl -fsS "$NEXT_PUBLIC_APP_URL/c/DEMXDUNE")
grep -Fq 'Vertical AI for plant hire and maritime compliance.' <<<"$page"
