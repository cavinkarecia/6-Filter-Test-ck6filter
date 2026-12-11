/**
 * Admin / migration seed for locked internal research tables.
 *
 * Uses migration/owner credentials (SEED_DATABASE_URL or DATABASE_URL), NOT a
 * stripped-down app-only role. Applies scripts/sql/sf_internal_evidence_lock.sql
 * (ownership -> sf_internal_seed, REVOKE writes from the login role), then
 * INSERTs with SET ROLE sf_internal_seed + seed GUC.
 *
 *   npm run seed:internal-evidence
 *
 * Prefer SEED_DATABASE_URL / INTERNAL_EVIDENCE_DATABASE_URL when the runtime
 * DATABASE_URL is a non-owner app role.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbUrl =
  process.env.SEED_DATABASE_URL ||
  process.env.INTERNAL_EVIDENCE_DATABASE_URL ||
  process.env.DATABASE_URL ||
  process.env.TEST_DATABASE_URL ||
  "";
if (!dbUrl) {
  console.error("Set SEED_DATABASE_URL (preferred) or DATABASE_URL / TEST_DATABASE_URL.");
  process.exit(1);
}
process.env.DATABASE_URL = dbUrl;

const { initDb } = await import("../lib/db.js");
const {
  seedInternalEvidence,
  latestSeedVersion,
  EVIDENCE_SEED_PATH,
  CATALOGUE_SEED_PATH,
} = await import("../lib/internalEvidence.js");

await initDb();
const result = await seedInternalEvidence({
  evidencePath: EVIDENCE_SEED_PATH,
  cataloguePath: CATALOGUE_SEED_PATH,
  loadedBy: process.env.USER || process.env.USERNAME || "seed-script",
  migrate: true,
});
const latest = await latestSeedVersion();
console.log(
  JSON.stringify(
    {
      ok: true,
      ...result,
      latest,
      paths: { evidence: EVIDENCE_SEED_PATH, catalogue: CATALOGUE_SEED_PATH },
      cwd: root,
      note:
        "Seed exception: SET ROLE sf_internal_seed + app.internal_evidence_seed=on. App runtime has SELECT only.",
    },
    null,
    2
  )
);