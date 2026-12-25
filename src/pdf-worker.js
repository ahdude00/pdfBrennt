import { editPdf, inspectPdf, inspectTiff, mergePdfs, splitPdf, imagesToPdf } from "./pdf-engine.js";

// The Office engine is large, so it loads with the first Office document.
const officeEngine = () => import("./office/engine.js");
const operations = {
  prepareTextLayer: async () => (await import("./ocr/engine.js")).prepareTextLayer(),
  addTextLayer: async (...args) => (await import("./ocr/engine.js")).addTextLayer(...args),
  editPdf, inspectPdf, inspectTiff, mergePdfs, splitPdf, imagesToPdf,
  ...Object.fromEntries(["inspectWord", "wordToPdf", "inspectExcel", "excelToPdf", "inspectPowerPoint", "powerPointToPdf"]
    .map(name => [name, async (...args) => (await officeEngine())[name](...args)])),
};
let queue = Promise.resolve();

self.addEventListener("message", ({ data: { id, operation, args } }) => {
  queue = queue.then(async () => {
    try {
      const result = await operations[operation](...args);
      const transfer = result.bytes ? [result.bytes.buffer] : [];
      self.postMessage({ id, result }, transfer);
    } catch (error) {
      self.postMessage({ id, error: error?.message || "PDF işlemi tamamlanamadı." });
    }
  });
});
