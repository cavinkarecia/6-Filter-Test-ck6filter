/**
 * Bulk report download: PDF/XLSX builders, signed /files/bulk tokens, visibility.
 * No Postgres required for builder + token tests.
 */
import assert from "node:assert/strict";
import {
  buildBulkReportPdf,
  buildBulkReportXlsx,
  rankIdeasForBulk,
  bulkSheetName,
  BULK_MAX_IDEAS,
} from "../lib/skillIdeaDownloads.js";
import {
  signBulkFileToken,
  verifyBulkFileToken,
  mintBulkFileLink,
  handleBulkFileRequest,
  viewerKey,
} from "../lib/ideaFileAccess.js";
import { LOGS_URI, LOGS_HTML } from "../lib/skillLogsView.js";
import { INPUT_FORM_URI } from "../lib/skillInputForm.js";
import { SKILL_TOOLS } from "../lib/skillScreenings.js";
import * as XLSX from "xlsx";

process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-for-bulk-files-xxxxxx";

assert.equal(LOGS_URI, "ui://six-filter-test/logs-v32.html");
assert.equal(INPUT_FORM_URI, "ui://six-filter-test/input-form-v32.html");
assert.match(LOGS_HTML, /Download selected/);
assert.match(LOGS_HTML, /Select all shown/);
assert.ok(SKILL_TOOLS.some((t) => t.name === "get_bulk_files"));
assert.equal(BULK_MAX_IDEAS, 25);

const mk = (i, total = 40 + i) => ({
  ideaId: "sf_" + i,
  proposition: i === 1 ? "Alpha cooling oil" : i === 2 ? "Alpha cooling oil" : "Idea " + i + " long name for sheet trim test",
  division: "Personal Care",
  verdict: total >= 60 ? "GO" : total >= 40 ? "WATCH" : "NO-GO",
  total,
  totalMax: 100,
  biggestGap: "F2 margin short",
  filterScores: [10, 11, 12, 9, 8],
  scores: {
    f1: { score: 10, reason: "ok growth", parameters: { growth: 2 } },
    f2: { score: 11, reason: "margin tight", parameters: { margin: 18 } },
    f3: { score: 12 },
    f4: { score: 9 },
    f5: { score: 8 },
  },
  inputs: { "Proposition name": "Idea " + i, "Net margin %": "18" },
  reportMarkdown: "# Why\nStored report " + i + "\n# Improve\nRaise F2.",
  recordedAt: "2026-12-16T10:00:00Z",
  version: 1,
});

const one = [mk(1, 62)];
const five = [1, 2, 3, 4, 5].map((i) => mk(i, 30 + i * 5));
const twentyFive = Array.from({ length: 25 }, (_, i) => mk(i + 1, 20 + i));

const ranked = rankIdeasForBulk(five);
assert.ok(ranked[0].total >= ranked[ranked.length - 1].total);

const pdf1 = await buildBulkReportPdf(one);
assert.equal(pdf1.body.subarray(0, 4).toString(), "%PDF");
assert.match(pdf1.name, /^6F_Bulk_Report_\d{4}-\d{2}-\d{2}_1-ideas\.pdf$/);

const pdf5 = await buildBulkReportPdf(five, { includeInput: true });
assert.equal(pdf5.body.subarray(0, 4).toString(), "%PDF");
assert.match(pdf5.name, /_5-ideas\.pdf$/);

const pdf25 = await buildBulkReportPdf(twentyFive);
assert.equal(pdf25.body.subarray(0, 4).toString(), "%PDF");
assert.match(pdf25.name, /_25-ideas\.pdf$/);

await assert.rejects(() => buildBulkReportPdf(Array.from({ length: 26 }, (_, i) => mk(i + 1))), /At most 25/);

const x1 = buildBulkReportXlsx(one);
assert.match(x1.name, /^6F_Bulk_Report_\d{4}-\d{2}-\d{2}\.xlsx$/);
const wb1 = XLSX.read(x1.body, { type: "buffer" });
assert.ok(wb1.SheetNames.includes("Summary"));
assert.equal(wb1.SheetNames.length, 2);

const x5 = buildBulkReportXlsx(five);
const wb5 = XLSX.read(x5.body, { type: "buffer" });
assert.equal(wb5.SheetNames[0], "Summary");
assert.equal(wb5.SheetNames.length, 6); // Summary + 5 ideas
const used = new Set();
assert.equal(bulkSheetName("Alpha cooling oil", used), "Alpha cooling oil");
assert.match(bulkSheetName("Alpha cooling oil", used), /_2$/);

const x25 = buildBulkReportXlsx(twentyFive);
const wb25 = XLSX.read(x25.body, { type: "buffer" });
assert.equal(wb25.SheetNames.length, 26);

const viewer = { id: "u1", email: "asha@x.com" };
const tok = signBulkFileToken({ viewer, kind: "pdf", ideaIds: ["sf_1", "sf_2"], includeInput: true });
assert.ok(!tok.includes("@") && !tok.toLowerCase().includes("asha"));
const ok = verifyBulkFileToken(tok);
assert.equal(ok.kind, "pdf");
assert.deepEqual(ok.ideaIds, ["sf_1", "sf_2"]);
assert.equal(ok.includeInput, true);
assert.equal(ok.viewer, viewerKey(viewer));

const expired = signBulkFileToken({
  viewer,
  kind: "xlsx",
  ideaIds: ["sf_1"],
  exp: Math.floor(Date.now() / 1000) - 5,
});
assert.equal(verifyBulkFileToken(expired), null);

const link = mintBulkFileLink(viewer, { ideaIds: ["a", "b"], format: "pdf", includeInput: true, origin: "https://example.test" });
assert.match(link.url, /^https:\/\/example\.test\/files\/bulk\/pdf\?t=/);
assert.equal(link.count, 2);

function mockRes() {
  const out = { statusCode: 0, headers: {}, body: null, json: null };
  return {
    out,
    setHeader(k, v) {
      out.headers[k] = v;
    },
    end(b) {
      out.body = b;
    },
  };
}
async function hit(url) {
  const res = mockRes();
  const sendJson = (r, status, obj) => {
    r.statusCode = status;
    r.out.json = obj;
    r.end(JSON.stringify(obj));
  };
  const handled = await handleBulkFileRequest({ method: "GET", url }, res, { sendJson });
  return { handled, status: res.statusCode, out: res.out };
}

const badExp = await hit(`/files/bulk/pdf?t=${encodeURIComponent(expired)}`);
assert.equal(badExp.handled, true);
assert.equal(badExp.out.json?.error, "Forbidden.");

const mismatch = signBulkFileToken({ viewer, kind: "pdf", ideaIds: ["sf_1"] });
const badKind = await hit(`/files/bulk/xlsx?t=${encodeURIComponent(mismatch)}`);
assert.equal(badKind.out.json?.error, "Forbidden.");

assert.equal(await handleBulkFileRequest({ method: "GET", url: "/files/idea/x/output" }, mockRes(), { sendJson: () => {} }), false);

console.log("testBulkReport ok", {
  pdfSizes: [pdf1.body.length, pdf5.body.length, pdf25.body.length],
  xlsxSheets: [wb1.SheetNames.length, wb5.SheetNames.length, wb25.SheetNames.length],
});
