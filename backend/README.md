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
| Admin | /clients | POST subscription and return key once |
| Admin | /clients/:id/access | POST rotate, disable or enable |
| Admin | /analytics | GET aggregate location and client counts |
| Root | /health/live, /health/ready | GET process status and MongoDB ping |

The schema and compound, unique and TTL indexes are defined in src/models.js. Each client points to a state, city, constituency and optional set of parts. Client queries derive scope from the session. Location and subscription writes use MongoDB transactions with an audit entry.

## Deployment boundary

The free Atlas cluster is empty of electoral records. Assess capacity, retention, backups and restore testing before importing a real roll. No verified Firebase backup or migration exists. Keep the former frontend available for rollback and leave production routing unchanged until the full migration is verified. Direct URL credentials require ingress query-string redaction before distribution. Never place session secrets or raw voter records in logs.

## Roll import

Install the Python dependencies with python3 -m pip install -r requirements.txt in the interpreter used by the service. The admin panel stages .csv, .xls and .xlsx data in a child process. XLS and XLSX sheets must be named मतदाता सूची, Voter List or Voters. Serial number and a source voter name are required. The worker recognizes Hindi and English headers, validates a part number when present, and preserves names without transliteration. Limits per upload are 12 MiB and 50,000 source rows. XLSX files also have a decompression budget.

POST /api/v1/admin/imports takes multipart fields assembly, part_no, mode, file and optional polling station name/address. An owner can read the job summary at /imports/:id and explicitly activate it with POST /imports/:id/confirm. Writes are staged under a fresh import ID. Activation compares the base data version and commits the pointer and audit record together. Append stages a copy of the active version before inserting new source rows. Older active versions remain available for recovery. Duplicate keys reject the staged version. Review stale staging jobs after process interruption. There is no public export endpoint. Parser checks run with python3 test/roll_test.py.
