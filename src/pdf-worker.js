import { loadPart, notLoaded } from "./epub/load.js";
import { editPdf, inspectPdf, inspectTiff, mergePdfs, splitPdf, imagesToPdf } from "./pdf-engine.js";

// The Office engine is large, so it loads with the first Office document.
const officeEngine = () => loadPart(import("./office/engine.js"));

const textEngine = () => loadPart(import("./ocr/engine.js"));

// A long book takes a while to lay out. It gets a worker of its own, because only ending a worker
// stops such work at once. The operations here still run one after another.
const books = new Map();
const stoppedBooks = new Set();
const bookStopped = () => new Error("Dönüştürme durduruldu.");

function endBook(job, error) {
  const book = books.get(job);
  books.delete(job);
  book?.worker.terminate();
  book?.reject?.(error);
  return {};
}

// Browsers whose workers cannot start a worker make the book right here. Stopping then takes
// effect after the running step.
const nestedWorkers = typeof Worker === "function";
const bookEngine = () => loadPart(import("./epub/engine.js"));

async function epub(step, job, data) {
  if (step === "cancel") {
    // The stop can overtake the first step while something else is running.
    stoppedBooks.add(job);
    return nestedWorkers ? endBook(job, bookStopped()) : (await bookEngine()).epubStep("cancel");
  }
  if (stoppedBooks.has(job)) throw bookStopped();
  if (!nestedWorkers) return (await bookEngine()).epubStep(step, data);
  if (step === "start") books.set(job, { worker: new Worker(new URL("./epub/engine.js", import.meta.url), { type: "module" }) });
  const book = books.get(job);
  try {
    return await new Promise((resolve, reject) => {
      book.reject = reject;
      book.worker.onmessage = ({ data: { result, error } }) => error ? reject(new Error(error)) : resolve(result);
      // An error without a message means that the file of the worker did not load.
      book.worker.onerror = ({ message }) => reject(new Error(message || notLoaded));
      book.worker.postMessage({ step, data });
    });
  } finally {
    if (step === "finish") endBook(job);
  }
}

const operations = {
  prepareTextLayer: async () => (await textEngine()).prepareTextLayer(),
  addTextLayer: async (...args) => (await textEngine()).addTextLayer(...args),
  epub, editPdf, inspectPdf, inspectTiff, mergePdfs, splitPdf, imagesToPdf,
  ...Object.fromEntries(["inspectWord", "wordToPdf", "inspectExcel", "excelToPdf", "inspectPowerPoint", "powerPointToPdf", "officeToMarkdown"]
    .map(name => [name, async (...args) => (await officeEngine())[name](...args)])),
};
let queue = Promise.resolve();

async function run({ id, operation, args }) {
  try {
    const result = await operations[operation](...args);
    const transfer = result.bytes ? [result.bytes.buffer] : [];
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: error?.message || "PDF işlemi tamamlanamadı." });
  }
}

self.addEventListener("message", ({ data }) => {
  // Stopping a book has to reach the work that the queue is waiting for.
  if (data.operation === "epub" && data.args[0] === "cancel") void run(data);
  else queue = queue.then(() => run(data));
});
