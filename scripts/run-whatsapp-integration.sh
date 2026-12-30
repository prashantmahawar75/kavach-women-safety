#!/usr/bin/env bash
# Only runs against a new disposable loopback database with all external fetch mocked.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${KAVACH_TEST_PG:?Set loopback fixture PG URL}"
export KAVACH_WA_CAPTURE="$(mktemp /tmp/kavach-wa-fixture-XXXXXX)"
printf 'accepted' > "$KAVACH_WA_CAPTURE.mode"
export KAVACH_FIXTURE="kavach_wa_fixture_$(date +%s)_$$"
export DATABASE_URL="$(node --input-type=module -e 'import pg from "pg";const u=new URL(process.env.KAVACH_TEST_PG),n=process.env.KAVACH_FIXTURE;if(u.hostname!=="127.0.0.1"||u.pathname!=="/postgres"||!/^kavach_wa_fixture_[0-9]+_[0-9]+$/.test(n))throw Error("Loopback disposable postgres only");const c=new pg.Client({connectionString:u.href});await c.connect();await c.query("CREATE DATABASE "+n);await c.end();u.pathname="/"+n;process.stdout.write(u.href)')"
export NODE_ENV=test HOST=127.0.0.1 PORT=5059 KAVACH_TEST_BASE=http://127.0.0.1:5059 LOCAL_DEMO=true VERCEL='' NOTIFICATION_MODE=live ROUTING_BASE_URL='' PUBLIC_APP_URL=https://wa-fixture.example.test ADMIN_USERNAME=admin
export JWT_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')" CRON_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export VOICE_PROVIDER=plivo TWILIO_ENABLED=false PLIVO_ENABLED=false FAST2SMS_ENABLED=false BREVO_ENABLED=true BREVO_API_KEY=synthetic ALERT_EMAIL_FROM=alerts@example.test
export WHATSAPP_ENABLED=true WHATSAPP_MODE=test WHATSAPP_GRAPH_VERSION=v27.0 WHATSAPP_WABA_ID=987654321 WHATSAPP_PHONE_NUMBER_ID=123456789 WHATSAPP_BUSINESS_NUMBER=+15550000000 WHATSAPP_ACCESS_TOKEN=synthetic WHATSAPP_APP_SECRET=synthetic-whatsapp-app-secret WHATSAPP_VERIFY_TOKEN=synthetic-whatsapp-verify-token WHATSAPP_TEMPLATE_NAME=kavach_check_in_v1 WHATSAPP_TEMPLATE_LANGUAGE=en_US WHATSAPP_TEST_RECIPIENTS=+919876543210
node node_modules/drizzle-kit/bin.cjs push > "$KAVACH_WA_CAPTURE.schema" 2>&1
node --import ./scripts/whatsapp-fixture-mock.mjs dist/index.js > "$KAVACH_WA_CAPTURE.server" 2>&1 & pid=$!
trap 'kill "$pid" 2>/dev/null||true;wait "$pid" 2>/dev/null||true' EXIT
for i in $(seq 1 90);do if ! kill -0 "$pid" 2>/dev/null;then tail -8 "$KAVACH_WA_CAPTURE.server";exit 1;fi;if curl -fsS "$KAVACH_TEST_BASE/" >/dev/null 2>&1;then break;fi;sleep .25;done
node scripts/whatsapp-integration-smoke.mjs
