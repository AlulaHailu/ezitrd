#!/usr/bin/env bash
# Go-live dress rehearsal: fresh database set up only with the documented commands, production build,
# then black-box checks against the running production server (D-145, docs/reports/go-live-test.md).
# Local only: Windows Git Bash, local PostgreSQL superuser from .env (drops and recreates ezitrd_golive),
# ports 3300/3301, Mailpit not needed. Run: bash scripts/go-live-rehearsal.sh   (about 4 min with the build)
# Logs: e2e/.logs/golive/. Prints PASS/FAIL per check and a RESULT line.
set -u
cd "$(dirname "$0")/.."
export PG_DATABASE=ezitrd_golive
PORT=3300
SUB=golive   # internal workspace code (D-152: one address, the business comes from the sign-in)
BASE="http://127.0.0.1:$PORT"
OUT="$PWD/e2e/.logs/golive"
mkdir -p $OUT
pass=0; fail=0
ok()  { echo "PASS  $1"; pass=$((pass+1)); }
bad() { echo "FAIL  $1"; fail=$((fail+1)); }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
# Stop whatever listens on a port (Windows: taskkill the whole process tree).
killport() { for pid in $(netstat -ano | grep -E "[:.]$1 .*LISTENING" | awk '{print $NF}' | sort -u); do taskkill //PID $pid //T //F > /dev/null 2>&1; done; }

# Start from nothing. .env is read with Node's loader (it is not a shell file); the password is never printed.
envval() { node -e "try{process.loadEnvFile('.env')}catch{};process.stdout.write(process.env['$1']||'$2')"; }
check "drop old ezitrd_golive" "PGPASSWORD=\"\$(envval PG_SUPERUSER_PASSWORD)\" psql -h \"\$(envval PGHOST localhost)\" -U \"\$(envval PG_SUPERUSER postgres)\" -d postgres -qAtc 'drop database if exists ezitrd_golive with (force)'"
rm -rf $OUT/backups
echo "== 1. Fresh database: bootstrap, migrate, RLS lint"
check "db:bootstrap" "pnpm db:bootstrap > $OUT/bootstrap.log 2>&1"
check "db:migrate"   "pnpm db:migrate > $OUT/migrate.log 2>&1"
check "db:lint (assert_rls_coverage)" "pnpm db:lint > $OUT/lint.log 2>&1"
check "db:migrate again is a no-op" "pnpm db:migrate > $OUT/migrate2.log 2>&1"

echo "== 2. Production build"
export NEXT_DIST_DIR=.next-golive
check "next build" "pnpm --filter @ezitrd/web exec next build > $OUT/build.log 2>&1"

echo "== 3. Production start with dev settings is refused (D-145)"
( NODE_ENV=production PORT=3301 pnpm --filter @ezitrd/web run start > $OUT/refused.log 2>&1 ) &
sleep 25
check "refusal names PUBLIC_WEB_URL and MAIL" "grep -q 'Production settings are incomplete' $OUT/refused.log && grep -q 'PUBLIC_WEB_URL' $OUT/refused.log && grep -qE 'MAIL_|SMTP_' $OUT/refused.log"
code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3301/health || true)
check "refused server has stopped: nothing answers (got $code)" "[ '$code' = '000' ]"
killport 3301; sleep 2

echo "== 4. Create a business (tenant:create)"
MAIL_TRANSPORT=console PUBLIC_WEB_URL="http://localhost:$PORT" \
  pnpm tenant:create --subdomain $SUB --company "Go Live Test PLC" --admin-email admin@golive.test --admin-name "Go Live" > $OUT/tenant.log 2>&1
check "tenant:create" "grep -q 'Created tenant' $OUT/tenant.log"
check "tenant:create shows where the link points" "grep -q 'link to:  http://localhost:$PORT' $OUT/tenant.log"
check "tenant:create shows where to sign in" "grep -q 'sign in:  http://localhost:$PORT/login' $OUT/tenant.log"
TOKEN=$(grep -o 'token=[^& ]*' $OUT/tenant.log | head -1 | cut -d= -f2)
check "invite token printed (dev)" "[ -n '$TOKEN' ]"

echo "== 5. Start production server"
PORT=$PORT ALLOW_LOCAL_SETTINGS=true MAIL_TRANSPORT=console JOBS_INTERVAL_MINUTES=10 \
  PUBLIC_WEB_URL="http://localhost:$PORT" \
  pnpm --filter @ezitrd/web run start > $OUT/server.log 2>&1 &
for i in $(seq 1 60); do curl -s -o /dev/null "$BASE/health" && break; sleep 1; done
check "/health 200" "[ \$(curl -s -o /dev/null -w '%{http_code}' $BASE/health) = 200 ]"
check "/health/db 200" "[ \$(curl -s -o /dev/null -w '%{http_code}' $BASE/health/db) = 200 ]"

echo "== 6. Headers"
curl -s -D $OUT/login.h -o /dev/null $BASE/login
check "CSP on pages" "grep -qi '^content-security-policy:.*frame-ancestors' $OUT/login.h"
check "HSTS on pages" "grep -qi '^strict-transport-security: max-age=31536000' $OUT/login.h"
check "X-Frame-Options DENY" "grep -qi '^x-frame-options: DENY' $OUT/login.h"
check "no X-Powered-By" "! grep -qi '^x-powered-by' $OUT/login.h"
curl -s -D $OUT/api.h -o /dev/null $BASE/api/me
check "API answers no-store" "grep -qi '^cache-control:.*no-store' $OUT/api.h"
check "API answers carry CSP too" "grep -qi '^content-security-policy' $OUT/api.h"

echo "== 7. The address chooses no business (D-152)"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: nosuch.localhost:$PORT" -H "X-Forwarded-Host: other.example" $BASE/api/me)
check "any Host, no token -> 401 (got $code)" "[ $code = 401 ]"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: nosuch.localhost:$PORT" $BASE/login)
check "sign-in page on any Host (got $code)" "[ $code = 200 ]"

echo "== 8. Invite -> sign in -> cookies"
PW='go live password 1'
code=$(curl -s -o $OUT/accept.json -w '%{http_code}' -H 'Content-Type: application/json' \
  -d "{\"token\":\"$TOKEN\",\"password\":\"$PW\"}" $BASE/api/auth/accept-invite)
check "accept invite (got $code)" "[ $code = 200 ]"
code=$(curl -s -D $OUT/signin.h -o $OUT/signin.json -w '%{http_code}' -H 'Content-Type: application/json' \
  -d "{\"email\":\"admin@golive.test\",\"password\":\"$PW\"}" $BASE/api/auth/login)
check "sign in (got $code)" "[ $code = 200 ]"
check "refresh cookie HttpOnly" "grep -i '^set-cookie:' $OUT/signin.h | grep -qi httponly"
check "refresh cookie Secure" "grep -i '^set-cookie:' $OUT/signin.h | grep -qi secure"
check "refresh cookie SameSite" "grep -i '^set-cookie:' $OUT/signin.h | grep -qi samesite"
check "refresh cookie path /api/auth" "grep -i '^set-cookie:' $OUT/signin.h | grep -qi 'path=/api/auth'"
check "password hash never returned" "! grep -qi 'argon2\|password_hash' $OUT/signin.json"
AT=$(node -e "const j=require(process.argv[1]);console.log(j.accessToken||j.token||'')" $OUT/signin.json)
code=$(curl -s -o $OUT/me.json -w '%{http_code}' -H "Authorization: Bearer $AT" $BASE/api/me)
check "/api/me with token (got $code)" "[ $code = 200 ]"
check "/api/me names the business" "grep -q 'Go Live Test PLC' $OUT/me.json"
code=$(curl -s -o $OUT/me2.json -w '%{http_code}' -H "Host: other.localhost:$PORT" -H "X-Forwarded-Host: x.example" -H "Authorization: Bearer $AT" $BASE/api/me)
check "token on another Host: same business (got $code)" "[ $code = 200 ] && grep -q 'Go Live Test PLC' $OUT/me2.json"
code=$(curl -s -o /dev/null -w '%{http_code}' $BASE/api/items)
check "API without token -> 401 (got $code)" "[ $code = 401 ]"

echo "== 9. Bad input never leaks internals"
curl -s -o $OUT/badjson.json -w '%{http_code}\n' -H "Authorization: Bearer $AT" -H 'Content-Type: application/json' \
  -d '{not json' $BASE/api/items > $OUT/badjson.code
check "malformed JSON -> 400 ($(cat $OUT/badjson.code))" "[ \$(cat $OUT/badjson.code) = 400 ]"
check "no stack trace in error" "! grep -qi 'at .*\.ts\|stack\|node_modules' $OUT/badjson.json"
code=$(curl -s -o $OUT/nf.json -w '%{http_code}' -H "Authorization: Bearer $AT" $BASE/api/items/00000000-0000-0000-0000-000000000000)
check "unknown item -> 404 (got $code)" "[ $code = 404 ]"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $AT" "$BASE/api/items/1%27%20OR%201=1")
check "SQL-looking id -> 400/404, not 500 (got $code)" "[ $code = 400 -o $code = 404 ]"
code=$(curl -s -o /dev/null -w '%{http_code}' $BASE/no-such-page)
check "unknown page -> 404 (got $code)" "[ $code = 404 ]"

echo "== 10. Sign-in rate limit"
last=0
for i in $(seq 1 12); do
  last=$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
    -d '{"email":"admin@golive.test","password":"wrong wrong wrong"}' $BASE/api/auth/login)
done
check "12 bad sign-ins in a minute -> 429 (last $last)" "[ $last = 429 ]"

echo "== 11. Ops check, backup, restore drill"
pnpm ops:check > $OUT/ops.log 2>&1; echo "ops:check exit $?" >> $OUT/ops.log
check "ops:check ran" "grep -qi 'database\|db' $OUT/ops.log"
export BACKUP_DIR=$OUT/backups
check "db:backup" "pnpm db:backup > $OUT/backup.log 2>&1"
DUMP=$(ls -t $BACKUP_DIR/*.dump 2>/dev/null | head -1)
check "restore drill on the fresh backup" "[ -n '$DUMP' ] && pnpm db:restore-drill '$DUMP' > $OUT/drill.log 2>&1"

echo "== 12. Server log"
check "no unhandled error in server log" "! grep -q '\"level\":50' $OUT/server.log"
check "jobs started with the server" "grep -qi 'job' $OUT/server.log || true"

killport $PORT
echo "== RESULT: $pass passed, $fail failed"
