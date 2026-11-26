# Extending the app

How to add features without breaking a live installation. Read [CLAUDE.md](../CLAUDE.md) first (architecture rules) and keep `npm run typecheck`, `npm run lint`, `npm test`, `npm run db:check` green.

## Principles

- **Rules live in `src/server/**`.** A domain service takes an `Actor` and checks role, capability, ownership and step-up 2FA itself; pages and server actions only call services. Customer queries are always scoped by the signed-in customer's id. Hiding a button is never the protection.
- **`src/server/**` stays importable by the worker and the scripts** (no `next/*`, no `server-only` there); Next-only helpers live in `src/server/auth/next.ts` and `src/app/**`.
- **Shared, client-safe constants** (capabilities, consent toggles, booking services, statuses) live in `src/lib/**` and are imported by both the server and the forms — never copy a list into a component.
- **Every UI string** is in `messages/pl.json` (Polish, "Ty" form, no dots in keys).
- **Messages out** only through `queueMessage()` → the worker; never call a provider from request code.
- **Audits** are written in the same transaction as the change; `consents` and `audit_log` are append-only.

## The database

The schema is code: `src/server/db/schema/*.ts` (Drizzle). Migrations are generated SQL files in `drizzle/`, applied in order and recorded in `drizzle.__drizzle_migrations`.

**Changing the schema**

1. Edit the schema file (or add one and export it from `schema/index.ts`).
2. `npm run db:generate -- --name short_name` → a new `drizzle/NNNN_short_name.sql` + snapshot. Review the SQL.
3. Data changes that must run once (backfills) may be appended to that SQL file **before it is ever applied anywhere**. Never edit a migration that a database has already applied — `db:migrate` detects edited and reordered files and stops.
4. `npm run db:check` (also in CI) fails when the schema and migrations disagree, e.g. a forgotten `db:generate`.
5. Prefer additive changes: new nullable columns or columns with a default, new tables, new indexes. Renames and drops in two releases (add new → migrate data → drop old later).
6. Enum values: `ALTER TYPE … ADD VALUE` is generated for new values, but no SQL of the same release may use the new value (rule 2 below); removing values needs a new type.

**Migrations on the live database.** The workshop's database holds real customers since November 2026. `update-app.ps1` runs `db:migrate` on it, in maintenance mode, after a backup and a build; a migration that fails leaves the site in maintenance until it is fixed or rolled back. Every migration follows these rules:

1. **Generate, then edit, then check.** `npm run db:generate -- --name <release>_<topic>`, hand-edit the SQL (backfills), then `npm run db:check`.
   - Never edit, renumber or reorder a migration that has shipped (a shipped file is never run again on the server; an edit only produces a warning there).
   - The new journal `when` must be greater than the last one; `db:check` enforces strictly increasing values, so the dev PC's clock must be right.
   - Prefer one migration file per release.
2. **Everything pending runs in one transaction** (drizzle's migrator). Good: a failure leaves the database untouched. So:
   - no `CREATE INDEX CONCURRENTLY`, no `VACUUM`;
   - `ALTER TYPE … ADD VALUE` is allowed, but no SQL in the same release may use the new value (`UPDATE`, `DEFAULT`, `CHECK`): PostgreSQL refuses to use it before the commit. App code may use it afterwards. For a new state, prefer `text` + `CHECK`, or a boolean / nullable column.
3. **Additive only.**
   - Allowed: new tables; new columns that are nullable or have a constant `DEFAULT` (instant in PostgreSQL 16); `DROP NOT NULL`; new indexes (a plain `CREATE INDEX` is fine: the tables are small and the app is offline during `db:migrate`).
   - Not in the same release: `DROP COLUMN`, `DROP TABLE`, `RENAME`, narrowing a type. A rename = add the new column → backfill → keep the old one → drop it in a later release.
   - UI wording is not schema: renaming what the screens call something never renames a table, a column or a template placeholder (e.g. `service_items`, `{pozycje}`).
4. **`NOT NULL` on a new column:** `ADD COLUMN … DEFAULT <constant> NOT NULL`, or add it nullable → `UPDATE` backfill → `SET NOT NULL`, in the same file.
5. **Data changes in SQL inside the migration**, never in `db:seed` or ad-hoc scripts.
   - Deterministic and guarded: harmless on an empty database (fresh install, tests) and touching only rows that still hold the old value, e.g. `WHERE name_pl = 'Płyn hamulcowy' AND requires_torque`. (`db:seed` never changes existing catalogue rows; an admin may already have changed them in Katalog.)
   - Audited in the same statement:
     ```sql
     WITH changed AS (
       UPDATE service_actions SET requires_torque = false, updated_at = now()
       WHERE name_pl = 'Płyn hamulcowy' AND requires_torque
       RETURNING id)
     INSERT INTO audit_log (entity, entity_id, action, before, after, reason)
     SELECT 'service_action', id::text, 'update', '{"requiresTorque":true}', '{"requiresTorque":false}',
            'Aktualizacja 1.1 (opinia właściciela, 26.11.2026)'
     FROM changed;
     ```
   - Never `UPDATE` or `DELETE` `consents` or `audit_log`: their append-only triggers abort the whole release. Leave new columns `NULL` for their old rows.
6. **Constraints existing data might break** (a `UNIQUE` per-year number, a `CHECK`, a foreign key):
   - backfill first so they hold; add foreign keys as `NOT VALID`, then `VALIDATE`;
   - rehearse on a restored copy of real data (below): a failure in step 8 of the update leaves the site in maintenance;
   - never rewrite identifiers customers already received (e.g. a visit number sent in an SMS); keep the old value in its own column.
7. **First statement:** `SET LOCAL lock_timeout = '10s';--> statement-breakpoint`. A forgotten pgAdmin or psql session then makes `db:migrate` fail fast instead of hanging the update; it applies to the rest of the transaction too.
8. **Neighbours of the schema** that an update also meets:
   - new settings fields need no migration (defaults live in code and reach the live install); renaming or tightening a field needs a data migration of `settings`;
   - a changed built-in template text needs its previous exact text in `LEGACY_TEXTS`, so unedited copies are upgraded and edited ones are kept;
   - a new env variable must be optional with a safe default: a required one blocks the server after the update ("Configuration errors") until someone edits `.env`;
   - job payloads (pg-boss) must still accept the old shape: jobs queued by the old version run after the update;
   - `jsonb` columns (`intake_checklist`, `scope_approval`, `quality_check`) must stay readable in their old shape;
   - a new table with customer data goes into `src/server/rodo/personal-data.ts`;
   - rows a migration inserts must also be re-inserted by `resetDb` in `tests/helpers/db.ts`.
9. **Comment each data statement** with the owner's request and its date (as in `0007_booking_services.sql`).

**Settings** (`src/server/settings/registry.ts`): one JSONB row per section with a zod schema and defaults. Stored values are validated field by field: a field that no longer validates falls back to its default alone (logged), the rest stay. Add a field with a default and its form entry in `src/app/(staff)/admin/ustawienia/fields.ts` (a unit test checks the two agree). Unknown facts are `null` ([BRAK]), never invented.

**System state** (`system_state` table, `src/server/system/state.ts`): installation id and `SESSION_SECRET` fingerprint, worker heartbeat, last backup. Add a typed key there for new system-level facts — not to `settings`.

**Personal data:** a new table holding customer data must be added to the policy map in `src/server/rodo/personal-data.ts` (export / anonymise / keep, with a reason); a unit test fails otherwise.

**Backups** include every table and schema automatically (`pg_dump`), plus `STORAGE_DIR`. Nothing to do for new tables.

## Common additions

| To add | Where |
|---|---|
| A page | `src/app/(staff)/…` or `src/app/(customer)/…` (Polish URL), strings in `pl.json`; run `npx next typegen`; add its top-level prefix to `src/server/auth/proxy-rules.ts` (a unit test fails when a staff or customer route isn't covered). |
| A server action | next to the page in `actions.ts`; parse input, call a service, map `DomainError` codes to `errors.*` strings. Its id comes from `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, its file and its export name: moving or renaming an action changes the id, so pages opened before an update can't call it any more (they are told to refresh). Rename only when needed. |
| A capability | `src/lib/capabilities.ts` (+ label `admin.capabilities.<key_with_underscores>`); the team form and the checks pick it up. |
| A visit status | `pgEnum` + migration, `src/server/visits/rules.ts` transitions, `src/lib/statuses.ts`, labels in `pl.json`; maps are typed `Record<VisitStatus, …>` so the compiler lists every place, and a unit test checks labels. |
| A message | a template in `src/server/messaging/template-defaults.ts` (`npm run db:seed` adds it on every install, never overwriting edits; an earlier built-in text goes into `LEGACY_TEXTS` so unedited copies are upgraded), then `queueMessage({ templateKey, … })`. It may return `null` when an admin switched the template off. |
| A background job | queue name + definition + payload type in `src/server/jobs/queues.ts`, handler in `src/worker/handlers.ts` (the registry is exhaustive: the compiler fails on a missing handler), schedule in `src/server/jobs/schedule.ts` if recurring. |
| An SMS / e-mail provider | implement `SmsProvider` / `EmailProvider` in `src/server/messaging/`, add the env value in `src/server/env.ts` and a case in `providers.ts`; `channelLive()` decides whether the channel really delivers. |
| An env variable | `src/server/env.ts` (validated; optional with a safe default, or the live server is blocked after the update until `.env` is edited), `.env.example`, and `configProblems()` if a live install needs it. A value the server must have from the update on is added by `scripts/windows/update-app.ps1` before the build, as it does for `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (`Add-JknActionsKey` in `scripts/windows/lib/common.ps1`). |

## Releasing

The server updates itself to the tip of the branch it follows ([INSTALL.md §12](INSTALL.md#which-branch-the-server-follows)), so whatever is pushed there goes live with the next update.

1. **All checks green:** `npm run typecheck`, `npm run lint`, `npm test`, `npm run db:check`, `npm run test:e2e`, `npm run build`.
2. **Upgrade rehearsal**, before every release that touches `drizzle/` or reads old data shapes (dev PC):
   - a throwaway PostgreSQL cluster (`initdb` in a scratch folder, its own port such as 5433, trust auth, UTF8);
   - `git worktree add` one folder at the commit the server runs and one at the release, each with its own `.env`: `DATABASE_URL` to e.g. `…/jkn_upgrade_test`, `STORAGE_DIR` and `BACKUP_DIR` in the scratch folder, `EMAIL_PROVIDER`, `SMS_PROVIDER` and `PUSH_PROVIDER` = `fake` (a restored copy holds queued messages and push subscriptions), `NODE_ENV=development`, other ports (e.g. `PORT=3100`, `WEB_INTERNAL_PORT=3101`);
   - **demo data:** in the old folder `npm ci; npm run demo:setup`, then enter by hand the shapes the release touches; in the new folder `npm ci; npm run db:migrate; npm run db:seed; npm run build; npm run demo:start` and click through;
   - **real data**, for releases with data migrations: restore the latest nightly `jkn-backup-….tar.gz` with the old folder (`npm run db:restore -- <file> --replace --force-key`; sign in with `npm run admin:reset -- --email <owner>`), then switch to the new code and run `db:migrate`. Time it, run `db:seed` twice (it must be idempotent), build, start, check the pages. The copy holds customers' personal data (RODO): keep it encrypted and delete the database and the files afterwards — or run the same rehearsal on the server itself, in a separate folder (e.g. `C:\JKN\proba`) with a second database, so the data never leaves it.
3. **Bump `version`** in `package.json` (shown in Stan systemu and recorded in backups).
4. Note new assumptions in `docs/assumptions.md`, owner questions in `docs/open-questions.md`, progress in `docs/progress.md`.
5. **Commit and fast-forward the release branch** to the tested commit. With `main` as the release branch: `git push origin feature-builder:main` (git refuses it if it isn't a fast-forward). While the server still follows `feature-builder`, push it there only when it is ready to go live.
6. **Update the server** with the steps in [INSTALL.md §12](INSTALL.md#12-updating-to-a-new-version): outside opening hours, backup first (the script does it), staff close and reopen the app afterwards. `db:migrate` refuses a database newer than the program. Once people have used the new version, never restore the pre-update backup: fix forward with a next release.
7. **Release notes for the owner**, when the update script itself changed: the server runs its *own* copy of `update-app.ps1`, so changes to the scripts take effect only from the following update.
