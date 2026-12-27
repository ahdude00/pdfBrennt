// The page's side of a book that is made in the worker: sends it in portions, waits, and tells the
// worker when the visitor stops.
import { notLoaded } from "./load.js";

// What goes to the worker at once, so that copying it does not hold up the page.
const pagesPerStep = 8;
const bytesPerStep = 8 * 1024 * 1024;

export const stopped = () => new Error("Dönüştürme durduruldu.");
const tooLarge = "Bu PDF, cihazın belleği için çok büyük. “PDF Ayır” ile bölüp parçaları ayrı ayrı dönüştürebilirsiniz.";
const failed = "Bu PDF e-kitaba çevrilemedi. Diğer okuma seçeneğini deneyin. Yine olmazsa PDF’yi oluşturan programda yeniden kaydedin.";

// What went wrong inside is no message for the visitor. Only these two already say what helps.
export function conversionError(cause) {
  const message = String(cause?.message);
  if (message === notLoaded || message.startsWith("İşlem başlatılamadı.")) return cause;
  const memory = /out of memory|allocation|invalid (typed )?(array|string) (buffer )?length|DataCloneError/i.test(`${cause?.name} ${message}`);
  return new Error(memory ? tooLarge : failed, { cause });
}

// Ends the wait when the visitor stops. The work itself ends in the `finally` blocks.
export function untilAborted(signal) {
  let onAbort;
  const aborted = new Promise((resolve, reject) => {
    onAbort = () => reject(stopped());
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  return {
    race: promise => {
      promise.catch(() => {});
      return Promise.race([promise, aborted]);
    },
    end: () => signal?.removeEventListener("abort", onAbort),
  };
}

// Sends the pages and pictures in portions and frees each portion on the page.
async function sendModel(step, model) {
  const { pages, images, ...rest } = model;
  await step("start", rest);
  while (pages.length) await step("add", { pages: pages.splice(0, pagesPerStep) });
  let portion = new Map();
  let size = 0;
  for (const [name, image] of images) {
    portion.set(name, image);
    images.delete(name);
    size += image.bytes.length;
    if (size < bytesPerStep) continue;
    await step("add", { images: portion });
    portion = new Map();
    size = 0;
  }
  if (portion.size) await step("add", { images: portion });
}

// Kindle takes drawings as pictures only. The worker cannot paint them, so they come to the page
// one by one and go back as pictures.
async function paintDrawings(step, wait, { createPainter, painting }) {
  const { drawings } = await step("layout");
  if (!drawings.length) return;
  const painter = createPainter(drawings);
  try {
    for (let index = 0; index < drawings.length; index += 1) {
      painting(index + 1, drawings.length);
      const picture = await wait.race(painter.paint(await step("drawing", index), index));
      await step("painted", { index, picture });
    }
  } finally {
    painter.close();
  }
}

let nextJob = 0;

// `run(step, job, data)` hands one step to the worker. Uses up the pages and pictures of `model`.
// `createPainter` (see raster.js) is needed for options.kindle.
export async function makeBook(model, options, { run, signal, sent = () => {}, painting = () => {}, createPainter }) {
  const wait = untilAborted(signal);
  const job = ++nextJob;
  let finished = false;
  const step = (name, data) => {
    if (signal?.aborted) return Promise.reject(stopped());
    return wait.race(run(name, job, data));
  };
  try {
    await sendModel(step, model);
    sent();
    if (options.kindle) await paintDrawings(step, wait, { createPainter, painting });
    const result = await step("finish", options);
    finished = true;
    return result;
  } catch (error) {
    throw signal?.aborted ? stopped() : conversionError(error);
  } finally {
    wait.end();
    if (!finished) void run("cancel", job).catch(() => {});
  }
}
