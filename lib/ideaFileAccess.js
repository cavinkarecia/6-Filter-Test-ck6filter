/**
 * Signed, short-lived idea PDF links for the MCP Logs view.
 * Tokens bind (viewer id, ideaId, kind) and expire in 15 minutes.
 * PDFs are generated with pdfkit from the saved record and cached by (ideaId, version, kind).
 * Bulk downloads: GET /files/bulk/:kind?t=TOKEN (pdf|xlsx), same TTL and hierarchy checks.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { query } from "./db.js";
import {
  buildSkillDownload,
  buildBulkReportPdf,
  buildBulkReportXlsx,
  propositionSlug,
  fileDate,
  BULK_MAX_IDEAS,
} from "./skillIdeaDownloads.js";
import { getSkillIdeaForWeb, ensureSkillSchema } from "./skillScreenings.js";

const TTL_SEC = 15 * 60;
const KINDS = new Set(["input", "output"]);
const BULK_KINDS = new Set(["pdf", "xlsx"]);
export const BULK_SKILL_VERSION = "v8-fast-1-bulk";
export const BULK_LAST_BATCH_HOURS = 2;

function secret() {
  const s = String(process.env.SESSION_SECRET || "").trim();
  if (s) return s;
  if (process.env.RENDER || process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET must be set for idea file tokens.");
  }
  return "local-dev-only-not-for-production";
}

function hmac(body) {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

function sigOk(a, b) {
  const left = createHmac("sha256", "primus-file-sig").update(String(a || "")).digest();
  const right = createHmac("sha256", "primus-file-sig").update(String(b || "")).digest();
  return timingSafeEqual(left, right);
}

/** Viewer key used in tokens — never put name/email in the URL; only inside the signed blob. */
export function viewerKey(user) {
  return String(user?.id || user?.email || "").trim().toLowerCase();
}

export function signIdeaFileToken({ viewer, ideaId, kind, exp }) {
  const payload = {
    u: viewerKey(viewer),
    i: String(ideaId || "").trim(),
    k: kind === "input" ? "input" : "output",
    e: Number(exp) || Math.floor(Date.now() / 1000) + TTL_SEC,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${hmac(body)}`;
}

export function verifyIdeaFileToken(token) {
  if (!token) return null;
  const [body, sig] = String(token).split(".");
  if (!body || !sig || !sigOk(sig, hmac(body))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (!p || typeof p !== "object") return null;
    if (!p.u || !p.i || !KINDS.has(p.k)) return null;
    if (!Number.isFinite(Number(p.e)) || Number(p.e) < Math.floor(Date.now() / 1000)) return null;
    return { viewer: String(p.u), ideaId: String(p.i), kind: p.k, exp: Number(p.e) };
  } catch {
    return null;
  }
}

let cacheReady = null;
export async function ensureIdeaFileCache() {
  if (cacheReady) return cacheReady;
  cacheReady = (async () => {
    await ensureSkillSchema();
    await query(`CREATE TABLE IF NOT EXISTS sf_idea_file_cache (
      idea_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      kind TEXT NOT NULL,
      filename TEXT NOT NULL,
      body BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (idea_id, version, kind),
      CONSTRAINT sf_idea_file_cache_kind_chk CHECK (kind IN ('input', 'output'))
    )`);
  })().catch((e) => {
    cacheReady = null;
    throw e;
  });
  return cacheReady;
}

function publicOrigin() {
  return String(process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || "https://ck-6-filter-test-88wu.onrender.com").replace(
    /\/$/,
    ""
  );
}

function hasStoredInputs(inputs) {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) return false;
  return Object.keys(inputs).some((k) => {
    const v = inputs[k];
    return v != null && String(v).trim() !== "";
  });
}

/** Mint Input/Output URLs for one idea the viewer may see. */
export function mintIdeaFileLinks(viewer, idea, { origin } = {}) {
  const base = (origin || publicOrigin()).replace(/\/$/, "");
  const id = String(idea.ideaId || idea.id || "").trim();
  const ver = Number(idea.version) || 1;
  const exp = Math.floor(Date.now() / 1000) + TTL_SEC;
  const outTok = signIdeaFileToken({ viewer, ideaId: id, kind: "output", exp });
  const output = `${base}/files/idea/${encodeURIComponent(id)}/output?t=${encodeURIComponent(outTok)}`;
  const inputs = idea.inputs != null ? idea.inputs : idea.inputValues;
  const hasInput = idea.hasInput != null ? Boolean(idea.hasInput) : hasStoredInputs(inputs);
  let input = null;
  if (hasInput) {
    const inTok = signIdeaFileToken({ viewer, ideaId: id, kind: "input", exp });
    input = `${base}/files/idea/${encodeURIComponent(id)}/input?t=${encodeURIComponent(inTok)}`;
  }
  return { input, output, version: ver, expiresInSec: TTL_SEC, hasInput };
}

async function auditDownload(ideaId, byEmail, kind, version) {
  await query(`INSERT INTO sf_idea_audit (idea_id, action, by_email, detail_json) VALUES ($1,$2,$3,$4)`, [
    ideaId,
    "file_download",
    byEmail || "",
    JSON.stringify({ kind, version }),
  ]);
}

function downloadKind(kind) {
  return kind === "input" ? "inputs" : "output";
}

async function loadCached(ideaId, version, kind) {
  const rows = await query(
    `SELECT filename, body FROM sf_idea_file_cache WHERE idea_id = $1 AND version = $2 AND kind = $3`,
    [ideaId, version, kind]
  );
  const r = rows[0];
  if (!r) return null;
  return { filename: r.filename, body: Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body) };
}

async function saveCached(ideaId, version, kind, filename, body) {
  await query(
    `INSERT INTO sf_idea_file_cache (idea_id, version, kind, filename, body)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (idea_id, version, kind) DO UPDATE SET filename = EXCLUDED.filename, body = EXCLUDED.body, created_at = NOW()`,
    [ideaId, version, kind, filename, body]
  );
}

function fileNameFor(doc, kind) {
  const slug = propositionSlug(doc.proposition);
  const day = fileDate(doc.recordedAt);
  const suffix = kind === "input" ? "Input" : "Report";
  return `6F_${slug}_${day}_${suffix}.pdf`;
}

/** Build (or load cache) a PDF for an idea the user can see. */
export async function getOrBuildIdeaPdf(user, ideaId, kind) {
  await ensureIdeaFileCache();
  if (!KINDS.has(kind)) {
    const e = new Error("Unknown file kind.");
    e.status = 400;
    throw e;
  }
  const doc = await getSkillIdeaForWeb(user, ideaId);
  if (kind === "input" && !hasStoredInputs(doc.inputs)) {
    const e = new Error("Input not stored");
    e.status = 404;
    e.userFacing = true;
    throw e;
  }
  const version = Number(doc.version) || 1;
  const cached = await loadCached(doc.ideaId, version, kind);
  if (cached) {
    await auditDownload(doc.ideaId, user.email, kind, version);
    return { ...cached, type: "application/pdf", version };
  }
  const built = await buildSkillDownload(downloadKind(kind), [
    {
      ...doc,
      ideaId: doc.ideaId,
      version,
      filterScores: ["f1", "f2", "f3", "f4", "f5"].map((k) => Number(doc.scores?.[k]?.score ?? 0)),
    },
  ]);
  const filename = fileNameFor(doc, kind);
  await saveCached(doc.ideaId, version, kind, filename, built.body);
  await auditDownload(doc.ideaId, user.email, kind, version);
  return { filename, body: built.body, type: "application/pdf", version };
}

/**
 * GET /files/idea/:id/:kind?t=TOKEN
 * Auth is the signed token only (no session cookie required).
 */
export async function handleIdeaFileRequest(req, res, { sendJson }) {
  try {
    const u = new URL(req.url, "http://x");
    const m = u.pathname.match(/^\/files\/idea\/([^/]+)\/(input|output)\/?$/);
    if (!m) return false;
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed." });
      return true;
    }
    const ideaId = decodeURIComponent(m[1]);
    const kind = m[2];
    const tok = verifyIdeaFileToken(u.searchParams.get("t"));
    if (!tok || tok.ideaId !== ideaId || tok.kind !== kind) {
      sendJson(res, 403, { error: "Forbidden." });
      return true;
    }
    // Reconstruct a minimal user for visibility checks from the token viewer key.
    const user = { id: tok.viewer, email: tok.viewer, name: "", role: "BM", team: "" };
    // Prefer looking up a real account if the key is an email.
    try {
      const { query: q } = await import("./db.js");
      const rows = await q(`SELECT id, email, name, role, team FROM users WHERE lower(email) = lower($1) OR id = $1 LIMIT 1`, [
        tok.viewer,
      ]);
      if (rows[0]) {
        user.id = rows[0].id;
        user.email = rows[0].email;
        user.name = rows[0].name || "";
        user.role = rows[0].role || "BM";
        user.team = rows[0].team || "";
      }
    } catch {
      /* use token key as email */
    }
    const file = await getOrBuildIdeaPdf(user, ideaId, kind);
    res.statusCode = 200;
    res.setHeader("Content-Type", file.type);
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.setHeader("Content-Length", String(file.body.length));
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method === "HEAD") res.end();
    else res.end(file.body);
    return true;
  } catch (e) {
    const status = e.status || (e.forbidden ? 403 : e.userFacing ? 404 : 500);
    sendJson(res, status === 500 ? 403 : status, { error: status === 500 ? "Forbidden." : e.message || "Forbidden." });
    return true;
  }
}

export { hasStoredInputs, TTL_SEC as IDEA_FILE_TTL_SEC, BULK_MAX_IDEAS };

export function signBulkFileToken({ viewer, kind, ideaIds, includeInput, exp }) {
  const ids = [...new Set((ideaIds || []).map((x) => String(x || "").trim()).filter(Boolean))].slice(0, BULK_MAX_IDEAS);
  const payload = {
    u: viewerKey(viewer),
    k: kind === "xlsx" ? "xlsx" : "pdf",
    ids,
    inp: includeInput ? 1 : 0,
    e: Number(exp) || Math.floor(Date.now() / 1000) + TTL_SEC,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${hmac(body)}`;
}

export function verifyBulkFileToken(token) {
  if (!token) return null;
  const [body, sig] = String(token).split(".");
  if (!body || !sig || !sigOk(sig, hmac(body))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString());
    if (!p || typeof p !== "object") return null;
    if (!p.u || !BULK_KINDS.has(p.k) || !Array.isArray(p.ids) || !p.ids.length) return null;
    if (p.ids.length > BULK_MAX_IDEAS) return null;
    if (!Number.isFinite(Number(p.e)) || Number(p.e) < Math.floor(Date.now() / 1000)) return null;
    return {
      viewer: String(p.u),
      kind: p.k,
      ideaIds: p.ids.map(String),
      includeInput: Boolean(p.inp),
      exp: Number(p.e),
    };
  } catch {
    return null;
  }
}

export function mintBulkFileLink(viewer, { ideaIds, format, includeInput, origin } = {}) {
  const base = (origin || publicOrigin()).replace(/\/$/, "");
  const kind = format === "xlsx" ? "xlsx" : "pdf";
  const ids = [...new Set((ideaIds || []).map((x) => String(x || "").trim()).filter(Boolean))].slice(0, BULK_MAX_IDEAS);
  if (!ids.length) {
    const e = new Error("Choose at least one idea.");
    e.status = 400;
    e.userFacing = true;
    throw e;
  }
  const exp = Math.floor(Date.now() / 1000) + TTL_SEC;
  const tok = signBulkFileToken({ viewer, kind, ideaIds: ids, includeInput: Boolean(includeInput), exp });
  const day = fileDate(new Date().toISOString());
  const filename =
    kind === "xlsx" ? `6F_Bulk_Report_${day}.xlsx` : `6F_Bulk_Report_${day}_${ids.length}-ideas.pdf`;
  return {
    url: `${base}/files/bulk/${kind}?t=${encodeURIComponent(tok)}`,
    filename,
    format: kind,
    count: ids.length,
    includeInput: Boolean(includeInput) && kind === "pdf",
    expiresInSec: TTL_SEC,
  };
}

async function resolveUserFromViewerKey(viewerKeyVal) {
  const user = { id: viewerKeyVal, email: viewerKeyVal, name: "", role: "BM", team: "" };
  try {
    const rows = await query(`SELECT id, email, name, role, team FROM users WHERE lower(email) = lower($1) OR id = $1 LIMIT 1`, [
      viewerKeyVal,
    ]);
    if (rows[0]) {
      user.id = rows[0].id;
      user.email = rows[0].email;
      user.name = rows[0].name || "";
      user.role = rows[0].role || "BM";
      user.team = rows[0].team || "";
    }
  } catch {
    /* token key as email */
  }
  return user;
}

/** Load visible ideas for bulk export; inaccessible ids are skipped (or all-forbidden → 403). */
export async function loadBulkIdeaDocs(user, ideaIds) {
  const ids = [...new Set((ideaIds || []).map((x) => String(x || "").trim()).filter(Boolean))];
  if (!ids.length) {
    const e = new Error("Choose at least one idea.");
    e.status = 400;
    e.userFacing = true;
    throw e;
  }
  if (ids.length > BULK_MAX_IDEAS) {
    const e = new Error(`At most ${BULK_MAX_IDEAS} ideas per download.`);
    e.status = 400;
    e.userFacing = true;
    throw e;
  }
  const docs = [];
  const skipped = [];
  for (const id of ids) {
    try {
      const doc = await getSkillIdeaForWeb(user, id);
      docs.push({
        ...doc,
        ideaId: doc.ideaId || id,
        version: Number(doc.version) || 1,
        filterScores: ["f1", "f2", "f3", "f4", "f5"].map((k) => Number(doc.scores?.[k]?.score ?? 0)),
        inputs: doc.inputs || {},
      });
    } catch {
      skipped.push(id);
    }
  }
  if (!docs.length) {
    const e = new Error("Forbidden.");
    e.status = 403;
    throw e;
  }
  return { docs, skipped };
}

/** Ideas the caller saved in the last 2 hours with skillVersion v8-fast-1-bulk. */
export async function loadLastBulkBatchIds(user) {
  await ensureSkillSchema();
  const email = String(user?.email || "").trim().toLowerCase();
  if (!email) return [];
  const rows = await query(
    `SELECT i.id
     FROM sf_idea i
     JOIN sf_idea_version v ON v.idea_id = i.id AND v.version = i.current_version
     WHERE i.deleted_at IS NULL
       AND lower(i.owner_email) = $1
       AND v.skill_version = $2
       AND i.created_at >= NOW() - ($3 * INTERVAL '1 hour')
     ORDER BY i.created_at DESC
     LIMIT $4`,
    [email, BULK_SKILL_VERSION, BULK_LAST_BATCH_HOURS, BULK_MAX_IDEAS]
  );
  return rows.map((r) => r.id);
}

export async function getOrBuildBulkFile(user, { ideaIds, kind, includeInput }) {
  const { docs, skipped } = await loadBulkIdeaDocs(user, ideaIds);
  // Same pdfkit bodies as single-idea Output/Input (buildSkillDownload → outputBody/inputsBody); no rescoring.
  const built =
    kind === "xlsx"
      ? buildBulkReportXlsx(docs)
      : await buildBulkReportPdf(docs, { includeInput: Boolean(includeInput) });
  await query(`INSERT INTO sf_idea_audit (idea_id, action, by_email, detail_json) VALUES ($1,$2,$3,$4)`, [
    docs[0].ideaId,
    "file_download",
    user.email || "",
    JSON.stringify({
      kind: kind === "xlsx" ? "bulk_xlsx" : "bulk_pdf",
      count: docs.length,
      includeInput: Boolean(includeInput),
      skipped,
      ids: docs.map((d) => d.ideaId),
    }),
  ]);
  return { ...built, skipped, count: docs.length };
}

/**
 * GET /files/bulk/:kind?t=TOKEN  kind = pdf | xlsx
 */
export async function handleBulkFileRequest(req, res, { sendJson }) {
  try {
    const u = new URL(req.url, "http://x");
    const m = u.pathname.match(/^\/files\/bulk\/(pdf|xlsx)\/?$/);
    if (!m) return false;
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed." });
      return true;
    }
    const kind = m[1];
    const tok = verifyBulkFileToken(u.searchParams.get("t"));
    if (!tok || tok.kind !== kind) {
      sendJson(res, 403, { error: "Forbidden." });
      return true;
    }
    const user = await resolveUserFromViewerKey(tok.viewer);
    const file = await getOrBuildBulkFile(user, {
      ideaIds: tok.ideaIds,
      kind,
      includeInput: tok.includeInput,
    });
    res.statusCode = 200;
    res.setHeader("Content-Type", file.type);
    res.setHeader("Content-Disposition", `attachment; filename="${file.name || file.filename}"`);
    res.setHeader("Content-Length", String(file.body.length));
    res.setHeader("Cache-Control", "private, no-store");
    if (req.method === "HEAD") res.end();
    else res.end(file.body);
    return true;
  } catch (e) {
    const status = e.status || (e.forbidden ? 403 : e.userFacing ? 400 : 500);
    sendJson(res, status === 500 ? 403 : status, { error: status === 500 ? "Forbidden." : e.message || "Forbidden." });
    return true;
  }
}
