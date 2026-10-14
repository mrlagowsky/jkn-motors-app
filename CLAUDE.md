@AGENTS.md

# JKN Motors app — working notes

- **Specs:** `docs/spec/build-specification.txt` (scope, roles, screens, phases — wins on those) and `docs/spec/SPEC.md` + `data/` + `brand/` (facts, brand, tone, rules R1–R8). Tags: [FAKT] rely on it; [PROPOZYCJA] build as a configurable default and add to `docs/assumptions.md`; [BRAK] never invent — make it a setting or env var and add to `docs/open-questions.md`.
- **Phases:** build spec §15. Status and next steps in `docs/progress.md`; after each phase update progress, assumptions and open questions.
- **Rules live in `src/server/**`:** domain services take an `Actor` and enforce role, capability, ownership and step-up 2FA themselves. Customer-facing queries are always scoped by the signed-in customer's id. Pages/actions never pass ids from the request as ownership.
- **Next-only helpers** (`cookies()`, `redirect()`) stay in `src/server/auth/next.ts` and `src/app/**`; keep `src/server/**` importable by the worker and scripts (no `server-only`, no `next/*` there).
- **UI text:** Polish, "Ty" form, in `messages/pl.json` only (no dots in message keys). Formats via `src/lib/format.ts`. Brand: dark theme, red only as accent, `display` style for titles, speed lines as eyebrows, 48 px targets.
- **Messages out:** always `queueMessage()` → worker. Never call providers from request code.
- **Append-only:** `consents`, `audit_log` (DB triggers). Record audits in the same transaction as the change.
- **Commands:** `npm run dev` (web + worker), `npm test`, `npm run test:e2e`, `npm run typecheck`, `npm run lint`, `npm run db:generate` then `npm run db:migrate`.
- **Windows dev box:** git is GitHub Desktop's bundled binary (`%LOCALAPPDATA%\GitHubDesktop\app-*\resources\app\git\cmd\git.exe`); Node and PostgreSQL 16 installed via winget; refresh PATH in each shell.
