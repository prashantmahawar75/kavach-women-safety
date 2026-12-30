#!/usr/bin/env bash
# Creates new synthetic databases only; never points the app at an existing DB.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${KAVACH_TEST_PG:?Set KAVACH_TEST_PG to a disposable loopback PostgreSQL /postgres admin URL}"
node --input-type=module -e 'const u=new URL(process.env.KAVACH_TEST_PG);if(!["postgres:","postgresql:"].includes(u.protocol)||u.hostname!=="127.0.0.1"||u.pathname!=="/postgres"||u.search||u.hash)throw Error("Only a disposable 127.0.0.1/postgres admin database is allowed.");'
node --input-type=module -e 'import net from "node:net";const s=net.createServer();s.on("error",()=>{console.error("Port 5000 must be free");process.exit(1)});s.listen(5000,"127.0.0.1",()=>s.close());'
export NODE_ENV=test LOCAL_DEMO=true WHATSAPP_ENABLED=false TWILIO_ENABLED=false VOICE_PROVIDER=plivo PLIVO_ENABLED=false FAST2SMS_ENABLED=false BREVO_ENABLED=false NOTIFICATION_MODE=mock VERCEL='' ROUTING_BASE_URL='' BREVO_API_KEY='' ALERT_EMAIL_FROM='' PLIVO_AUTH_ID='' PLIVO_AUTH_TOKEN='' FAST2SMS_API_KEY='' TWILIO_ACCOUNT_SID='' TWILIO_AUTH_TOKEN='' PUBLIC_APP_URL='https://synthetic.invalid'
export HOST=127.0.0.1 PORT=5000 ADMIN_USERNAME=admin CRON_SECRET='' KAVACH_TEST_BASE=http://127.0.0.1:5000
export JWT_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export KAVACH_TEST_ADMIN_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"
export ADMIN_PASSWORD_HASH="$(node -p 'require("bcrypt").hashSync(process.env.KAVACH_TEST_ADMIN_PASSWORD,10)')"
npm run check && npm run build
node --import tsx scripts/location-test.ts
node --import tsx scripts/location-watch-test.ts
node --import tsx scripts/provider-test.ts
node --import tsx scripts/twilio-test.ts
node --import tsx scripts/twilio-alert-voice-test.ts
node --import tsx scripts/zone-alert-test.ts
node --import tsx scripts/whatsapp-test.ts
log="$(mktemp)";pid=""
cleanup(){ if [ -n "$pid" ];then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true;fi; };trap cleanup EXIT
for suite in safetyregression help emergency tracking decline;do
 export KAVACH_FIXTURE="kavach_fixture_${suite}_$(date +%s)_$$"
 export DATABASE_URL="$(node --input-type=module -e 'import pg from "pg";const u=new URL(process.env.KAVACH_TEST_PG),n=process.env.KAVACH_FIXTURE;if(!/^kavach_fixture_[a-z]+_[0-9]+_[0-9]+$/.test(n))throw Error("Invalid fixture");const c=new pg.Client({connectionString:u.href});await c.connect();await c.query("CREATE DATABASE "+n);await c.end();u.pathname="/"+n;process.stdout.write(u.href)')"
 node node_modules/drizzle-kit/bin.cjs push >"$log" 2>&1
 node dist/index.js >"$log" 2>&1 & pid=$!
 ready=false; for attempt in $(seq 1 90);do if ! kill -0 "$pid" 2>/dev/null;then echo "Server exited; see $log";exit 1;fi;if curl -fsS "$KAVACH_TEST_BASE/" -o /dev/null 2>/dev/null;then ready=true;break;fi;sleep .25;done
 if [ "$ready" != true ];then echo "Server not ready; see $log";exit 1;fi
 node "scripts/$suite-smoke.mjs"; kill "$pid";wait "$pid" || true;pid=""
 echo "Passed: $suite; disposable database: $KAVACH_FIXTURE"
done
