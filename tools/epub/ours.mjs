// Our side of the comparison: the same modules the site uses, run in Node on one PDF.
//   node tools/epub/ours.mjs IN.pdf OUT.epub [flow|fixed]
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractOptions, extractPdf } from "../../src/epub/extract.js";
import { writeFixedEpub } from "../../src/epub/fixed.js";
import { writeFlowEpub } from "../../src/epub/flow.js";
import { buildBook } from "../../src/epub/layout/index.js";

const [source, target, mode = "flow"] = process.argv.slice(2);
const parts = join(dirname(fileURLToPath(import.meta.url)), "../../node_modules/pdfjs-dist");
const pdf = await getDocument({
  data: new Uint8Array(await readFile(source)),
  cMapUrl: `${parts}/cmaps/`,
  iccUrl: `${parts}/iccs/`,
  standardFontDataUrl: `${parts}/standard_fonts/`,
  wasmUrl: `${parts}/wasm/`,
  verbosity: 0,
  ...extractOptions,
}).promise;
const seconds = { start: performance.now() };
const model = await extractPdf(pdf, { OPS });
model.title ||= basename(source, ".pdf");
seconds.read = performance.now();
let report = model.warnings;
if (mode === "fixed") {
  await writeFile(target, writeFixedEpub(model).bytes);
} else {
  const book = buildBook(model);
  report = book.report;
  await writeFile(target, writeFlowEpub(model, book));
}
seconds.end = performance.now();
await writeFile(target.replace(/\.epub$/, ".report.json"), JSON.stringify({
  read: Math.round(seconds.read - seconds.start), write: Math.round(seconds.end - seconds.read), report, warnings: model.warnings,
}, null, 1));
process.exit(0);
