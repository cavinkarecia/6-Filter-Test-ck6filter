/**
 * Public bulk Excel template download — no login.
 * Served at /templates/6-filter-test-bulk-template.xlsx before any auth.
 *
 * Serves the on-disk v4 workbook (sheets: How to use, Ideas, Example;
 * four free-text question columns; no Filter 5 column). The older
 * buildImportTemplateBuffer() multi-column Ideas|Guide file is kept in
 * ideaImport for platform spreadsheet import, not this public skill URL.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BULK_TEMPLATE_FILENAME = "6-filter-test-bulk-template.xlsx";
export const BULK_TEMPLATE_PATH = `/templates/${BULK_TEMPLATE_FILENAME}`;
export const BULK_TEMPLATE_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const FILE = path.join(__dirname, "..", "templates", BULK_TEMPLATE_FILENAME);

/** In-memory copy of the on-disk template (one read per process). */
let cachedBuffer = null;

async function templateBody() {
  if (cachedBuffer) return cachedBuffer;
  cachedBuffer = await readFile(FILE);
  return cachedBuffer;
}

/** @returns {Promise<boolean>} true when this request was handled */
export async function serveBulkTemplate(req, res) {
  const pathname = decodeURIComponent((req.url || "/").split("?")[0]);
  if (!pathname.startsWith("/templates/")) return false;
  if (pathname !== BULK_TEMPLATE_PATH) {
    res.statusCode = 404;
    res.end("Not found");
    return true;
  }
  if (req.method && req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET, HEAD, OPTIONS");
    res.end("GET only");
    return true;
  }
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return true;
  }
  try {
    const body = await templateBody();
    res.statusCode = 200;
    res.setHeader("Content-Type", BULK_TEMPLATE_MIME);
    res.setHeader("Content-Disposition", `attachment; filename="${BULK_TEMPLATE_FILENAME}"`);
    // Short cache: template shape can change with a deploy; avoid sticky broken copies.
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("Content-Length", String(body.length));
    if (req.method === "HEAD") {
      res.end();
    } else {
      res.end(body);
    }
  } catch {
    res.statusCode = 404;
    res.end("Not found");
  }
  return true;
}
