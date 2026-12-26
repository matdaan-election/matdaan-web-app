# Matdaan API and access gates

This directory is an incremental migration. The root HTML uses Firebase and the pwa directory is a separate prototype. Serve only the Express application for the new gates. Individual voter lookup is closed pending a verified identity flow. No real roll has been migrated.

Use Node 22 or later and npm ci. Configure MONGODB_URI through a secret manager with a database-scoped credential. Set CLIENT_APP_URL and ADMIN_APP_URL to the HTTPS origin serving these pages. Both gates use same-origin requests and separate secure cookies. PORT is optional. Run node src/initialize.js before npm start. It creates declared indexes without dropping existing ones. npm test runs the offline HTTP and policy checks. Run npm audit --omit=dev to check locked dependencies.

## Initial administrator

Supply ADMIN_EMAIL and ADMIN_INITIAL_PASSWORD only to a one-time protected process. Use a unique password of at least 16 characters and at most 72 UTF-8 bytes. Run node src/provision-admin.js after initialization and remove both bootstrap variables. Rerunning cannot change the existing initial administrator. There is no public registration.

## Implemented interfaces

Root serves the client gate. /admin serves the administrative gate. Both use /api/v1 and return JSON from API routes. POST calls require same-origin JSON. Sessions expire after eight hours or sooner on subscription expiry. The server rechecks current account status on every API request. The client SSE connection detects revocation on a three-second interval.

| Prefix | Route | Method and access |
|---|---|---|
| Both roles | /auth/login, /auth/logout | POST role-specific credentials, or authenticated logout |
| Both roles | /session | GET current session |
| Client | /config, /parts, /session/events | GET permitted configuration, polling stations, or revocation events |
| Admin | /auth/password | POST current and replacement password |
| Admin | /states, /cities, /vidhan-sabhas, /parts | GET and POST, owner role. Child collections require parent ID. List responses include a next cursor for the after parameter. |
| Admin | /clients | POST subscription and return private link and four-digit key |
| Admin | /clients/:id/access | POST rotate, disable or enable |
| Admin | /analytics | GET aggregate location and client counts |
| Root | /health/live, /health/ready | GET process status and MongoDB ping |

The schema and compound, unique and TTL indexes are defined in src/models.js. Each client points to a state, city, constituency and optional set of parts. Client queries derive scope from the session. Location and subscription writes use MongoDB transactions with an audit entry.

## Deployment boundary

The free Atlas cluster is empty of electoral records. Assess capacity, retention, backups and restore testing before importing a real roll. No verified Firebase backup or migration exists. Keep the former frontend available for rollback and leave production routing unchanged until the full migration is verified. Direct URL credentials require ingress query-string redaction before distribution. Never place session secrets or raw voter records in logs.

## Roll import

Install the Python dependencies with python3 -m pip install -r requirements.txt in the interpreter used by the service. The admin panel stages .csv, .xls and .xlsx data in a child process. XLS and XLSX sheets must be named Voter_List, मतदाता सूची, Voter List or Voters. Serial number and a source voter name are required. The worker recognizes Hindi and English headers, validates a part number when present, and preserves names without transliteration. Constituency workbook uploads support 64 MiB and 350,000 voter rows. The single-part staging endpoint retains its 12 MiB limit. App Ready bilingual headers are supported, including English and Hindi relative names, ward, prabhag, gat, village and colony. In the Constituency tab, use Update workbook on a saved constituency to inspect and replace its roll. XLSX imports retain the source filename and can use the station name in Part_Summary when voter rows omit the station. XLSX imports store optional per-part source totals from Part_Summary and family counts from Families. Reports and CSV exports distinguish these workbook counts from successfully imported voter counts. Contact, family IDs, political preferences, survey flags and free-text notes are excluded from the roll import. XLSX files also have a decompression budget.

POST /api/v1/admin/imports takes multipart fields assembly, part_no, mode, file and optional polling station name/address. An owner can read the job summary at /imports/:id and explicitly activate it with POST /imports/:id/confirm. Writes are staged under a fresh import ID. Activation compares the base data version and commits the pointer and audit record together. Append stages a copy of the active version before inserting new source rows. Older active versions remain available for recovery. Duplicate keys reject the staged version. Review stale staging jobs after process interruption. There is no public export endpoint. Parser checks run with python3 test/roll_test.py.

## Single owner and voter assistance

Render can provision the single owner during startup. Set ADMIN_EMAIL and ADMIN_INITIAL_PASSWORD together in the service's secret environment, deploy once, verify the owner can sign in, then remove both and redeploy. The bootstrap only inserts the fixed initial owner. Password changes revoke prior sessions. There is no public signup or reset flow.

The owner can copy a client's private link and unique four-digit key from Clients. The gate reads the private token from the URL fragment and removes the fragment from browser history. A successful login remembers the private link in an HttpOnly cookie until expiry or logout. Rotation changes both the link and the key. Initialization upgrades older credentials and revokes their online sessions. The owner can then distribute the new access details.

Individual voter lookup defaults to disabled. If the data controller has authorized in-person verification, set ASSISTED_LOOKUP_ENABLED=true. The owner checks the requester's identification and authority in person before issuing a ten-minute single-use code for one client, polling part and exact entry. The client redeems the code through POST /api/v1/client/voter-lookup. Rotation and replacement invalidate outstanding codes. Issuance is audited without recording the EPIC. Codes are stored hashed. Print, PNG and file sharing are initiated by the voter. No individual information appears in client directories or demographic filters.

Tenant logos and banners are decoded and re-encoded as bounded WebP images, stored in MongoDB media_assets, and served only after an active client session check. Media is excluded from slips. Review database capacity and backup coverage before real uploads.

Run isolated database integration checks with node integration/database.mjs; the test suite starts its own temporary replica set. Configure a Python virtual environment on PATH before executing workbook checks. Production Python dependencies are installed during Render's npm postinstall.

The owner can recover the initial account from a protected administrative process by setting the same two bootstrap variables and running node src/recover-admin.js. The stored owner email must match. Recovery changes the password, invalidates prior sessions and creates an audit entry.

Before a real-data rollout, verify source-system authorization and take a protected source backup. Restore it to an isolated environment and compare per-part row counts and EPIC/serial uniqueness. Verify an import preview and reconcile active part counts before switching traffic. Preserve the source deployment and prior active_import_id values. To roll back a code release, redeploy the previous known-good commit. A data rollback requires a separately authorized transactional pointer update and a count check. Do not delete either data version during incident recovery.

Run node src/validators.js with a temporary database-scoped migration credential that has collMod on matdaan, after schema review and before production records are accepted. The normal web credential only needs readWrite. The script applies database-level validators separately from Mongoose validation. Verify the database options with listCollections before enabling imports for live data.

## Workbook updates

The admin submits the workbook once when adding or replacing a constituency. The background job reports upload, sheet-reading and database progress. If rows need exclusion, the same uploaded file is held for review. A matching workbook receipt on the assembly skips processing when the saved roll is still current. Changed files reuse unchanged polling parts. The importer stages voter batches and publishes the new part pointers together in a MongoDB transaction.

## Field surveys

In Admin → Clients, edit a subscription, enable field surveys, choose its allowed fields and save. The assigned client can add voluntary responses from Voter Details. The server checks the active client, polling assignment, workbook and allowed fields. Workbook import never populates survey answers.

Each save appends to `survey_entries`. A unique client and submission ID makes retries idempotent. Recent responses and any existing `voter_surveys` record remain readable for permitted fields. Entries follow an exact EPIC match within the same part. Records with no EPIC stay attached to the original imported row. Deleting a client removes its surveys.

An offline save keeps a draft on that device. Reopen the voter and save online to sync. Signing out clears local drafts.
