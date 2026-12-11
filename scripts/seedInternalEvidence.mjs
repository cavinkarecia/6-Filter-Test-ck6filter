/**
 * Admin seed for locked internal research tables.
 * Idempotent ON CONFLICT DO NOTHING. Requires Postgres.
 *
 *   npm run seed:internal-evidence
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbUrl = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL || "";
if (!dbUrl) {
  console.error("Set DATABASE_URL or TEST_DATABASE_URL.");
  process.exit(1);
}
process.env.DATABASE_URL = dbUrl;

const { initDb } = await import("../lib/db.js");
const { seedInternalEvidence, latestSeedVersion, EVIDENCE_SEED_PATH, CATALOGUE_SEED_PATH } = await import(
  "../lib/internalEvidence.js"
);

await initDb();
const result = await seedInternalEvidence({
  evidencePath: EVIDENCE_SEED_PATH,
  cataloguePath: CATALOGUE_SEED_PATH,
  loadedBy: process.env.USER || process.env.USERNAME || "seed-script",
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
    },
    null,
    2
  )
);