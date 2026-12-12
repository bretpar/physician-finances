/**
 * Centralized QA-only password for disposable E2E accounts.
 *
 * Production auth rejects weak/pwned passwords (the old `Test123!` failed with
 * `weak_password`), which blocked signup-driven specs before they reached their
 * assertions. Supply a long, unique value through `E2E_QA_PASSWORD`; nothing is
 * stored in source. Test-fixture-only: never imported by `src/`.
 */
const fromEnv = process.env.E2E_QA_PASSWORD;
if (!fromEnv) {
  throw new Error("Set E2E_QA_PASSWORD before running the E2E specs; no password is kept in source.");
}
export const QA_PASSWORD: string = fromEnv;
