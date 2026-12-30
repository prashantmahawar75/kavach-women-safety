#!/usr/bin/env bash
# Uses a fresh disposable DB and mocks ALL non-loopback network operations.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${KAVACH_TEST_PG:?Set loopback fixture PG URL}"
export KAVACH_PROVIDER_CAPTURE="$(mktemp /tmp/kavach-provider-test-XXXXXX)"
printf 'normal' > "$KAVACH_PROVIDER_CAPTURE.mode"
export KAVACH_FIXTURE="kavach_provider_test_$(date +%s)_$$"
export DATABASE_URL="$(node --input-type=module -e 'import pg from "pg";const u=new URL(process.env.KAVACH_TEST_PG),n=process.env.KAVACH_FIXTURE;if(u.hostname!=="127.0.0.1"||u.pathname!=="/postgres"||!/^kavach_provider_test_[0-9]+_[0-9]+$/.test(n))throw Error("Loopback disposable postgres only");const c=new pg.Client({connectionString:u.href});await c.connect();await c.query("CREATE DATABASE "+n);await c.end();u.pathname="/"+n;process.stdout.write(u.href)')"
export NODE_ENV=test HOST=127.0.0.1 PORT=5049 KAVACH_TEST_BASE=http://127.0.0.1:5049 LOCAL_DEMO=true VERCEL='' NOTIFICATION_MODE=live ROUTING_BASE_URL='' PUBLIC_APP_URL=https://fixture.example.test ADMIN_USERNAME=admin
export JWT_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')" CRON_SECRET="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
export VOICE_PROVIDER=plivo TWILIO_ENABLED=false PLIVO_ENABLED=true PLIVO_AUTH_ID=fixture PLIVO_AUTH_TOKEN=fixture-signature-secret PLIVO_CALLER_ID=+911100000000
export FAST2SMS_ENABLED=true FAST2SMS_API_KEY=fixture-key FAST2SMS_SENDER_ID=KAVACH FAST2SMS_DLT_ENTITY_ID=1234567890123456789 FAST2SMS_GUARDIAN_MESSAGE_ID=11111 FAST2SMS_OFFER_MESSAGE_ID=11112 FAST2SMS_ASSIGNMENT_MESSAGE_ID=11113 FAST2SMS_BOOKING_MESSAGE_ID=11114
export BREVO_ENABLED=true BREVO_API_KEY=fixture-key ALERT_EMAIL_FROM=alerts@example.test
node node_modules/drizzle-kit/bin.cjs push > "$KAVACH_PROVIDER_CAPTURE.schema" 2>&1
node --import ./scripts/provider-fixture-mock.mjs dist/index.js > "$KAVACH_PROVIDER_CAPTURE.server" 2>&1 & pid=$!
trap 'kill "$pid" 2>/dev/null||true;wait "$pid" 2>/dev/null||true' EXIT
for i in $(seq 1 90);do if ! kill -0 "$pid" 2>/dev/null;then tail -8 "$KAVACH_PROVIDER_CAPTURE.server";exit 1;fi;if curl -fsS "$KAVACH_TEST_BASE/" >/dev/null 2>&1;then break;fi;sleep .25;done
node scripts/provider-integration-smoke.mjs
