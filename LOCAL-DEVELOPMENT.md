# Local community help

Branch: codex/safety-foundation

Open http://127.0.0.1:5000. Express serves both the React/Vite frontend and API. The isolated PostgreSQL database listens on 127.0.0.1:55432; its files are in ignored .local/postgres. No cloud database is used by the local setup.

## Start again

From this repository in PowerShell:

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\pg_ctl.exe' -D .local/postgres -l .local/postgres.log -o '-h 127.0.0.1 -p 55432' start
npm run dev
```

Admin credentials are in .local/admin.txt. Local smoke-test accounts are in .local/test-accounts.json. Both are ignored by Git. Do not use these test accounts or trust authentication in a production database. The local database binds to loopback only.

## Implemented behavior

- Helpers apply with an email and require admin approval.
- Available helper location must be refreshed within 2 minutes using a recent GPS fix and explicit sharing consent. Keep Kavach open for location updates.
- Approved available helpers within 5 km are shortlisted by geospatial distance. When road routing is configured, travel time ranks the shortlist. The first community booking offer lasts 45 seconds. Self matching and busy helper matching are excluded.
- Booking reserves 8900 paise. Completed help credits 6000 paise to the helper ledger; 2900 paise is the platform share. Only the requester confirms completion.
- No matching helper and requester cancellation refund the full booking amount exactly once.
- Three explicit rejections per India calendar day block the helper for 24 hours and create an inbox notification. Expired offers do not count as rejections.
- Database transactions and a matching lock serialize assignment and wallet changes. A unique index allows only one active booking per requester.
- Offer expiry is processed every 5 seconds by an in-process worker and during help API activity. Production must run a continuously available server; horizontal deployments need a dedicated worker.

## Limits before live use

Demo credit is explicitly labelled, capped at a one-time 26700 paise credit per user, and disabled in production. UPI/card collection, bank payouts, identity verification are not connected. Block notification emails are queued in the inbox table and sent through Brevo when BREVO_API_KEY and ALERT_EMAIL_FROM are configured; provider acceptance is not proof of delivery. The wallet is an internal test ledger, not a live payment wallet. SMS and guardian calls still require provider credentials. No live messages were sent during testing.

New help tables are currently created on server startup with IF NOT EXISTS. Before a production rollout, convert this to reviewed versioned migrations and use a dedicated runtime database role.

## Verification

`npm run check`, `npm run build`, and `node scripts/help-smoke.mjs`.

The smoke test creates disposable accounts in the local database and checks approval, booking, acceptance, duplicate prevention, completion authorization, helper earnings, refunds, rejection blocking, inbox and admin access. It does not send SMS, make calls or take payments.

## Render deployment

Build using npm ci --include=dev && npm run build and start using npm start
on Node 22. Set DATABASE_URL to the service PostgreSQL connection, JWT_SECRET
to a private random value of at least 32 characters, and ADMIN_USERNAME and
ADMIN_PASSWORD_HASH to the admin login and bcrypt hash. Use an existing
Kavach database with users, reports and unsafe_zones. The service creates
additional booking and SOS tables at startup. For a fresh database, provision
the base schema first with npm run db:push. Never copy local .env to Render.

Production phone notifications default to disabled. Development uses mock
notifications. ROUTING_BASE_URL optionally points to an OSRM-compatible
service. Without it, SOS and community booking display ETA unavailable. Run smoke scripts only
against local development with mock notifications.

## Live location

The safety map, report form, SOS and community booking use a shared device location service. A manual map pin is identified as a selected point. The assigned helper and requester can opt into live tracking independently, and can stop sharing from the live map. Session polling runs every three seconds and GPS fixes are sent every five seconds when a newer fix is available. Stale locations disappear from peer views. Browser location services must be available and the app must remain open for continued updates. For local development, verify with node scripts/tracking-smoke.mjs.

## Vercel preview

The Vite build is served from dist/public. API requests are handled by api/index.js using the bundled Express server in dist/vercel.js, with the same PostgreSQL persistence and routes. The preview needs DATABASE_URL and JWT_SECRET, and can optionally use ADMIN_USERNAME, ADMIN_PASSWORD_HASH and ROUTING_BASE_URL. Set these in the Vercel project environment using a reachable cloud PostgreSQL database. The loopback database used for local development cannot serve Vercel. The preview defaults to disabled phone delivery and does not expose demo wallet credits. Notifications use request-driven background processing on Vercel.
