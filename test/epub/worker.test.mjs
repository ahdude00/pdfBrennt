// The way of a book from the page (src/epub/job.js) through src/pdf-worker.js to its own worker,
// with a small stand-in for the browser's Worker.
import assert from "node:assert/strict";
import test from "node:test";
import { makeBook } from "../../src/epub/job.js";
import { notLoaded } from "../../src/epub/load.js";

const tick = () => new Promise(resolve => { setTimeout(resolve, 5); });

// Workers of books. `answer` decides what a step gives; without it the worker stays busy.
class BookWorker {
  static all = [];
  static answer = () => ({ result: {} });
  steps = [];
  ended = false;

  constructor(url) {
    assert.match(String(url), /\/epub\/engine\.js$/);
    BookWorker.all.push(this);
  }

  postMessage(message) {
    this.steps.push(message.step);
    const reply = BookWorker.answer(message, this);
    if (reply) setTimeout(() => { if (!this.ended) reply.failed ? this.onerror(reply.failed) : this.onmessage({ data: reply }); });
  }

  terminate() {
    this.ended = true;
  }
}

// Loads src/pdf-worker.js as a browser would and returns what src/pdf-client.js does with it.
async function startPdfWorker(name, Worker) {
  let receive;
  let nextId = 0;
  const pending = new Map();
  globalThis.self = {
    addEventListener: (type, listener) => { receive = listener; },
    postMessage: ({ id, result, error }) => {
      const { resolve, reject } = pending.get(id);
      pending.delete(id);
      if (error) reject(new Error(error));
      else resolve(result);
    },
  };
  if (Worker) globalThis.Worker = Worker;
  else delete globalThis.Worker;
  await import(`../../src/pdf-worker.js?${name}`);
  const operation = (operation, ...args) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    receive({ data: { id, operation, args } });
  });
  return { operation, run: (...args) => operation("epub", ...args) };
}

const emptyPage = number => ({ number, width: 400, height: 600, items: [], links: [], structure: null });
const model = (pages = 1) => ({
  title: "Liman", author: "", language: "tr", outline: [], fonts: new Map(), warnings: [],
  pages: Array.from({ length: pages }, (_, index) => emptyPage(index + 1)), images: new Map(),
});
const options = { mode: "fixed", now: 0 };
const { operation, run } = await startPdfWorker("nested", BookWorker);

test.beforeEach(() => {
  BookWorker.all = [];
  BookWorker.answer = ({ step }) => ({ result: step === "finish" ? { bytes: new Uint8Array(3) } : {} });
});

test("a book is sent in portions and its worker ends with it", async () => {
  const pictures = model(20);
  for (const name of ["a", "b", "c"]) pictures.images.set(name, { bytes: new Uint8Array(5 * 1024 * 1024) });
  const received = { pages: [], images: [] };
  const answer = BookWorker.answer;
  BookWorker.answer = message => {
    received.pages.push(...message.data?.pages ?? []);
    received.images.push(...message.data?.images?.keys() ?? []);
    return answer(message);
  };
  let sent = 0;
  const { bytes } = await makeBook(pictures, options, { run, sent: () => { sent += 1; } });
  assert.equal(bytes.length, 3);
  assert.equal(sent, 1);
  assert.deepEqual(received.pages.map(({ number }) => number), Array.from({ length: 20 }, (_, index) => index + 1));
  assert.deepEqual(received.images, ["a", "b", "c"]);
  // 20 pages make three portions, the pictures two.
  assert.deepEqual(BookWorker.all.map(({ steps, ended }) => [steps, ended]), [[["start", "add", "add", "add", "add", "add", "finish"], true]]);
});

test("a stop ends a busy worker at once and the next book works", async () => {
  const answer = BookWorker.answer;
  BookWorker.answer = message => message.step === "finish" ? null : answer(message);
  const stop = new AbortController();
  const book = makeBook(model(), options, { run, signal: stop.signal });
  while (BookWorker.all[0]?.steps.at(-1) !== "finish") await tick();
  assert.equal(BookWorker.all[0].ended, false);
  stop.abort();
  await assert.rejects(book, /^Error: Dönüştürme durduruldu\.$/);
  await tick();
  assert.equal(BookWorker.all[0].ended, true);

  // The queue is free again.
  BookWorker.answer = answer;
  assert.equal((await makeBook(model(), options, { run })).bytes.length, 3);
  assert.deepEqual(BookWorker.all.map(({ ended }) => ended), [true, true]);
});

test("a stop that overtakes the first step leaves no worker behind", async () => {
  let release;
  const waiting = { name: "a.pdf", arrayBuffer: () => new Promise(resolve => { release = resolve; }) };
  const other = operation("inspectPdf", waiting);
  const stop = new AbortController();
  const book = makeBook(model(), options, { run, signal: stop.signal });
  await tick();
  stop.abort();
  await assert.rejects(book, /durduruldu/);
  await tick();
  release(new ArrayBuffer(0));
  await assert.rejects(other, /açılamadı/);
  await tick();
  assert.equal(BookWorker.all.length, 0);
});

test("a failure ends the worker and tells the visitor what helps", async () => {
  const failures = [
    [{ failed: {} }, notLoaded],
    [{ failed: { message: "Uncaught TypeError: x is undefined" } }, /^Bu PDF e-kitaba çevrilemedi/],
    [{ error: "RangeError: Array buffer allocation failed" }, /belleği için çok büyük/],
    [{ error: "TypeError: x is undefined" }, /^Bu PDF e-kitaba çevrilemedi/],
  ];
  for (const [reply, message] of failures) {
    BookWorker.all = [];
    BookWorker.answer = () => reply;
    await assert.rejects(makeBook(model(), options, { run }), error => {
      if (typeof message === "string") assert.equal(error.message, message);
      else assert.match(error.message, message);
      return true;
    });
    await tick();
    assert.deepEqual(BookWorker.all.map(({ ended }) => ended), [true]);
  }
  const crashed = "İşlem başlatılamadı. Sayfayı yenileyip yeniden deneyin.";
  await assert.rejects(makeBook(model(), options, { run: async () => { throw new Error(crashed); } }), { message: crashed });
});

// The page's painter, without a canvas.
function painterFor(paint) {
  const log = { closed: 0, sizes: null, painted: [] };
  const createPainter = sizes => {
    log.sizes = sizes;
    return {
      paint: async (drawing, index) => {
        log.painted.push(drawing.svg);
        return paint(drawing, index);
      },
      close: () => { log.closed += 1; },
    };
  };
  return { log, createPainter };
}

test("the drawings of a Kindle book are painted one by one between layout and writing", async () => {
  const sizes = [{ width: 600, height: 300 }, { width: 200, height: 100 }];
  const answer = BookWorker.answer;
  const received = [];
  BookWorker.answer = message => {
    if (message.step === "layout") return { result: { drawings: sizes } };
    if (message.step === "drawing") return { result: { svg: `<svg>${message.data}</svg>` } };
    if (message.step === "painted") received.push(message.data);
    return answer(message);
  };
  const { log, createPainter } = painterFor((drawing, index) => index ? null : { type: "image/png" });
  const progress = [];
  await makeBook(model(), { ...options, mode: "flow", kindle: true }, { run, createPainter, painting: (...counts) => progress.push(counts) });
  assert.deepEqual(BookWorker.all[0].steps, ["start", "add", "layout", "drawing", "painted", "drawing", "painted", "finish"]);
  assert.deepEqual(received, [{ index: 0, picture: { type: "image/png" } }, { index: 1, picture: null }]);
  assert.deepEqual([log.sizes, log.painted, log.closed], [sizes, ["<svg>0</svg>", "<svg>1</svg>"], 1]);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
});

test("a stop while a drawing is painted ends everything", async () => {
  const answer = BookWorker.answer;
  BookWorker.answer = message => message.step === "layout" ? { result: { drawings: [{ width: 1, height: 1 }, { width: 1, height: 1 }] } } : answer(message);
  const stop = new AbortController();
  const { log, createPainter } = painterFor(() => new Promise(() => { stop.abort(); }));
  await assert.rejects(makeBook(model(), { ...options, mode: "flow", kindle: true }, { run, signal: stop.signal, createPainter }), /durduruldu/);
  await tick();
  assert.deepEqual([log.painted.length, log.closed, BookWorker.all[0].ended], [1, 1, true]);
});

test("without nested workers the book is made in the same worker, also after a stop", async () => {
  const { run: runHere } = await startPdfWorker("flat", null);
  const make = signal => makeBook(model(2), options, { run: runHere, signal });
  const { bytes, report } = await make();
  assert.equal(String.fromCharCode(...bytes.subarray(0, 2)), "PK");
  assert.deepEqual(report.kept, [["Sayfa", "2"]]);
  const stop = new AbortController();
  const stopped = make(stop.signal);
  stop.abort();
  await assert.rejects(stopped, /durduruldu/);
  assert.deepEqual((await make()).report.kept, [["Sayfa", "2"]]);
  assert.equal(BookWorker.all.length, 0);
});
