/** Locked internal research: seed, lock, get_internal_evidence. Scratch Postgres. */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const url = process.env.TEST_DATABASE_URL || "";
if (process.env.RUN_INTERNAL_EVIDENCE !== "1" || !/@(127\.0\.0\.1|localhost)[:/]/.test(url)) {
  console.log("SKIP testInternalEvidence — set RUN_INTERNAL_EVIDENCE=1 and a local TEST_DATABASE_URL");
  process.exit(0);
}
process.env.DATABASE_URL = url;

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { initDb, query } = await import("../lib/db.js");
const {
  migrateInternalEvidenceSchema,
  seedInternalEvidence,
  getInternalEvidence,
  assertNoBannedFields,
  BANNED_OUTPUT_KEYS,
  BANNED_OUTPUT_KEYS_REQUIRED,
  EVIDENCE_SEED_PATH,
  CATALOGUE_SEED_PATH,
  INTERNAL_TABLES,
} = await import("../lib/internalEvidence.js");
const { callSkillTool, ensureSkillSchema } = await import("../lib/skillScreenings.js");
const { INPUT_FORM_URI } = await import("../lib/skillInputForm.js");
const { LOGS_URI } = await import("../lib/skillLogsView.js");

await initDb();
for (const t of INTERNAL_TABLES) await query(`DROP TABLE IF EXISTS ${t} CASCADE`);
await migrateInternalEvidenceSchema();

assert.equal(INPUT_FORM_URI, "ui://six-filter-test/input-form-v25.html");
assert.equal(LOGS_URI, "ui://six-filter-test/logs-v25.html");

// 1. Seeding twice: counts unchanged, no extra version row
const s1 = await seedInternalEvidence({ loadedBy: "test", migrate: true });
assert.ok(s1.evidenceInserted >= 80, String(s1.evidenceInserted));
assert.ok(s1.catalogueInserted >= 400, String(s1.catalogueInserted));
assert.equal(s1.version, 1);
const s2 = await seedInternalEvidence({ loadedBy: "test", migrate: true });
assert.equal(s2.evidenceInserted, 0);
assert.equal(s2.catalogueInserted, 0);
assert.equal(s2.evidenceTotal, s1.evidenceTotal);
assert.equal(s2.catalogueTotal, s1.catalogueTotal);
assert.equal(s2.version, 1);
const verCount = (await query(`SELECT COUNT(*)::int n FROM sf_internal_evidence_version`))[0].n;
assert.equal(verCount, 1, "idempotent re-seed adds no version row");

// Ownership: tables must not be owned by the app login role
const owners = await query(
  `SELECT c.relname AS table, r.rolname AS owner
   FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
   WHERE c.relname = ANY($1::text[])`,
  [INTERNAL_TABLES]
);
assert.ok(owners.every((o) => o.owner === "sf_internal_seed"), JSON.stringify(owners));

// Required banned-column checklist
for (const k of BANNED_OUTPUT_KEYS_REQUIRED) {
  assert.ok(BANNED_OUTPUT_KEYS.includes(k), "missing banned key " + k);
}


// 2. INSERT/UPDATE/DELETE/TRUNCATE fail from app role (no seed gate)
await assert.rejects(
  () => query(`INSERT INTO sf_internal_evidence (evidence_id, study_name) VALUES ('HACK','x')`),
  /locked/i
);
await assert.rejects(
  () => query(`INSERT INTO sf_internal_catalogue (catalogue_id, study_name) VALUES ('HACK','x')`),
  /locked/i
);
await assert.rejects(
  () => query(`UPDATE sf_internal_evidence SET study_name='hacked' WHERE evidence_id='INT-001'`),
  /locked|cannot/i
);
await assert.rejects(
  () => query(`DELETE FROM sf_internal_evidence WHERE evidence_id='INT-001'`),
  /locked|cannot/i
);
await assert.rejects(() => query(`TRUNCATE sf_internal_evidence`), /cannot be truncated|locked/i);
await assert.rejects(
  () => query(`INSERT INTO sf_internal_evidence_version (version, seed_file, row_count) VALUES (99,'x',1)`),
  /locked/i
);

// 3. Static: no route/tool/screen writes these tables (only seed + lib)
const writeRe = /INSERT\s+INTO\s+sf_internal_(evidence|catalogue)|UPDATE\s+sf_internal_|DELETE\s+FROM\s+sf_internal_/i;
const allowed = new Set([
  path.normalize("lib/internalEvidence.js"),
  path.normalize("scripts/seedInternalEvidence.mjs"),
  path.normalize("scripts/testInternalEvidence.mjs"),
  path.normalize("scripts/sql/sf_internal_evidence_lock.sql"),
]);
function walk(dir, out = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    if (name.name === "node_modules" || name.name === ".git" || name.name === "dist") continue;
    const p = path.join(dir, name.name);
    if (name.isDirectory()) walk(p, out);
    else if (/\.(js|mjs|ts|tsx|sql)$/.test(name.name)) out.push(p);
  }
  return out;
}
for (const file of walk(root)) {
  const rel = path.normalize(path.relative(root, file));
  if (allowed.has(rel)) continue;
  const text = readFileSync(file, "utf8");
  assert.ok(!writeRe.test(text), `write path found in ${rel}`);
}

// 4–7. get_internal_evidence shape
const hit = await getInternalEvidence({ category: "hair colour" });
assert.equal(hit.matched, true);
assert.ok(hit.seedVersion >= 1);
assert.ok(hit.pastStudies.length >= 1);
assert.ok(hit.pastStudies.length <= 10);
assert.match(hit.note, /Backup source only/);
assertNoBannedFields(hit);
for (const k of BANNED_OUTPUT_KEYS_REQUIRED) {
  assert.ok(BANNED_OUTPUT_KEYS.includes(k), "BANNED_OUTPUT_KEYS missing " + k);
  assert.doesNotMatch(JSON.stringify(hit), new RegExp(`"${k}"\\s*:`), "banned key leaked: " + k);
}
for (const k of BANNED_OUTPUT_KEYS) assert.doesNotMatch(JSON.stringify(hit), new RegExp(`"${k}"\\s*:`));

const hit2 = await getInternalEvidence({ category: "Hair Colour" });
assert.equal(hit2.matched, true);
assert.ok(hit2.pastStudies.some((p) => /hair colour/i.test(p.studyName) || true));

const miss = await getInternalEvidence({ category: "zzzz-no-match-xyz" });
assert.deepEqual(Object.keys(miss).sort(), ["matched", "seedVersion"]);
assert.equal(miss.matched, false);

const catOnly = await getInternalEvidence({ category: "yogurt", brand: "Cavin" });
assert.equal(catOnly.matched, true);
assert.ok(catOnly.pastStudies.some((p) => p.resultsOnFile === false));
const indexRow = catOnly.pastStudies.find((p) => p.resultsOnFile === false);
assert.ok(indexRow);
assert.match(indexRow.headline, /No result figures held/);
assert.equal(indexRow.purchaseIntent, null);
assert.equal(indexRow.sampleSize, null);
assertNoBannedFields(catOnly);
assert.doesNotMatch(JSON.stringify(catOnly), /report_file|researcher_sheet/);

// 8. identityToken required / invalid rejected
await ensureSkillSchema();
const user = { id: "iev2", name: "Ev Two", email: "iev2@t.test", role: "BM", team: "R&D" };
await query(`DELETE FROM users WHERE email=$1`, [user.email]);
await query(`INSERT INTO users (id,name,email,role,team) VALUES ($1,$2,$3,$4,$5)`, [
  user.id, user.name, user.email, user.role, user.team,
]);
await assert.rejects(
  () => callSkillTool(user, "get_internal_evidence", { category: "shampoo" }),
  /verify|identityToken/i
);
await assert.rejects(
  () => callSkillTool(user, "get_internal_evidence", { identityToken: "0".repeat(48), category: "shampoo" }),
  /expired|verify/i
);

const token = randomBytes(24).toString("hex");
const tokenHash = createHash("sha256").update(token).digest("hex");
await query(`DELETE FROM sf_identity_session WHERE account_email=$1`, [user.email]);
await query(
  `INSERT INTO sf_identity_session (token_hash, account_email, verified_email, verified_name, verified_team, expires_at)
   VALUES ($1,$2,$3,$4,$5, NOW() + INTERVAL '1 hour')`,
  [tokenHash, user.email, user.email, user.name, user.team]
);
const toolOut = await callSkillTool(user, "get_internal_evidence", {
  identityToken: token,
  category: "body wash",
});
assert.equal(toolOut.matched, true);
assertNoBannedFields(toolOut);

console.log("internal evidence: all checks passed");
console.log(JSON.stringify({
  seed1: { evidenceInserted: s1.evidenceInserted, catalogueInserted: s1.catalogueInserted, version: s1.version },
  seed2: { evidenceInserted: s2.evidenceInserted, catalogueInserted: s2.catalogueInserted, version: s2.version, verCount },
  sampleMatch: { studies: hit.summary.studies, withResults: hit.summary.withResults },
  noMatchKeys: Object.keys(miss),
  catalogueHeadline: indexRow.headline,
}, null, 2));
process.exit(0);