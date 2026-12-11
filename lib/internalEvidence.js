/**
 * Locked internal research store (evidence with figures + catalogue index).
 * Backup source for Claude — headlines only. No scoring.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { query, usingPostgres, withPgTransaction } from "./db.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SEED_DIR = path.join(ROOT, "seed");
export const EVIDENCE_SEED_PATH = path.join(SEED_DIR, "internal_evidence_seed.csv");
export const CATALOGUE_SEED_PATH = path.join(SEED_DIR, "cia_study_catalogue.csv");
export const LOCK_SQL_PATH = path.join(ROOT, "scripts", "sql", "sf_internal_evidence_lock.sql");

const SEED_GUC = "app.internal_evidence_seed";
const SEED_ROLE = "sf_internal_seed";

/** Columns / keys that must never appear in get_internal_evidence JSON. */
export const BANNED_OUTPUT_KEYS = [
  "source_file",
  "source_sheet",
  "source_row",
  "recruitment",
  "panel_type",
  "centres",
  "report_file",
  "report_link",
  "researcher_sheet",
  "researcher",
  "researchers",
  "researcher_name",
  "researcher_names",
  "target_consumer_and_benchmark_brands",
  "derived_note",
  "scale_note",
  "has_result_figures",
  "raw",
  "rows",
];

/** Minimum banned set called out in the release checklist (must stay in BANNED_OUTPUT_KEYS). */
export const BANNED_OUTPUT_KEYS_REQUIRED = [
  "report_file",
  "source_file",
  "source_sheet",
  "source_row",
  "recruitment",
  "panel_type",
  "centres",
  "researcher_sheet",
  "researcher",
  "researchers",
  "researcher_name",
  "researcher_names",
];

const EVIDENCE_COLS = [
  "evidence_id",
  "source_file",
  "source_sheet",
  "source_row",
  "study_group",
  "study_name",
  "brand",
  "category",
  "year",
  "study_type",
  "method",
  "target_consumer_and_benchmark_brands",
  "recruitment",
  "panel_type",
  "centres",
  "sample_size",
  "purchase_intent_pi",
  "apd",
  "test_score_10pt",
  "competitor_score_10pt",
  "test_score_100pt",
  "competitor_score_100pt",
  "repurchase",
  "top_box",
  "top_two_box",
  "mean_liking",
  "will_buy",
  "may_or_may_not",
  "will_not_buy",
  "scale_note",
  "category_derived",
  "division_derived",
  "derived_note",
];

const CATALOGUE_COLS = [
  "catalogue_id",
  "researcher_sheet",
  "source_file",
  "source_row",
  "period",
  "study_name",
  "division",
  "brand",
  "study_type",
  "report_file",
  "has_result_figures",
];

export function parseCsvObjects(text) {
  const rows = [];
  let i = 0;
  const s = String(text || "").replace(/^\uFEFF/, "");
  const nextField = () => {
    if (i >= s.length) return { value: "", eol: true };
    let value = "";
    if (s[i] === '"') {
      i += 1;
      while (i < s.length) {
        if (s[i] === '"') {
          if (s[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        value += s[i++];
      }
      if (s[i] === ",") i += 1;
      else if (s[i] === "\r") {
        i += 1;
        if (s[i] === "\n") i += 1;
        return { value, eol: true };
      } else if (s[i] === "\n") {
        i += 1;
        return { value, eol: true };
      }
      return { value, eol: i >= s.length };
    }
    while (i < s.length && s[i] !== "," && s[i] !== "\n" && s[i] !== "\r") value += s[i++];
    if (s[i] === ",") i += 1;
    else if (s[i] === "\r") {
      i += 1;
      if (s[i] === "\n") i += 1;
      return { value, eol: true };
    } else if (s[i] === "\n") {
      i += 1;
      return { value, eol: true };
    }
    return { value, eol: i >= s.length };
  };
  let header = null;
  while (i < s.length) {
    const fields = [];
    let eol = false;
    while (!eol && i < s.length) {
      const f = nextField();
      fields.push(f.value);
      eol = f.eol;
    }
    if (!fields.length || fields.every((x) => !String(x).trim())) continue;
    if (!header) {
      header = fields.map((h) => String(h || "").trim());
      continue;
    }
    const obj = {};
    for (let c = 0; c < header.length; c++) obj[header[c]] = fields[c] ?? "";
    rows.push(obj);
  }
  return rows;
}

const cell = (row, key) => String(row?.[key] ?? "").trim();

export function parseNum(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const m = s.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function yearOf(raw) {
  const n = parseNum(raw);
  if (n == null) return null;
  const y = Math.round(n);
  return y >= 1990 && y <= 2100 ? y : null;
}

export function yearFromPeriod(period, yearField) {
  const y = yearOf(yearField);
  if (y != null) return y;
  const m = String(period || "").match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : null;
}

function median(vals) {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function rangeStats(vals) {
  if (!vals.length) return { min: null, max: null, median: null };
  return { min: Math.min(...vals), max: Math.max(...vals), median: median(vals) };
}

export function buildEvidenceHeadline(r) {
  const bits = [];
  const pi = parseNum(r.purchase_intent_pi);
  const apd = parseNum(r.apd);
  const n = parseNum(r.sample_size);
  const top = parseNum(r.top_box);
  const like = parseNum(r.mean_liking);
  if (pi != null) bits.push(`Purchase intent ${pi}%`);
  if (apd != null) bits.push(`APD ${apd}`);
  if (top != null) bits.push(`Top box ${top}%`);
  if (like != null) bits.push(`Liking ${like}`);
  if (n != null) bits.push(`n=${n}`);
  return bits.length ? bits.join(", ") : "Result figures on file.";
}

export function buildCatalogueHeadline(r) {
  const type = cell(r, "study_type") || "study";
  const period = cell(r, "period") || "period not recorded";
  return `Study conducted (${type}, ${period}). No result figures held.`;
}

export function assertNoBannedFields(payload) {
  const blob = JSON.stringify(payload);
  for (const k of BANNED_OUTPUT_KEYS) {
    if (new RegExp(`"${k}"\\s*:`).test(blob)) {
      const err = new Error(`Internal evidence must not expose "${k}".`);
      err.status = 500;
      throw err;
    }
  }
  return true;
}

let schemaReady = null;

/**
 * App/runtime path: tables must already exist (created by migrate via seed script).
 * Does NOT apply lock SQL — that must run as migration/owner, not the request path.
 */
export async function ensureInternalEvidenceSchema() {
  if (!usingPostgres()) throw new Error("Internal evidence needs PostgreSQL.");
  if (!schemaReady) {
    schemaReady = (async () => {
      try {
        await query(`SELECT 1 FROM sf_internal_evidence LIMIT 0`);
        await query(`SELECT 1 FROM sf_internal_catalogue LIMIT 0`);
        await query(`SELECT 1 FROM sf_internal_evidence_version LIMIT 0`);
      } catch (e) {
        schemaReady = null;
        const err = new Error(
          "Internal evidence tables are missing. Run npm run seed:internal-evidence with migration/owner credentials first."
        );
        err.cause = e;
        throw err;
      }
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

/**
 * Migration/owner path only (seed script). Creates tables, transfers ownership to
 * sf_internal_seed, REVOKEs writes from the login role. Safe to re-run.
 */
export async function migrateInternalEvidenceSchema() {
  if (!usingPostgres()) throw new Error("Internal evidence needs PostgreSQL.");
  const sql = readFileSync(LOCK_SQL_PATH, "utf8");
  await withPgTransaction(async (client) => {
    await client.query(sql);
  });
  const owners = await query(
    `SELECT c.relname AS table, r.rolname AS owner
     FROM pg_class c
     JOIN pg_roles r ON r.oid = c.relowner
     WHERE c.relname = ANY($1::text[])`,
    [["sf_internal_evidence", "sf_internal_catalogue", "sf_internal_evidence_version"]]
  );
  const bad = owners.filter((o) => o.owner !== SEED_ROLE);
  if (bad.length) {
    throw new Error(
      `Lock migration incomplete: expected owner ${SEED_ROLE}, got ` +
        bad.map((b) => `${b.table}=${b.owner}`).join(", ")
    );
  }
  schemaReady = null;
  return ensureInternalEvidenceSchema();
}

/**
 * Seed exception: become table owner (sf_internal_seed) and open the INSERT GUC.
 * App runtime never calls this. UPDATE/DELETE still blocked by triggers.
 */
async function withSeedSession(fn) {
  return withPgTransaction(async (client) => {
    await client.query(`SET LOCAL ROLE ${SEED_ROLE}`);
    await client.query(`SELECT set_config($1, 'on', true)`, [SEED_GUC]);
    return fn(client);
  });
}

export async function latestSeedVersion() {
  await ensureInternalEvidenceSchema();
  const rows = await query(
    `SELECT version, seed_file, sha256, row_count, loaded_at, loaded_by
     FROM sf_internal_evidence_version ORDER BY version DESC LIMIT 1`
  );
  return rows[0] || null;
}

export async function seedInternalEvidence({
  evidencePath = EVIDENCE_SEED_PATH,
  cataloguePath = CATALOGUE_SEED_PATH,
  loadedBy = "seed-script",
  migrate = true,
} = {}) {
  if (migrate) await migrateInternalEvidenceSchema();
  else await ensureInternalEvidenceSchema();
  const evAbs = path.resolve(evidencePath);
  const catAbs = path.resolve(cataloguePath);
  const evRows = parseCsvObjects(readFileSync(evAbs, "utf8"));
  const catRows = parseCsvObjects(readFileSync(catAbs, "utf8"));
  const combinedSha = createHash("sha256")
    .update(readFileSync(evAbs))
    .update("\n")
    .update(readFileSync(catAbs))
    .digest("hex");
  const seedLabel = "seed/internal_evidence_seed.csv+seed/cia_study_catalogue.csv";

  let evidenceInserted = 0;
  let catalogueInserted = 0;

  await withSeedSession(async (client) => {
    for (const row of evRows) {
      const id = cell(row, "evidence_id");
      if (!id) continue;
      const vals = EVIDENCE_COLS.map((c) => cell(row, c));
      const ph = EVIDENCE_COLS.map((_, i) => `$${i + 1}`).join(",");
      const r = await client.query(
        `INSERT INTO sf_internal_evidence (${EVIDENCE_COLS.join(",")}) VALUES (${ph})
         ON CONFLICT (evidence_id) DO NOTHING RETURNING evidence_id`,
        vals
      );
      if (r.rowCount) evidenceInserted += 1;
    }
    for (const row of catRows) {
      const id = cell(row, "catalogue_id");
      if (!id) continue;
      const vals = CATALOGUE_COLS.map((c) => cell(row, c));
      const ph = CATALOGUE_COLS.map((_, i) => `$${i + 1}`).join(",");
      const r = await client.query(
        `INSERT INTO sf_internal_catalogue (${CATALOGUE_COLS.join(",")}) VALUES (${ph})
         ON CONFLICT (catalogue_id) DO NOTHING RETURNING catalogue_id`,
        vals
      );
      if (r.rowCount) catalogueInserted += 1;
    }

    const last = (
      await client.query(`SELECT version, sha256 FROM sf_internal_evidence_version ORDER BY version DESC LIMIT 1`)
    ).rows[0];
    const added = evidenceInserted + catalogueInserted;
    const shaNew = !last || last.sha256 !== combinedSha;
    // Version row only if rows were actually added or the sha256 is new.
    if (added > 0 || shaNew) {
      const nextVer = last ? Number(last.version) + 1 : 1;
      await client.query(
        `INSERT INTO sf_internal_evidence_version (version, seed_file, sha256, row_count, loaded_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [nextVer, seedLabel, combinedSha, evRows.length + catRows.length, loadedBy]
      );
    }
  });

  const evCount = (await query(`SELECT COUNT(*)::int n FROM sf_internal_evidence`))[0].n;
  const catCount = (await query(`SELECT COUNT(*)::int n FROM sf_internal_catalogue`))[0].n;
  const ver = await latestSeedVersion();
  return {
    evidenceInserted,
    catalogueInserted,
    evidenceTotal: evCount,
    catalogueTotal: catCount,
    sha256: combinedSha,
    version: ver?.version ?? null,
  };
}

function scoreEvidence(r, q) {
  let s = 0;
  const cat = q.category.toLowerCase();
  const bm = (q.benchmark || "").toLowerCase();
  const div = (q.division || "").toLowerCase();
  const brand = (q.brand || "").toLowerCase();
  const cd = cell(r, "category_derived").toLowerCase();
  const name = cell(r, "study_name").toLowerCase();
  const tgt = cell(r, "target_consumer_and_benchmark_brands").toLowerCase();
  const br = cell(r, "brand").toLowerCase();
  const dd = cell(r, "division_derived").toLowerCase();
  if (cd.includes(cat)) s += 4;
  if (name.includes(cat)) s += 2;
  if (bm && (tgt.includes(bm) || name.includes(bm))) s += 3;
  if (brand && (br.includes(brand) || name.includes(brand))) s += 3;
  if (div && dd.includes(div)) s += 2;
  return s;
}

function scoreCatalogue(r, q) {
  let s = 0;
  const cat = q.category.toLowerCase();
  const bm = (q.benchmark || "").toLowerCase();
  const div = (q.division || "").toLowerCase();
  const brand = (q.brand || "").toLowerCase();
  const name = cell(r, "study_name").toLowerCase();
  const br = cell(r, "brand").toLowerCase();
  const d = cell(r, "division").toLowerCase();
  if (name.includes(cat)) s += 3;
  if (bm && name.includes(bm)) s += 2;
  if (brand && (br.includes(brand) || name.includes(brand))) s += 3;
  if (div && d.includes(div)) s += 2;
  return s;
}

function toPastStudyFromEvidence(r) {
  return {
    id: cell(r, "evidence_id"),
    studyName: cell(r, "study_name"),
    year: yearOf(r.year),
    brand: cell(r, "brand") || null,
    studyType: cell(r, "study_type") || null,
    method: cell(r, "method") || null,
    sampleSize: parseNum(r.sample_size),
    purchaseIntent: parseNum(r.purchase_intent_pi),
    apd: parseNum(r.apd),
    topBox: parseNum(r.top_box),
    liking: parseNum(r.mean_liking),
    repurchase: parseNum(r.repurchase),
    headline: buildEvidenceHeadline(r),
    resultsOnFile: true,
  };
}

function toPastStudyFromCatalogue(r) {
  return {
    id: cell(r, "catalogue_id"),
    studyName: cell(r, "study_name"),
    year: yearFromPeriod(r.period, ""),
    brand: cell(r, "brand") || null,
    studyType: cell(r, "study_type") || null,
    method: null,
    sampleSize: null,
    purchaseIntent: null,
    apd: null,
    topBox: null,
    liking: null,
    repurchase: null,
    headline: buildCatalogueHeadline(r),
    resultsOnFile: false,
  };
}

export async function getInternalEvidence({ category, benchmark = "", division = "", brand = "" } = {}) {
  await ensureInternalEvidenceSchema();
  const cat = String(category || "").trim();
  if (!cat) {
    const err = new Error("category is required.");
    err.status = 400;
    throw err;
  }
  const q = {
    category: cat,
    benchmark: String(benchmark || "").trim(),
    division: String(division || "").trim(),
    brand: String(brand || "").trim(),
  };
  const ver = await latestSeedVersion();
  const seedVersion = ver ? Number(ver.version) : 0;
  const catLike = `%${cat.toLowerCase()}%`;

  const paramsE = [catLike];
  let sqlE = `SELECT * FROM sf_internal_evidence
    WHERE (lower(category_derived) LIKE $1 OR lower(study_name) LIKE $1)`;
  if (q.benchmark) {
    paramsE.push(`%${q.benchmark}%`);
    sqlE += ` AND (target_consumer_and_benchmark_brands ILIKE $${paramsE.length} OR study_name ILIKE $${paramsE.length})`;
  }
  if (q.division) {
    paramsE.push(`%${q.division.toLowerCase()}%`);
    sqlE += ` AND lower(division_derived) LIKE $${paramsE.length}`;
  }
  if (q.brand) {
    paramsE.push(`%${q.brand.toLowerCase()}%`);
    sqlE += ` AND (lower(brand) LIKE $${paramsE.length} OR lower(study_name) LIKE $${paramsE.length})`;
  }

  const paramsC = [catLike];
  const clausesC = [];
  if (q.brand) {
    paramsC.push(`%${q.brand.toLowerCase()}%`);
    clausesC.push(`(lower(study_name) LIKE $1 OR lower(brand) LIKE $2 OR lower(study_name) LIKE $2)`);
  } else {
    clausesC.push(`(lower(study_name) LIKE $1)`);
  }
  if (q.benchmark) {
    paramsC.push(`%${q.benchmark}%`);
    clausesC.push(`study_name ILIKE $${paramsC.length}`);
  }
  if (q.division) {
    paramsC.push(`%${q.division.toLowerCase()}%`);
    clausesC.push(`lower(division) LIKE $${paramsC.length}`);
  }
  const sqlC = `SELECT * FROM sf_internal_catalogue WHERE ${clausesC.join(" AND ")}`;

  const evidence = await query(sqlE, paramsE);
  const catalogue = await query(sqlC, paramsC);

  if (!evidence.length && !catalogue.length) {
    const out = { matched: false, seedVersion };
    assertNoBannedFields(out);
    return out;
  }

  const ranked = [
    ...evidence.map((r) => ({
      kind: "evidence",
      score: scoreEvidence(r, q),
      year: yearOf(r.year) || 0,
      row: r,
    })),
    ...catalogue.map((r) => ({
      kind: "catalogue",
      score: scoreCatalogue(r, q),
      year: yearFromPeriod(r.period, "") || 0,
      row: r,
    })),
  ]
    .sort((a, b) => b.score - a.score || b.year - a.year)
    .slice(0, 10);

  const pastStudies = ranked.map((x) =>
    x.kind === "evidence" ? toPastStudyFromEvidence(x.row) : toPastStudyFromCatalogue(x.row)
  );

  const withResults = pastStudies.filter((p) => p.resultsOnFile);
  const indexOnly = pastStudies.filter((p) => !p.resultsOnFile);
  const years = [...new Set(pastStudies.map((p) => p.year).filter((y) => y != null))].sort((a, b) => a - b);
  let totalSample = 0;
  const pi = [];
  const top = [];
  const like = [];
  for (const p of withResults) {
    if (p.sampleSize != null) totalSample += p.sampleSize;
    if (p.purchaseIntent != null) pi.push(p.purchaseIntent);
    if (p.topBox != null) top.push(p.topBox);
    if (p.liking != null) like.push(p.liking);
  }

  const out = {
    matched: true,
    seedVersion,
    summary: {
      studies: pastStudies.length,
      withResults: withResults.length,
      indexOnly: indexOnly.length,
      years,
      totalSample,
      purchaseIntent: rangeStats(pi),
      topBox: rangeStats(top),
      liking: rangeStats(like),
    },
    pastStudies,
    note: "Internal research, confidential. Backup source only.",
  };
  assertNoBannedFields(out);
  return out;
}

export const INTERNAL_TABLES = ["sf_internal_evidence", "sf_internal_catalogue", "sf_internal_evidence_version"];
