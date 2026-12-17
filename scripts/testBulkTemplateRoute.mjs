/**
 * Public /templates/6-filter-test-bulk-template.xlsx — 200, xlsx type, attachment, no auth.
 * v4 skill template: sheets How to use / Ideas / Example; four Q answer columns; no Filter 5.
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

assert.equal(INPUT_FORM_URI, "ui://six-filter-test/input-form-v31.html");
assert.equal(LOGS_URI, "ui://six-filter-test/logs-v31.html");
assert.match(LOGS_HTML, /Download bulk template/);
assert.match(LOGS_HTML, /ui\/open-link/);
assert.match(LOGS_HTML, /\/templates\/6-filter-test-bulk-template\.xlsx/);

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

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const names = wb.worksheets.map((ws) => ws.name);
  assert.deepEqual(names, ["How to use", "Ideas", "Example"], `sheets: ${names.join(", ")}`);

  const ideas = wb.getWorksheet("Ideas");
  assert.ok(ideas, "Ideas sheet present");
  const headers = [];
  ideas.getRow(1).eachCell({ includeEmpty: false }, (cell) => {
    headers.push(String(cell.value ?? ""));
  });
  // Idea # plus four question columns (Q1–Q4); no Filter 5 / Q5 column.
  assert.equal(headers.length, 5, `expected Idea # + 4 Q columns, got ${headers.length}: ${headers.join(" | ")}`);
  assert.match(headers[1], /Q1/i);
  assert.match(headers[1], /division/i);
  assert.match(headers[1], /channel/i);
  assert.match(headers[2], /Q2/i);
  assert.match(headers[3], /Q3/i);
  assert.match(headers[4], /Q4/i);
  assert.equal(
    headers.filter((h) => /Q5|Filter\s*5/i.test(h)).length,
    0,
    "no Filter 5 / Q5 column"
  );
  const answerCols = headers.slice(1);
  assert.equal(answerCols.length, 4, "exactly four answer columns");

  const example = wb.getWorksheet("Example");
  assert.ok(example, "Example sheet present");
  assert.ok(wb.getWorksheet("How to use"), "How to use sheet present");

  const miss = await fetch(`${base}/templates/nope.xlsx`);
  assert.equal(miss.status, 404);

  const anon = await fetch(`${base}${BULK_TEMPLATE_PATH}`, { headers: {} });
  assert.equal(anon.status, 200);
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log("bulk template route ok");
