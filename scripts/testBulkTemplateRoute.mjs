/**
 * Public /templates/6-filter-test-bulk-template.xlsx — 200, xlsx type, attachment, no auth.
 * Also: range data-validations (not per-cell), and a multi-row fill keeps Benchmark / Declared gap.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import ExcelJS from "exceljs";
import {
  BULK_TEMPLATE_FILENAME,
  BULK_TEMPLATE_MIME,
  BULK_TEMPLATE_PATH,
  serveBulkTemplate,
} from "../lib/serveBulkTemplate.js";
import { LOGS_HTML, LOGS_URI } from "../lib/skillLogsView.js";
import { INPUT_FORM_URI } from "../lib/skillInputForm.js";
import { parseSpreadsheetImport, pathForHeader } from "../lib/ideaImport.js";

assert.equal(INPUT_FORM_URI, "ui://six-filter-test/input-form-v33.html");
assert.equal(LOGS_URI, "ui://six-filter-test/logs-v33.html");
assert.match(LOGS_HTML, /Download bulk template/);
assert.match(LOGS_HTML, /ui\/open-link/);
assert.match(LOGS_HTML, /\/templates\/6-filter-test-bulk-template\.xlsx/);
assert.equal(pathForHeader("declared points"), "f1.declaredGap");

const server = createServer(async (req, res) => {
  if (await serveBulkTemplate(req, res)) return;
  res.statusCode = 404;
  res.end("miss");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

try {
  const res = await fetch(`${base}${BULK_TEMPLATE_PATH}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /spreadsheetml\.sheet/);
  assert.equal(res.headers.get("content-type"), BULK_TEMPLATE_MIME);
  assert.match(
    res.headers.get("content-disposition") || "",
    new RegExp(`attachment; filename="${BULK_TEMPLATE_FILENAME.replace(/\./g, "\\.")}"`)
  );
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 100);
  assert.equal(buf[0], 0x50, "xlsx is a zip (PK)");
  assert.equal(buf[1], 0x4b);

  // Range validations in the raw xlsx — per-cell rules made Excel drop rows after the first two.
  // (ExcelJS's in-memory model expands ranges; inspect the sheet XML instead.)
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buf);
  const sheetXml = await zip.file("xl/worksheets/sheet1.xml").async("string");
  const block = sheetXml.match(/<dataValidations[\s\S]*?<\/dataValidations>/)?.[0] || "";
  const sqrefs = [...block.matchAll(/sqref="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(sqrefs.length > 0 && sqrefs.length < 100, `expected a handful of validations, got ${sqrefs.length}`);
  assert.equal(
    sqrefs.filter((s) => !s.includes(":")).length,
    0,
    "no per-cell data validations in the xlsx"
  );
  assert.ok(sqrefs.every((s) => /:\w+\d+$/.test(s) || s.includes(":")), "every sqref is a range");

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ideas = wb.getWorksheet("Ideas");
  assert.ok(ideas, "Ideas sheet present");

  // Fill five idea rows (row 3+) and prove Benchmark / Declared gap / attributes survive parse.
  const headers = [];
  ideas.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    headers.push({ col, text: String(cell.value ?? "") });
  });
  const samples = [
    { name: "Bulk A", category: "Milkshakes", ideaDescription: "RTD chocolate A", "f1.declaredAttribute": "Thick mouthfeel", "f1.benchmark": "Amul Kool Cafe", "f1.declaredGap": 2, "f1.growthRoute": "Penetration", "f2.cogsAtScale": 28, "f2.netMarginAtScale": 22, "f2.gstRatePct": 12, "f2.grammage": "200 ml" },
    { name: "Bulk B", category: "Hair oils", ideaDescription: "Cooling oil B", "f1.declaredAttribute": "Cools the scalp", "f1.benchmark": "Parachute Cooling", "f1.declaredGap": 3, "f1.growthRoute": "Frequency", "f2.cogsAtScale": 40, "f2.netMarginAtScale": 24, "f2.gstRatePct": 18, "f2.grammage": "100 ml" },
    { name: "Bulk C", category: "Body lotion", ideaDescription: "Light lotion C", "f1.declaredAttribute": "Non-greasy feel", "f1.benchmark": "Nivea Soft", "f1.declaredGap": 2, "f1.growthRoute": "Penetration", "f2.cogsAtScale": 35, "f2.netMarginAtScale": 20, "f2.gstRatePct": 18, "f2.grammage": "200 ml" },
    { name: "Bulk D", category: "Shampoo", ideaDescription: "Anti-dandruff D", "f1.declaredAttribute": "Flake-free scalp", "f1.benchmark": "Head & Shoulders", "f1.declaredGap": 2, "f1.growthRoute": "New market", "f2.cogsAtScale": 45, "f2.netMarginAtScale": 25, "f2.gstRatePct": 18, "f2.grammage": "180 ml" },
    { name: "Bulk E", category: "Soap", ideaDescription: "Glycerine soap E", "f1.declaredAttribute": "Moisturising lather", "f1.benchmark": "Dove Beauty Bar", "f1.declaredGap": 2, "f1.growthRoute": "Penetration", "f2.cogsAtScale": 12, "f2.netMarginAtScale": 30, "f2.gstRatePct": 18, "f2.grammage": "75 g" },
  ];
  samples.forEach((sample, i) => {
    const row = 3 + i;
    for (const h of headers) {
      const path = pathForHeader(h.text);
      if (path && path !== "_ignore" && sample[path] != null) {
        ideas.getCell(row, h.col).value = sample[path];
      }
    }
  });
  const filled = Buffer.from(await wb.xlsx.writeBuffer());
  const parsed = await parseSpreadsheetImport(filled, "bulk-five.xlsx");
  assert.equal(parsed.ideas.length, 5, "all five idea rows must be read");
  for (let i = 0; i < 5; i += 1) {
    const f = parsed.ideas[i].fields;
    assert.equal(f.name, samples[i].name);
    assert.equal(f["f1.benchmark"], samples[i]["f1.benchmark"], `row ${i + 1} benchmark`);
    assert.equal(f["f1.declaredGap"], samples[i]["f1.declaredGap"], `row ${i + 1} declared gap`);
    assert.equal(f["f1.declaredAttribute"], samples[i]["f1.declaredAttribute"], `row ${i + 1} attribute`);
  }

  const miss = await fetch(`${base}/templates/nope.xlsx`);
  assert.equal(miss.status, 404);

  // No cookie / auth headers — still 200
  const anon = await fetch(`${base}${BULK_TEMPLATE_PATH}`, { headers: {} });
  assert.equal(anon.status, 200);
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log("bulk template route ok");
