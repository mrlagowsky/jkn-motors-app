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
6. Enum values: `ALTER TYPE … ADD VALUE` is generated for new values; removing values needs a new type.

**Settings** (`src/server/settings/registry.ts`): one JSONB row per section with a zod schema and defaults. Stored values are validated field by field: a field that no longer validates falls back to its default alone (logged), the rest stay. Add a field with a default and its form entry in `src/app/(staff)/admin/ustawienia/fields.ts` (a unit test checks the two agree). Unknown facts are `null` ([BRAK]), never invented.

**System state** (`system_state` table, `src/server/system/state.ts`): installation id and `SESSION_SECRET` fingerprint, worker heartbeat, last backup. Add a typed key there for new system-level facts — not to `settings`.

**Personal data:** a new table holding customer data must be added to the policy map in `src/server/rodo/personal-data.ts` (export / anonymise / keep, with a reason); a unit test fails otherwise.

**Backups** include every table and schema automatically (`pg_dump`), plus `STORAGE_DIR`. Nothing to do for new tables.

## Common additions

| To add | Where |
|---|---|
| A page | `src/app/(staff)/…` or `src/app/(customer)/…` (Polish URL), strings in `pl.json`; run `npx next typegen`; add its top-level prefix to `src/server/auth/proxy-rules.ts` (a unit test fails when a staff or customer route isn't covered). |
| A server action | next to the page in `actions.ts`; parse input, call a service, map `DomainError` codes to `errors.*` strings. |
| A capability | `src/lib/capabilities.ts` (+ label `admin.capabilities.<key_with_underscores>`); the team form and the checks pick it up. |
| A visit status | `pgEnum` + migration, `src/server/visits/rules.ts` transitions, `src/lib/statuses.ts`, labels in `pl.json`; maps are typed `Record<VisitStatus, …>` so the compiler lists every place, and a unit test checks labels. |
| A message | a template in `src/server/messaging/template-defaults.ts` (`npm run db:seed` adds it on every install, never overwriting edits; an earlier built-in text goes into `LEGACY_TEXTS` so unedited copies are upgraded), then `queueMessage({ templateKey, … })`. It may return `null` when an admin switched the template off. |
| A background job | queue name + definition + payload type in `src/server/jobs/queues.ts`, handler in `src/worker/handlers.ts` (the registry is exhaustive: the compiler fails on a missing handler), schedule in `src/server/jobs/schedule.ts` if recurring. |
| An SMS / e-mail provider | implement `SmsProvider` / `EmailProvider` in `src/server/messaging/`, add the env value in `src/server/env.ts` and a case in `providers.ts`; `channelLive()` decides whether the channel really delivers. |
| An env variable | `src/server/env.ts` (validated), `.env.example`, and `configProblems()` if a live install needs it. |

## Releasing

1. All checks green: `npm run typecheck && npm run lint && npm test && npm run db:check && npm run test:e2e && npm run build`.
2. Bump `version` in `package.json` (shown in Stan systemu and recorded in backups).
3. Note new assumptions in `docs/assumptions.md`, owner questions in `docs/open-questions.md`, progress in `docs/progress.md`.
4. Update the server with the steps in [INSTALL.md §12](INSTALL.md) (backup first; `db:migrate` refuses a database newer than the program).
