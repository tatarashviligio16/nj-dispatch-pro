# NJ Dispatch Pro

Cloudflare Pages dispatch board with Supabase authentication and storage. Smart Dispatch uses the US Census Geocoder and the free OpenRouteService plan for route matrices and fallback geocoding.

## Branch preview

1. Create an isolated Supabase project. Apply the [baseline](supabase/migrations/20261127000000_dispatch_baseline.sql) and [dispatch completion](supabase/migrations/20261128000000_dispatch_completion.sql) migrations in order. Insert the originating companies through the database administration console and add technicians through the application. Use synthetic jobs and technician locations for the preview.
2. Set `app_metadata.dispatch_role` to `dispatcher` or `admin` for approved users through a trusted Supabase Admin operation, preserving other app metadata. Sign out and sign in again after a role change. Disable public sign-ups for this workspace.
3. Set the Pages **Preview** environment variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to the isolated project's values. Use an `sb_publishable_` key. Set `ORS_API_KEY` as a server-side secret from a free OpenRouteService account. Serve the root and deploy `functions/` as Pages Functions.
4. Smoke test login, a rejected account, sample intake, a matching duplicate, Office approval, Smart Dispatch with valid addresses, K and NA, a roster edit and CSV export. Check the existing schema and policies against the migration before production use.

## Dispatch behavior

- Job references are unique per company for new intake. Similar jobs require a dispatcher review. Terminal records remain in history.
- Confirm location and remaining minutes to improve ETA. Unspecified active-work delay uses 15 minutes per applicable job. Routing uses a verified destination. Newark is inferred from the address. Select Newark north or South Jersey on the job when the dispatch area is known. The 45-minute ETA is a target and estimates have no live traffic or GPS feed.
- Record K to acknowledge an assignment. Overdue K appears after five minutes. NA releases the technician from the job's workload and prompts the dispatcher to notify the originating company. Office decisions and communication are recorded by dispatchers. WhatsApp opens a manual conversation.
- Import a night roster with `Name | HH:MM | optional starting address` or `Name | OFF`. An imported shift requires confirmation before a technician becomes available. A recorded wake-up call sets a ten-minute follow-up. Reminders run with the board open.
- Daily reports use Eastern dates. Assignment totals reflect each job's latest assignment timestamp. Duplicate and cancellation columns count current outcomes for that day's intake.
- Use manual judgment when a technician has a future appointment. Record a cancellation reason for price refusal. The workbook flags the Prius cutoff as uncertain. The current routing uses the conservative Office check through 2009 inclusive.

## Tests

Run `node --test tests/dispatch.test.mjs` on Node 22 or later.

The browser and database suites use synthetic fixtures. Install Playwright and its Chromium runtime, and install `@electric-sql/pglite`, then run `node tests/browser.mjs` and `node tests/database.mjs`. Set `CHROMIUM_PATH` to use an installed Chromium binary. `PLAYWRIGHT_MODULE` and `PGLITE_MODULE` can point at dependencies installed outside this checkout.
