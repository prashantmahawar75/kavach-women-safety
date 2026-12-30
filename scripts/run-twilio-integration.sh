#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
: "${KAVACH_TEST_PG:?Set disposable loopback PostgreSQL /postgres URL}"
export KAVACH_TEST_BASE=http://127.0.0.1:5069 NODE_ENV=test HOST=127.0.0.1 PORT=5069 LOCAL_DEMO=true VERCEL='' NOTIFICATION_MODE=live ROUTING_BASE_URL='' PUBLIC_APP_URL=https://twilio-fixture.example.test ADMIN_USERNAME=admin
export JWT_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')" CRON_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export KAVACH_TEST_ADMIN_PASSWORD=Fixture-Admin-123456
export ADMIN_PASSWORD_HASH="$(node -p 'require("bcrypt").hashSync(process.env.KAVACH_TEST_ADMIN_PASSWORD,10)')"
export VOICE_PROVIDER=twilio TWILIO_ENABLED=true TWILIO_TEST_CALL_ENABLED=true TWILIO_TEST_INLINE_APPROVED=false TWILIO_ACCOUNT_SID=ACaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa TWILIO_AUTH_TOKEN=cccccccccccccccccccccccccccccccc TWILIO_API_KEY_SID='' TWILIO_API_KEY_SECRET='' TWILIO_CALLER_ID=+911100000000 TWILIO_TEST_RECIPIENTS=+919876543210 TWILIO_VERIFIED_RECIPIENTS=+919876543210 TWILIO_TEST_TWIML_URL=https://handler.twilio.com/twiml/EHaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa TWILIO_APPROVED_USE_CASE=true TWILIO_ALERT_VOICE=Polly.Aditi TWILIO_ALERT_LANGUAGE=en-IN TWILIO_ALERT_PAID_TTS_APPROVED=true
export WHATSAPP_ENABLED=false FAST2SMS_ENABLED=false BREVO_ENABLED=false PLIVO_ENABLED=true PLIVO_AUTH_ID=synthetic PLIVO_AUTH_TOKEN=synthetic PLIVO_CALLER_ID=+911100000000
pid='';trap 'if [ -n "$pid" ];then kill "$pid" 2>/dev/null||true;wait "$pid" 2>/dev/null||true;fi' EXIT
for scenario in test production-basic production-india;do
 TWILIO_MODE="${scenario%%-*}"
 export TWILIO_ALERT_PAID_TTS_APPROVED=true
 if [ "$scenario" = production-basic ];then export TWILIO_ALERT_PAID_TTS_APPROVED=false;fi
 export TWILIO_STATIC_TEST_TWIML=false; if [ "$TWILIO_MODE" = test ];then export TWILIO_STATIC_TEST_TWIML=true;fi
 export TWILIO_MODE KAVACH_TWILIO_CAPTURE="$(mktemp /tmp/kavach-twilio-fixture-XXXXXX)" KAVACH_FIXTURE="kavach_twilio_fixture_$(date +%s)_$$"
 printf 'normal' > "$KAVACH_TWILIO_CAPTURE.mode"
 export DATABASE_URL="$(node --input-type=module -e 'import pg from "pg";const u=new URL(process.env.KAVACH_TEST_PG),n=process.env.KAVACH_FIXTURE;if(u.hostname!=="127.0.0.1"||u.pathname!=="/postgres"||!/^kavach_twilio_fixture_[0-9]+_[0-9]+$/.test(n))throw Error("Loopback disposable DB only");const c=new pg.Client({connectionString:u.href});await c.connect();await c.query("CREATE DATABASE "+n);await c.end();u.pathname="/"+n;process.stdout.write(u.href)')"
 node node_modules/drizzle-kit/bin.cjs push > "$KAVACH_TWILIO_CAPTURE.schema" 2>&1
 node --import ./scripts/twilio-fixture-mock.mjs dist/index.js > "$KAVACH_TWILIO_CAPTURE.server" 2>&1 & pid=$!
 for i in $(seq 1 90);do if ! kill -0 "$pid" 2>/dev/null;then tail -8 "$KAVACH_TWILIO_CAPTURE.server";exit 1;fi;if curl -fsS "$KAVACH_TEST_BASE/" >/dev/null 2>&1;then break;fi;sleep .25;done
 node scripts/twilio-integration-smoke.mjs
 kill "$pid";wait "$pid"||true;pid=''
 sleep 1
done
