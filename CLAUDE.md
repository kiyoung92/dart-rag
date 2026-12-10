# CLAUDE.md

Agent-facing instructions for this repository (public: `kiyoung92/dart-rag`).

## Security check before anything reaches GitHub (mandatory)

Every push to GitHub requires a passing security check first. This applies to feature branches, `develop` and `main`, and to issues, PR bodies and comments that quote code, logs or config.

1. Run the `security-reviewer` agent on the exact diff that will be pushed, for every change, including docs-only and config-only changes.
2. Run the secret checks on the staged files:
   - `.githooks/pre-commit` (enable with `git config core.hooksPath .githooks`). Never bypass it with `--no-verify`, even though the hook's own message suggests it. If you think a finding is a false positive, stop and ask the user.
   - Confirm that no `.env*` file (except `.env.example`), DB dump (`*.dump`, root `*.sql` / `*.sql.gz`, `backup-*.sql`), key file (`*.pem`, `*.key`) or `.claude/settings.local.json` is staged.
   - Confirm that the diff contains no real API keys, passwords, session tokens, password hashes, personal email addresses or local absolute paths that identify the user. Use only the GitHub noreply address.
3. Push only when the verdict is `No security blockers` and the secret checks are clean.
   - If the verdict is `Security changes required`, fix the findings and repeat the security check before pushing.
   - If the check cannot be run, it counts as not passed: do not push, and tell the user.
4. Write the verdict in the PR body under `### 보안 검사`. Never mark an unrun check as passed.

## Workflow

- GitHub flow: issue first → `feature/NN-slug` from `develop` → squash-merge PR into `develop` (`Refs #N`) → release PR `develop` → `main` with a merge commit (`Closes #N`). Use the `.github` templates.
- Write issues, PRs, commits, code comments and `docs/` in Korean. Never read or print `.env` values or API keys.
- Back up the dev DB with `pg_dump` before applying a migration, and get user approval for schema migrations.

## Docs

- Start with `docs/PROJECT_CONTEXT.md`, then `docs/PROJECT_STATUS.md` and `docs/DECISIONS.md`.
- Other references: `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/API.md`, `docs/TESTING.md`, `docs/REQUIREMENTS.md`, `docs/features/`, `docs/research/`.
