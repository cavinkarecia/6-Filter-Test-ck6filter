/**
 * Public /templates/6-filter-test-bulk-template.xlsx — 200, xlsx type, attachment, no auth.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  BULK_TEMPLATE_FILENAME,
  BULK_TEMPLATE_MIME,
  BULK_TEMPLATE_PATH,
  serveBulkTemplate,
} from "../lib/serveBulkTemplate.js";
import { LOGS_HTML, LOGS_URI } from "../lib/skillLogsView.js";
import { INPUT_FORM_URI } from "../lib/skillInputForm.js";

assert.equal(INPUT_FORM_URI, "ui://six-filter-test/input-form-v22.html");
assert.equal(LOGS_URI, "ui://six-filter-test/logs-v22.html");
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

  const miss = await fetch(`${base}/templates/nope.xlsx`);
  assert.equal(miss.status, 404);

  // No cookie / auth headers — still 200
  const anon = await fetch(`${base}${BULK_TEMPLATE_PATH}`, { headers: {} });
  assert.equal(anon.status, 200);
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log("bulk template route ok");
