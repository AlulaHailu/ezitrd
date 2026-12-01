# Backups and restore (B3)

## What exists
| Command | What it does |
|---|---|
| `pnpm db:backup` | `pg_dump --format=custom` of `PG_DATABASE` into `BACKUP_DIR` (default `./backups`, git-ignored), plus `<file>.json`: row count of every table, last migration, PostgreSQL version, sha256 of the dump. Keeps the newest `BACKUP_KEEP` dumps (default 14). |
| `pnpm db:restore-drill <file> [--keep]` | Restores the dump into a **new** throwaway database `ezitrd_restore_<time>` and checks: checksum, row counts = manifest, last migration = manifest, `assert_rls_coverage()`, no stock mismatch, and the app role with no tenant set sees 0 users (fail-closed still on). Drops the throwaway database unless `--keep`. Exit code 1 if any check fails. |

Both connect as the PostgreSQL superuser (`PG_SUPERUSER`). Reason: every tenant table has FORCE ROW LEVEL
SECURITY, so the table owner sees no rows; only a superuser dumps everything (D-132). `pg_dump` / `pg_restore` must
be on `PATH` or in `PG_BIN`, and their major version must be at least the server's.

Uploaded logos are in the database (D-135, table `tenant_file`), so the dump covers them; there is no file folder to back up.

## Schedule on the server (VPS)
```
# crontab -e   (user that owns the checkout; .env holds the passwords)
15 2 * * *  cd /srv/ezitrd && pnpm db:backup >> /var/log/ezitrd/backup.log 2>&1 && <copy-off-site>
```
**Owner decision (D-136): 5 GB Alet object storage** holds the backup copies (a 14-day set of compressed dumps fits easily at beta size, ESTIMATED). It is in the same data centre as the database, so a second copy elsewhere is still needed.

`<copy-off-site>`: copy the newest `.dump` + `.json` to a second place. **Owner decides where** (B3). Alet has one
data centre, so Alet S3 alone is the same building; a copy outside Ethiopia raises the data-protection question (Q14,
legal). Example with rclone to an S3 bucket: `rclone copy backups/ alet-s3:ezitrd-backups --max-age 25h`.

`pnpm ops:check` warns when the newest file in `BACKUP_DIR` is older than 26 h (set `BACKUP_DIR` in its environment).

## Managed PostgreSQL (Alet DB Pro)
Alet keeps its own automatic backups (Pro plan: 7 days, same data centre, no point-in-time restore). **Tested
2026-12-01:** Alet gives no superuser and no BYPASSRLS (admin login with CREATEROLE, owner of the one database it
creates). Since D-150 that is enough: `pnpm db:backup` runs as `ezitrd_migrator` with `pg_dump --enable-row-security`
and sees every tenant through the `platform_access` policy. Set `PGSSLMODE=require` when dumping over the network.
The restore drill needs `CREATE DATABASE`, which Alet does not allow: run it on the owner's PC (local PostgreSQL)
with the dump copied there.

## Restore for real (after a loss)
1. Stop the app (no writes while restoring).
2. Run the drill on the chosen dump first: `pnpm db:restore-drill <file> --keep` → note the database name it kept.
3. Point `PG_DATABASE` at the kept database (or `ALTER DATABASE … RENAME` the old one away and the restored one into
   its name, as superuser), start the app, sign in to one tenant and check a few documents.
4. Write down what was lost: everything after the dump time. Tell the affected businesses.

## Drill record
Rule: a drill on the **beta server** with a real-size copy is done and written here **before the first beta business**
starts. Repeat monthly during the beta.

| Date | Where | Dump | Result |
|---|---|---|---|
| 2026-12-01 | Alet free Solo PG 16.15 (`ezitrd-roletest`) → owner's PC (PG 18) | test data, 2 tenants, 62 tables, 376 rows; dump as `ezitrd_migrator` over TLS | passed (checksum, row counts, last migration 0022, coverage, stock, fail-closed). Not the real-size drill the rule asks for. |
| 2026-11-26 | Owner's PC, PostgreSQL 18.4, dev database (`ezitrd_dev`) | 59 tables, 627 rows | **Passed**: checksum, restore 9.1 s, row counts match, last migration `0017_purchase_return_tax.sql`, RLS coverage, 0 stock mismatches, app role without tenant sees 0 users. Proves the scripts, not the server. |
