# Backup and recovery verification

The actual encrypted staging backup to private B2 and recovery on a separate Atlas Free cluster passed on 2026-12-31. For exact evidence and remaining recurring-operation requirements, see [OPERATIONAL_ACCEPTANCE.md](./OPERATIONAL_ACCEPTANCE.md). `.env.operations` is ignored and contains the existing encryption key; never upload that file or put database archives in the public application repositories.

`npm run test:backup-restore` performs a real recovery drill using two MongoMemoryServer processes on `127.0.0.1`. It does not load `.env`, accept a hosted database URI, or touch staging/production data. MongoDB Database Tools (`mongodump` and `mongorestore`) must be on PATH; alternatively set `MONGODB_TOOLS_BIN` to their directory.

The drill creates synthetic customer and booking rows, exports the selected database, restores into the second disposable server with `--drop`, and compares BSON values and the unique phone index. An unrelated database sentinel must remain unchanged, and the backup must exclude unrelated databases. Both processes and the temporary dump are removed at the end. It verifies the application scripts and a local recovery procedure, not a hosted backup schedule or disaster-recovery time objective.

Backend QA now repeats this drill on Ubuntu 24.04 and Node 22 after the test suites. Tools version 100.20.1 is pinned and checked against the SHA-256 from MongoDB's official release manifest. The same tools version passed the Windows/Node 22 local drill.

## Taking a real backup

Use a maintenance environment with authorized database credentials and a destination with enough protected storage. Set `MONGODB_URI` and `MONGODB_DB_NAME` explicitly to the intended database. If the URI contains a database path, keep it consistent with `MONGODB_DB_NAME`.

Run `npm run backup:mongo`. The command writes a dated folder under `backups/` and exports only the explicit database. Copy verified backups to the approved durable storage location and define retention/access controls. A Render Free filesystem is ephemeral; a dump left on that filesystem is not a durable backup.

## Restoring a real backup

First restore into a separate disposable target with a database-restricted account. Confirm the target hostname, database name, backup timestamp, application compatibility and write permissions. Use the same logical database name as the dump; the wrapper filters namespaces and does not rename databases.

Run `npm run restore:mongo -- <backup-directory>`. Add `--drop` only when removal of the destination collections is explicitly intended and authorized. `MONGODB_DB_NAME` adds `--nsInclude <database>.*`; wildcard names are rejected. Compare document counts, representative records, indexes and application reads after restoration. Successful process exit alone is insufficient evidence of usable recovery.

## Current release evidence

- Passed locally: 2 synthetic customers and 2 synthetic bookings recovered into a separate disposable MongoDB instance. ObjectId, Date, Decimal128 and the unique index were preserved. The stale target row was removed; an unrelated database was unchanged.
- Passed regression tests: explicit backup database, restore namespace scope, and rejection of wildcard database names.
- Passed additional safeguards: authenticated archive encryption, corrupted download rejection, scoped retention keeping the latest verified backup, and a real encrypted MongoDB archive restored into a separate disposable namespace with BSON values and the unique index preserved. Maintenance credentials now use temporary protected config files rather than process arguments; raw database-tool output is suppressed.
- Passed actual hosted staging recovery: private encrypted B2 archive (26,114 bytes) restored into a separate Atlas Free cluster; 19 collections, 313 documents, 141 indexes and BSON hashes matched an unchanged source. The full drill took 28,205ms. Subsequent overwrite was refused. Controlled-clock retention deleted only an encrypted synthetic canary and preserved the real archive. B2 hidden-version expiry is configured for one day; no naturally elapsed retention cycle is claimed.
- Passed daily backup automation/failure alerts: the independent operations repo has an enabled 03:23 UTC timer; actual hosted run 53048966133 passed and closed its earlier real failure incident. The newly generated archive was independently authenticated using the existing owner key. Its main-only environment holds restricted backup credentials and no recovery credential. The old application-repo backup workflow stays disabled. See the operational acceptance document for run links.
- Operating limits: natural retention/lifecycle aging and future timer executions are not claimed in advance; the observed small-snapshot drill time is not a recovery SLA. These limits are not additional tasks in the owner's frozen pilot scope. No production backup or application failover was performed. The recovery database is now populated and intentionally retained; do not rerun recovery without an approved empty target or separately reviewed cleanup.

References: [mongodump](https://www.mongodb.com/docs/database-tools/mongodump/), [mongorestore](https://www.mongodb.com/docs/database-tools/mongorestore/), [Render Free storage limitations](https://render.com/docs/free#local-files-lost-on-redeploy).
