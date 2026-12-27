// Reads a PDF into the model both kinds of EPUB are made from: every page as a list of texts,
// drawings and pictures in the order they are painted, with fonts and picture files beside it.
//
// It follows the painting instructions of pdf.js (the "operator list") the way pdf.js itself
// draws them on a canvas. Each item also carries `svg`, a piece of SVG in page coordinates that
// shows it on its own.
import { BookFont, drawnFont, readableText } from "./fonts.js";
import { encodePng, PdfBytes } from "./png.js";

// The document has to be opened with these options: fonts keep their files, fonts that are not
// embedded stay recognisable, and pictures arrive as pixels instead of canvas bitmaps.
export const extractOptions = {
  fontExtraProperties: true,
  useSystemFonts: false,
  isOffscreenCanvasSupported: false,
  isImageDecoderSupported: false,
};

const identity = [1, 0, 0, 1, 0, 0];
const everywhere = [-1e6, -1e6, 1e6, 1e6];
// A gap of this share of the letter size is a space, also when no space is written: TeX and
// others only move the pen.
const spaceGap = 0.13;
// A wider gap starts a new text: a column of a table or the page number of a contents line.
const partGap = 1.5;
const thinnestLine = 0.35;
// Characters of SVG and bytes of pictures in one book.
const largestModel = 400_000_000;

export class SizeError extends Error {
  constructor() {
    super("Bu PDF’nin çizimleri ve resimleri cihazın belleği için çok büyük. PDF’yi bölüp parçaları ayrı ayrı dönüştürün.");
    // The page recognises a lack of memory by this name.
    this.name = "Out of memory";
  }
}

// --- Geometry ---

const multiply = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

function invert(m) {
  const size = m[0] * m[3] - m[1] * m[2];
  if (!size) return identity;
  return [m[3] / size, -m[1] / size, -m[2] / size, m[0] / size,
    (m[2] * m[5] - m[3] * m[4]) / size, (m[1] * m[4] - m[0] * m[5]) / size];
}

const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = m => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const intersect = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const isEmpty = box => !(box[2] >= box[0] && box[3] >= box[1]);
const contains = (a, b, slack = 0.02) => a[0] <= b[0] + slack && a[1] <= b[1] + slack && a[2] >= b[2] - slack && a[3] >= b[3] - slack;
const grow = (box, by) => [box[0] - by, box[1] - by, box[2] + by, box[3] + by];

function boxOf([x0, y0, x1, y1], m) {
  const corners = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  const xs = corners.map(corner => corner[0]);
  const ys = corners.map(corner => corner[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// --- SVG ---

const round = (value, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor || 0;
};
const matrixText = m => `matrix(${m.slice(0, 4).map(value => round(value, 5)).join(" ")} ${round(m[4], 3)} ${round(m[5], 3)})`;
const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const escapeText = text => text.replace(/[&<>"]/g, character => escapes[character]);
const boxPath = box => `M${round(box[0])} ${round(box[1])}H${round(box[2])}V${round(box[3])}H${round(box[0])}Z`;

// The path of a drawing with `m` applied: its SVG data, its box and whether it is an upright
// rectangle.
function pathOf(data, m) {
  let d = "";
  let box = [Infinity, Infinity, -Infinity, -Infinity];
  let px = null;
  let py = null;
  const corners = [];
  let plain = true;
  const point = at => {
    const x = m[0] * data[at] + m[2] * data[at + 1] + m[4];
    const y = m[1] * data[at] + m[3] * data[at + 1] + m[5];
    box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    return [round(x), round(y)];
  };
  for (let at = 0; data && at < data.length;) {
    const kind = data[at];
    at += 1;
    if (kind === 0 || kind === 1) {
      const [x, y] = point(at);
      at += 2;
      if (kind === 0) {
        d += `M${x} ${y}`;
        if (corners.length) plain = false;
      } else if (y === py) d += `H${x}`;
      else if (x === px) d += `V${y}`;
      else d += `L${x} ${y}`;
      corners.push([x, y]);
      [px, py] = [x, y];
    } else if (kind === 2 || kind === 3) {
      const points = [];
      for (let index = 0; index < (kind === 2 ? 3 : 2); index += 1, at += 2) points.push(point(at));
      d += (kind === 2 ? "C" : "Q") + points.flat().join(" ");
      [px, py] = points.at(-1);
      plain = false;
    } else {
      d += "Z";
      px = null;
      py = null;
    }
  }
  if (corners.length === 5 && String(corners[4]) === String(corners[0])) corners.pop();
  const rectangle = plain && corners.length === 4
    && corners.every(([x, y], index) => {
      const [nextX, nextY] = corners[(index + 1) % 4];
      return (x === nextX) !== (y === nextY);
    });
  return { d, box, rectangle };
}

// The outline of a Type 3 glyph in the units of the text, or null if it is more than a plain
// shape in the colour of the text.
function outlineOf({ fnArray, argsArray }, names, fontMatrix) {
  const path = [];
  let width = 0;
  let m = fontMatrix;
  const saved = [];
  for (let index = 0; index < fnArray.length; index += 1) {
    const args = argsArray[index] ?? [];
    switch (names[fnArray[index]]) {
      case "save": saved.push(m); break;
      case "restore": m = saved.pop() ?? m; break;
      case "transform": m = multiply(m, args); break;
      case "setCharWidth":
      case "setCharWidthAndBounds": width = args[0] * fontMatrix[0]; break;
      case "constructPath": {
        const [operation, [data]] = args;
        const kind = names[operation];
        if (kind === "endPath" || !data?.length) break;
        if (!/^(fill|eoFill|rawFillPath)$/.test(kind)) return null;
        let starts = 0;
        let last = [0, 0];
        for (let at = 0; at < data.length;) {
          const step = data[at];
          const count = [1, 1, 3, 2, 0][step];
          const points = [];
          for (let point = 0; point < count; point += 1) points.push(apply(m, data[at + 1 + point * 2], data[at + 2 + point * 2]));
          at += 1 + count * 2;
          if (step === 0) starts += 1;
          if (step === 3) {
            const [middle, end] = points;
            points.splice(0, 2, last.map((value, axis) => value + (middle[axis] - value) * 2 / 3), end.map((value, axis) => value + (middle[axis] - value) * 2 / 3), end);
          }
          if (step !== 4) path.push(["MLCC"[step], ...points.flat()]);
          last = points.at(-1) ?? last;
        }
        // Outlines in a font are always filled by direction.
        if (kind === "eoFill" && starts > 1) return null;
        break;
      }
      case "dependency": case "setLineWidth": case "setLineCap": case "setLineJoin": case "setMiterLimit": case "setDash":
      case "setFlatness": case "setRenderingIntent": case "beginMarkedContent": case "beginMarkedContentProps": case "endMarkedContent": break;
      default: return null;
    }
  }
  return { path, width };
}

// --- Walking through the instructions of a page ---

class Extractor {
  constructor(pdf, OPS, { progress, signal, limit }) {
    this.limit = limit;
    this.pdf = pdf;
    this.OPS = OPS;
    this.progress = progress;
    this.signal = signal;
    this.names = Object.fromEntries(Object.entries(OPS).map(([name, code]) => [code, name]));
    this.fonts = new Map(); // pdf.js name → BookFont
    this.images = new Map();
    this.imageNames = new Map(); // picture and colour → file name
    this.imageHashes = new Map();
    this.warnings = new Map();
    this.ids = 0;
    this.groups = 0;
    this.size = 0;
    this.last = performance.now();
  }

  // Lets the page react to the visitor while a long document is read.
  pause = async () => {
    this.signal?.throwIfAborted();
    if (performance.now() - this.last < 30) return;
    await new Promise(resolve => setTimeout(resolve, 0));
    this.last = performance.now();
  };

  warn(code, page, detail) {
    const key = `${code}|${page}|${detail}`;
    if (!this.warnings.has(key)) this.warnings.set(key, { code, page, detail });
  }

  id() {
    this.ids += 1;
    return `c${this.ids}`;
  }

  // Counts what the model holds, so that a PDF that grows without end stops with a message
  // instead of taking the browser down.
  spend(amount) {
    this.size += amount;
    if (this.size > (this.limit ?? largestModel)) throw new SizeError();
  }

  async addImage(key, make) {
    if (this.imageNames.has(key)) return this.imageNames.get(key);
    const image = await make();
    let name = null;
    if (image) {
      let hash = image.bytes.length;
      for (let index = 0; index < image.bytes.length; index += 1) hash = (Math.imul(hash, 31) + image.bytes[index]) | 0;
      const same = `${image.type} ${image.width} ${image.height} ${image.bytes.length} ${hash}`;
      name = this.imageHashes.get(same) ?? `img${this.images.size + 1}.${image.type === "image/jpeg" ? "jpg" : "png"}`;
      this.imageHashes.set(same, name);
      if (!this.images.has(name)) {
        this.spend(image.bytes.length);
        this.images.set(name, image);
      }
    }
    this.imageNames.set(key, name);
    return name;
  }

  async originalJpeg(image) {
    if (!image.ref) return null;
    if (this.source === undefined) {
      try {
        this.source = new PdfBytes(await this.pdf.getData());
      } catch {
        this.source = null;
      }
    }
    return this.source?.jpeg(String(image.ref), image.width, image.height) ?? null;
  }
}

function pixelsOf(image) {
  const { width, height, kind } = image;
  if (image.bitmap) {
    // Only when the document was opened without `extractOptions`.
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image.bitmap, 0, 0);
    return { width, height, channels: 4, data: context.getImageData(0, 0, width, height).data };
  }
  if (!image.data?.length) return null;
  if (kind === 1) return { width, height, data: image.data, off: [0, 0, 0, 255], on: [255, 255, 255, 255] };
  const channels = kind === 3 ? 4 : 3;
  let { data } = image;
  if (data.length < width * height * channels) {
    // Damaged pictures end early; the rest stays white like the page.
    const full = new Uint8Array(width * height * channels).fill(255);
    full.set(data);
    data = full;
  }
  return { width, height, channels, data };
}

function cropPixels(image, x, y, width, height) {
  const source = pixelsOf(image);
  if (!source?.channels) return source;
  const { channels } = source;
  const data = new Uint8Array(width * height * channels);
  for (let row = 0; row < height; row += 1) {
    const from = ((y + row) * source.width + x) * channels;
    data.set(source.data.subarray(from, from + width * channels), row * width * channels);
  }
  return { width, height, channels, data };
}

const rgbOf = css => {
  const value = /^#([0-9a-f]{6})$/i.exec(css)?.[1];
  return value ? [0, 2, 4].map(at => parseInt(value.slice(at, at + 2), 16)) : [0, 0, 0];
};

class PageWalker {
  constructor(book, page, number) {
    this.book = book;
    this.page = page;
    this.number = number;
    const viewport = page.getViewport({ scale: 1 });
    this.width = round(viewport.width, 3);
    this.height = round(viewport.height, 3);
    this.transform = viewport.transform;
    this.items = [];
    // Clips, masks, gradients and patterns, each written once: id → SVG. Items refer to them.
    this.defs = new Map();
    this.known = new Map(); // content → id
    this.outlines = new WeakMap(); // clip → id
    this.masks = new WeakMap(); // mask → area → id
    this.tiles = new WeakMap(); // instructions → look → SVG
    this.defImages = new Map(); // id → names of pictures
    this.shownFields = new Set();
    this.prefix = `p${page.ref ? `${page.ref.num}R${page.ref.gen || ""}` : ""}`;
    this.marks = []; // Open marked content: { visible, mark }.
    this.unreadable = new Map();
  }

  start(m, box = [0, 0, this.width, this.height]) {
    return {
      m, base: m, rect: box, shapes: [],
      fill: "#000000", stroke: "#000000", fillAlpha: 1, strokeAlpha: 1, groupAlpha: 1,
      lineWidth: 1, cap: 0, join: 0, miter: 10, dash: [], phase: 0,
      blend: "source-over", mask: null, groups: [],
      font: null, size: 0, charSpace: 0, wordSpace: 0, stretch: 1, leading: 0, rise: 0, mode: 0,
      tm: identity, x: 0, y: 0, lineX: 0, lineY: 0,
    };
  }

  warn(code, detail) {
    this.book.warn(code, this.number, detail);
  }

  async object(id) {
    if (typeof id !== "string") return id;
    const objects = id.startsWith("g_") ? this.page.commonObjs : this.page.objs;
    if (objects.has(id)) return objects.get(id);
    return new Promise(resolve => objects.get(id, resolve, () => resolve(null)));
  }

  async run() {
    const list = await this.page.getOperatorList();
    this.options = await (this.book.options ??= this.book.pdf.getOptionalContentConfig());
    await this.walk(list, this.start(this.transform), this.items);
    for (const [font, count] of this.unreadable) {
      this.warn("font", `${font.name || "?"}: ${count}`);
    }
    return this.items;
  }

  // Runs a list of instructions; the pieces go to `sink`.
  async walk({ fnArray, argsArray }, state, sink) {
    let s = state;
    let open = sink;
    const saved = [];
    const groups = [];
    const depth = this.marks.length;
    let clip = null;
    let annotation = null;
    let nextMask = null;
    let textClip = null;
    const { names } = this.book;
    const save = () => saved.push(s) && (s = { ...s });
    const restore = () => {
      if (saved.length) s = saved.pop();
    };

    // Many programs place every letter on its own; strings that go on in one line are drawn as one.
    let line = null;
    const flush = async () => {
      if (line) await this.drawLine(open, line);
      line = null;
    };

    for (let index = 0; index < fnArray.length; index += 1) {
      if (index % 50 === 49) await this.book.pause();
      const args = argsArray[index] ?? [];
      const name = names[fnArray[index]];
      if (line && /^(constructPath|shadingFill|paint|(begin|end)(Group|Annotation))/.test(name)) await flush();
      switch (name) {
        case "save": save(); break;
        case "restore": restore(); break;
        case "transform": s.m = multiply(s.m, args); break;

        case "setLineWidth": [s.lineWidth] = args; break;
        case "setLineCap": [s.cap] = args; break;
        case "setLineJoin": [s.join] = args; break;
        case "setMiterLimit": [s.miter] = args; break;
        case "setDash": [s.dash, s.phase] = args; break;
        case "setGState":
          for (const [key, value] of args[0]) {
            if (key === "LW") s.lineWidth = value;
            else if (key === "LC") s.cap = value;
            else if (key === "LJ") s.join = value;
            else if (key === "ML") s.miter = value;
            else if (key === "D") [s.dash, s.phase] = value;
            else if (key === "Font") [s.font, s.size] = value;
            else if (key === "CA") s.strokeAlpha = value;
            else if (key === "ca") s.fillAlpha = value;
            else if (key === "BM") s.blend = value;
            else if (key === "TR" && value) this.warn("color", "transfer function");
            else if (key === "SMask") {
              s.mask = value ? nextMask : null;
              nextMask = null;
            }
          }
          break;

        case "setFillRGBColor": [s.fill] = args; break;
        case "setStrokeRGBColor": [s.stroke] = args; break;
        case "setFillTransparent": s.fill = null; break;
        case "setStrokeTransparent": s.stroke = null; break;
        case "setFillColorN": s.fill = await this.pattern(args); break;
        case "setStrokeColorN": s.stroke = await this.pattern(args); break;

        case "clip": clip = "nonzero"; break;
        case "eoClip": clip = "evenodd"; break;
        case "constructPath": {
          const [operation, [data]] = args;
          const kind = names[operation];
          if (kind !== "endPath") await this.drawPath(s, open, data, kind);
          if (clip) this.addClip(s, pathOf(data, s.m), clip);
          clip = null;
          break;
        }
        case "shadingFill": await this.drawShading(s, open, args[0]); break;

        case "beginText":
          s.tm = identity;
          s.x = s.y = s.lineX = s.lineY = 0;
          break;
        case "setTextMatrix":
          s.tm = [...(args[0]?.length ? args[0] : args)];
          s.x = s.y = s.lineX = s.lineY = 0;
          break;
        case "moveText":
        case "setLeadingMoveText":
          if (name === "setLeadingMoveText") s.leading = args[1];
          s.x = s.lineX += args[0];
          s.y = s.lineY += args[1];
          break;
        case "nextLine":
          s.x = s.lineX;
          s.y = s.lineY += s.leading;
          break;
        case "setCharSpacing": [s.charSpace] = args; break;
        case "setWordSpacing": [s.wordSpace] = args; break;
        case "setHScale": s.stretch = args[0] / 100; break;
        case "setLeading": s.leading = -args[0]; break;
        case "setTextRise": [s.rise] = args; break;
        case "setTextRenderingMode": [s.mode] = args; break;
        case "setFont": [s.font, s.size] = args; break;
        case "showText": {
          const next = await this.readText(s, args[0]);
          if (!next) break;
          if (line && !joinLines(line, next)) await flush();
          line ??= next;
          if (s.mode < 4) break;
          line = null;
          const outline = await this.drawLine(open, next);
          if (outline) {
            textClip ??= { inner: "", box: [Infinity, Infinity, -Infinity, -Infinity] };
            textClip.inner += outline.inner;
            textClip.box = union(textClip.box, outline.box);
          }
          break;
        }
        case "endText":
          if (textClip) {
            s.shapes = [...s.shapes, textClip];
            s.rect = intersect(s.rect, textClip.box);
            textClip = null;
          }
          break;
        case "setCharWidthAndBounds":
          this.addClip(s, pathOf([0, args[2], args[3], 1, args[4], args[3], 1, args[4], args[5], 1, args[2], args[5], 4], s.m), "nonzero");
          break;

        case "paintFormXObjectBegin":
          save();
          if (args[0]) s.m = multiply(s.m, args[0]);
          s.base = s.m;
          if (args[1]) this.addClip(s, this.rectangle(args[1], s.m), "nonzero");
          break;
        case "paintFormXObjectEnd": restore(); break;
        case "beginGroup": {
          const [group] = args;
          save();
          groups.push(open);
          if (group.smask) {
            open = [];
            Object.assign(s, { rect: everywhere, shapes: [], mask: null, groups: [], groupAlpha: 1 });
          } else this.openGroup(s);
          if (group.bbox) this.addClip(s, this.rectangle(group.bbox, group.matrix ? multiply(s.m, group.matrix) : s.m), "nonzero");
          Object.assign(s, { fillAlpha: 1, strokeAlpha: 1 });
          break;
        }
        case "endGroup": {
          const [group] = args;
          if (group.smask) nextMask = { inner: open.map(item => item.svg).join(""), ...group.smask };
          open = groups.pop() ?? sink;
          restore();
          break;
        }

        case "beginAnnotation": {
          const [id, box, transform, matrix] = args;
          annotation = { id, before: open.length };
          saved.length = 0;
          s = this.start(state.m);
          open = sink;
          if (box) this.addClip(s, this.rectangle(box, s.m), "nonzero");
          s.m = multiply(multiply(s.m, transform), matrix);
          s.base = s.m;
          break;
        }
        case "endAnnotation":
          if (annotation && open.slice(annotation.before).some(({ type }) => type !== "path")) this.shownFields.add(annotation.id);
          break;

        case "paintImageXObject": await this.drawImage(s, open, args[0], [s.m]); break;
        case "paintInlineImageXObject": await this.drawImage(s, open, args[0], [s.m]); break;
        case "paintImageXObjectRepeat": {
          const [id, scaleX, scaleY, positions] = args;
          const places = [];
          for (let at = 0; at < positions.length; at += 2) places.push(multiply(s.m, [scaleX, 0, 0, scaleY, positions[at], positions[at + 1]]));
          await this.drawImage(s, open, id, places);
          break;
        }
        case "paintInlineImageXObjectGroup":
          for (const part of args[1]) await this.drawImage(s, open, args[0], [multiply(s.m, part.transform)], part);
          break;
        case "paintImageMaskXObject": await this.drawMask(s, open, args[0], [s.m]); break;
        case "paintImageMaskXObjectRepeat": {
          const [image, scaleX, skewX = 0, skewY = 0, scaleY, positions] = args;
          const places = [];
          for (let at = 0; at < positions.length; at += 2) places.push(multiply(s.m, [scaleX, skewX, skewY, scaleY, positions[at], positions[at + 1]]));
          await this.drawMask(s, open, image, places);
          break;
        }
        case "paintImageMaskXObjectGroup":
          for (const image of args[0]) await this.drawMask(s, open, image, [multiply(s.m, image.transform)]);
          break;
        case "paintSolidColorImageMask":
          await this.drawPath(s, open, [0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 4], "fill");
          break;

        case "beginMarkedContent":
          this.marks.push({ visible: true, mark: null });
          break;
        case "beginMarkedContentProps": {
          const [tag, properties] = args;
          this.marks.push(tag === "OC"
            ? { visible: this.options.isVisible(properties), mark: null }
            : { visible: true, mark: Number.isInteger(properties) ? `${this.prefix}_mc${properties}` : null });
          break;
        }
        case "endMarkedContent":
          if (this.marks.length > depth) this.marks.pop();
          break;
        default:
      }
    }
    await flush();
    this.marks.length = depth;
  }

  rectangle([x0, y0, x1, y1], m) {
    return pathOf([0, x0, y0, 1, x1, y0, 1, x1, y1, 1, x0, y1, 4], m);
  }

  addClip(s, { d, box, rectangle }, rule) {
    if (!d) return;
    s.rect = intersect(s.rect, box);
    // An upright rectangle is in `rect` already.
    if (!rectangle) s.shapes = [...s.shapes, { d, rule, box }];
  }

  // The marked content around the current place.
  tag() {
    return { visible: this.marks.every(({ visible }) => visible), mark: this.marks.findLast(({ mark }) => mark)?.mark ?? null };
  }

  // Puts an element that others refer to beside the items. `start` is its opening tag up to the
  // attributes.
  define(start, rest) {
    const content = `${start} ${rest}`;
    let id = this.known.get(content);
    if (!id) {
      id = this.book.id();
      this.known.set(content, id);
      this.defs.set(id, `${start} id="${id}" ${rest}`);
      this.book.spend(content.length);
    }
    return id;
  }

  outline(shape) {
    let id = this.outlines.get(shape);
    if (!id) {
      const inner = shape.d ? `<path d="${shape.d}"${shape.rule === "evenodd" ? ' clip-rule="evenodd"' : ""}/>` : shape.inner;
      id = this.define("<clipPath", `clipPathUnits="userSpaceOnUse">${inner}</clipPath>`);
      this.outlines.set(shape, id);
    }
    return id;
  }

  // What is painted from here on is blended with the page as one.
  openGroup(s) {
    if (s.fillAlpha < 1 || s.mask || s.blend !== "source-over") {
      this.book.groups += 1;
      s.groups = [...s.groups, { id: this.book.groups, alpha: s.fillAlpha, blend: s.blend, mask: s.mask }];
      s.groupAlpha *= s.fillAlpha;
    }
    Object.assign(s, { mask: null, blend: "source-over", fillAlpha: 1, strokeAlpha: 1 });
  }

  // Finishes a piece: cuts it, puts its clips and masks around it and adds it to the page.
  emit(s, sink, item, box, inner) {
    const tag = s.tag ?? this.tag();
    const visible = intersect(box, s.rect);
    if (!tag.visible || isEmpty(visible) || !inner) return;
    let before = "";
    let after = "";
    const wrap = attributes => {
      before += `<g ${attributes}>`;
      after += "</g>";
    };
    const mix = (blend, alpha, mask, area) => {
      const id = mask ? this.maskId(mask, area) : null;
      const attributes = [
        ...(blend !== "source-over" ? [`style="mix-blend-mode:${blend}"`] : []),
        ...(alpha < 1 ? [`opacity="${round(alpha, 3)}"`] : []), ...(id ? [`mask="url(#${id})"`] : []),
      ];
      if (attributes.length) wrap(attributes.join(" "));
    };
    let group = null;
    for (const { id, blend, alpha, mask } of s.groups) {
      mix(blend, alpha, mask, [0, 0, this.width, this.height]);
      group ??= { id, head: before.length, foot: after.length };
    }
    mix(s.blend, 1, s.mask, visible);
    // A clip that lies inside the rectangle already cuts at least as much.
    if (!contains(s.rect, box) && !s.shapes.some(shape => contains(s.rect, shape.box))) {
      const id = this.define("<clipPath", `clipPathUnits="userSpaceOnUse"><path d="${boxPath(s.rect)}"/></clipPath>`);
      wrap(`clip-path="url(#${id})"`);
    }
    for (const shape of s.shapes) wrap(`clip-path="url(#${this.outline(shape)})"`);
    // `group` says how much of `svg` belongs to the group: pieces that follow each other in one
    // group can share it, which matters where they overlap.
    const svg = before + inner + after;
    this.book.spend(svg.length);
    const images = this.imagesIn(svg);
    sink.push({ ...item, box: visible.map(value => round(value)), mark: tag.mark, svg, ...(group ? { group } : {}), ...(images.length ? { images } : {}) });
  }

  // Pictures inside the patterns and masks a piece refers to.
  imagesIn(svg) {
    const found = new Set();
    const seen = new Set();
    const visit = text => {
      for (const [, id] of text.matchAll(/url\(#(\w+)\)/g)) {
        if (seen.has(id)) continue;
        seen.add(id);
        let entry = this.defImages.get(id);
        if (!entry) {
          const definition = this.defs.get(id) ?? "";
          entry = [...definition.matchAll(/href="images\/([^"]+)"/g)].map(([, name]) => name).concat(this.imagesIn(definition));
          this.defImages.set(id, entry);
        }
        entry.forEach(name => found.add(name));
      }
    };
    visit(svg);
    return [...found];
  }

  maskId(mask, box) {
    // One area for all pieces on the page. Only the tiles of a pattern lie elsewhere.
    const page = [0, 0, this.width, this.height];
    const [x, y, right, bottom] = grow(contains(page, box) ? page : box, 1).map(value => round(value));
    const area = `x="${x}" y="${y}" width="${round(right - x)}" height="${round(bottom - y)}"`;
    if (!this.masks.has(mask)) this.masks.set(mask, new Map());
    const known = this.masks.get(mask);
    if (known.has(area)) return known.get(area);
    const { inner, subtype, backdrop, transferMap } = mask;
    let content = inner;
    if (subtype === "Alpha" || transferMap) {
      const table = transferMap ? Array.from({ length: 18 }, (_, index) => round(transferMap[index * 15] / 255, 3)).join(" ") : "";
      const channels = subtype === "Alpha" ? "A" : "RGB";
      const filter = this.define("<filter", `filterUnits="userSpaceOnUse" ${area} color-interpolation-filters="sRGB">${
        table ? `<feComponentTransfer>${[...channels].map(channel => `<feFunc${channel} type="table" tableValues="${table}"/>`).join("")}</feComponentTransfer>` : ""
      }${subtype === "Alpha" ? '<feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0"/>' : ""}</filter>`);
      content = `<g filter="url(#${filter})">${subtype === "Alpha" ? "" : `<rect ${area} fill="${backdrop ?? "#000000"}"/>`}${content}</g>`;
    } else if (backdrop && backdrop !== "#000000") content = `<rect ${area} fill="${backdrop}"/>${content}`;
    const id = this.define("<mask", `maskUnits="userSpaceOnUse" ${area}>${content}</mask>`);
    known.set(area, id);
    return id;
  }

  // --- Colours and patterns ---

  async pattern(args) {
    if (args[0] === "TilingPattern") {
      const [, color, list, matrix, box, stepX, stepY, paintType] = args;
      return { kind: "tiles", color: typeof color === "string" ? color : "#000000", list, matrix: matrix ?? identity, box, stepX: Math.abs(stepX) || box[2] - box[0], stepY: Math.abs(stepY) || box[3] - box[1], colored: paintType === 1 };
    }
    return this.shading(await this.object(args[1]), args[2] ?? identity);
  }

  shading(source, matrix) {
    if (source?.[0] === "RadialAxial") {
      const [, type, box, stops, from, to, fromRadius, toRadius] = source;
      return { kind: "gradient", type, box, stops, from, to, fromRadius, toRadius, matrix };
    }
    if (source?.[0] === "Mesh") {
      const [, , points, colors, count, bounds] = source;
      return { kind: "mesh", points, colors, count, bounds, matrix };
    }
    this.warn("shading", "unknown");
    return null;
  }

  // One plain colour that stands for a paint, for those who look at the items only.
  plainColor(paint) {
    if (!paint || typeof paint === "string") return paint;
    if (paint.kind === "gradient") return paint.stops[paint.stops.length >> 1][1].replace("transparent", "#808080");
    if (paint.kind === "mesh") return `#${[...paint.colors.slice(0, 3)].map(value => value.toString(16).padStart(2, "0")).join("")}`;
    return paint.colored ? "#808080" : paint.color;
  }

  // A paint for an element whose own coordinates reach the page through `local`.
  async paint(s, paint, local = identity) {
    if (!paint) return "none";
    if (typeof paint === "string") return paint;
    const matrix = multiply(invert(local), multiply(s.base, paint.matrix));
    if (paint.kind === "gradient") return `url(#${this.gradientId(paint, matrix)})`;
    if (paint.kind === "tiles") {
      // Drawn at its size on the page, so that rounding does no harm.
      const scale = round(scaleOf(multiply(s.base, paint.matrix)), 4) || 1;
      const look = `${scale} ${paint.colored ? "" : paint.color}`;
      if (!this.tiles.has(paint.list)) this.tiles.set(paint.list, new Map());
      const known = this.tiles.get(paint.list);
      if (!known.has(look)) known.set(look, await this.tile(paint, [scale, 0, 0, scale, 0, 0]));
      const [x0, y0, x1, y1] = paint.box;
      if (x1 - x0 > paint.stepX * 1.02 || y1 - y0 > paint.stepY * 1.02) this.warn("pattern", "overlapping tiles");
      return `url(#${this.define("<pattern", `patternUnits="userSpaceOnUse" x="${round(x0 * scale, 3)}" y="${round(y0 * scale, 3)}" width="${round(paint.stepX * scale, 3)}" height="${round(paint.stepY * scale, 3)}" patternTransform="${matrixText(multiply(matrix, [1 / scale, 0, 0, 1 / scale, 0, 0]))}">${known.get(look)}</pattern>`)})`;
    }
    return this.plainColor(paint);
  }

  async tile(paint, m) {
    const sink = [];
    const state = this.start(m, everywhere);
    if (!paint.colored) state.fill = state.stroke = paint.color;
    this.addClip(state, this.rectangle(paint.box, m), "nonzero");
    const { marks } = this;
    this.marks = [];
    await this.walk(paint.list, state, sink);
    this.marks = marks;
    return sink.map(item => item.svg).join("");
  }

  gradientId({ type, stops, from, to, fromRadius, toRadius }, matrix) {
    let list = stops;
    let [a, b, ra, rb] = [from, to, fromRadius, toRadius];
    if (type === "radial" && ra > rb) {
      [a, b, ra, rb] = [b, a, rb, ra];
      list = stops.map(([offset, color]) => [1 - offset, color]).reverse();
    }
    const content = list.map(([offset, color], index) => {
      if (color !== "transparent") return `<stop offset="${round(offset, 4)}" stop-color="${color}"/>`;
      const near = (list[index + 1] ?? list[index - 1])?.[1];
      return `<stop offset="${round(offset, 4)}" stop-color="${near === "transparent" ? "#000000" : near}" stop-opacity="0"/>`;
    }).join("");
    const common = `gradientUnits="userSpaceOnUse" gradientTransform="${matrixText(matrix)}"`;
    if (type === "axial") return this.define("<linearGradient", `${common} x1="${round(a[0], 3)}" y1="${round(a[1], 3)}" x2="${round(b[0], 3)}" y2="${round(b[1], 3)}">${content}</linearGradient>`);
    return this.define("<radialGradient", `${common} cx="${round(b[0], 3)}" cy="${round(b[1], 3)}" r="${round(rb, 3)}" fx="${round(a[0], 3)}" fy="${round(a[1], 3)}"${ra ? ` fr="${round(ra, 3)}"` : ""}>${content}</radialGradient>`);
  }

  async drawShading(s, sink, id) {
    const paint = this.shading(await this.object(id), identity);
    if (!paint) return;
    if (paint.kind === "mesh") return void await this.drawMesh(s, sink, paint, s.m);
    const area = paint.box ? intersect(s.rect, boxOf(paint.box, s.m)) : s.rect;
    if (isEmpty(area)) return;
    const value = await this.paint({ ...s, base: s.m }, paint);
    const alpha = s.fillAlpha;
    this.emit(s, sink, { type: "path", fill: this.plainColor(paint), stroke: null, width: 0 }, area,
      `<path d="${boxPath(area)}" fill="${value}"${alpha < 1 ? ` fill-opacity="${round(alpha, 3)}"` : ""}/>`);
  }

  // SVG has no colour meshes. Their smooth colours become a small picture.
  async drawMesh(s, sink, { points, colors, count }, m) {
    let box = [Infinity, Infinity, -Infinity, -Infinity];
    const places = [];
    for (let index = 0; index < count; index += 1) {
      const [x, y] = apply(m, points[index * 2], points[index * 2 + 1]);
      places.push([x, y]);
      box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
    }
    box = intersect(box, s.rect);
    if (isEmpty(box) || box[2] - box[0] < 0.01 || box[3] - box[1] < 0.01) return;
    const scale = Math.min(3, 1600 / Math.max(box[2] - box[0], box[3] - box[1]));
    const width = Math.max(1, Math.ceil((box[2] - box[0]) * scale));
    const height = Math.max(1, Math.ceil((box[3] - box[1]) * scale));
    const data = new Uint8Array(width * height * 4);
    for (let index = 0; index + 2 < count; index += 3) {
      if (index % 300 === 0) await this.book.pause();
      const [a, b, c] = [0, 1, 2].map(corner => places[index + corner].map((value, axis) => (value - box[axis]) * scale));
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (!area) continue;
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
      const x1 = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
      const y1 = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const wb = ((x + 0.5 - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y + 0.5 - a[1])) / area;
          const wc = ((b[0] - a[0]) * (y + 0.5 - a[1]) - (x + 0.5 - a[0]) * (b[1] - a[1])) / area;
          const wa = 1 - wb - wc;
          if (wa < -0.001 || wb < -0.001 || wc < -0.001) continue;
          const at = (y * width + x) * 4;
          for (let channel = 0; channel < 3; channel += 1) {
            data[at + channel] = wa * colors[index * 4 + channel] + wb * colors[index * 4 + 4 + channel] + wc * colors[index * 4 + 8 + channel];
          }
          data[at + 3] = 255;
        }
      }
    }
    const name = await this.book.addImage(`mesh ${this.book.id()}`, async () => ({
      width, height, type: "image/png", bytes: await encodePng({ width, height, channels: 4, data }, this.book.pause),
    }));
    this.place(s, sink, name, { width, height, interpolate: true }, [width / scale, 0, 0, -height / scale, box[0], box[1] + height / scale]);
  }

  // --- Drawings ---

  async drawPath(s, sink, data, kind) {
    if (!data?.length) return;
    const fills = /fill/i.test(kind) && s.fill && s.fillAlpha > 0;
    const strokes = /stroke/i.test(kind) && s.stroke && s.strokeAlpha > 0;
    if (!fills && !strokes) return;
    const scale = scaleOf(s.m);
    // Lines keep their width only if the drawing is not stretched in one direction.
    const even = !strokes || (Math.abs(Math.hypot(s.m[0], s.m[1]) - Math.hypot(s.m[2], s.m[3])) < 0.01 * scale
      && Math.abs(s.m[0] * s.m[2] + s.m[1] * s.m[3]) < 0.01 * scale * scale);
    const path = pathOf(data, s.m);
    const local = even ? identity : s.m;
    const d = even ? path.d : pathOf(data, identity).d;

    if (fills && s.fill.kind && s.fill.kind !== "gradient") {
      const inside = { ...s };
      this.addClip(inside, path, /^eo|EO/.test(kind) ? "evenodd" : "nonzero");
      if (s.fill.kind === "mesh") {
        await this.drawMesh(inside, sink, s.fill, multiply(s.base, s.fill.matrix));
        if (strokes) await this.drawPath(s, sink, data, "stroke");
        return;
      }
      if (await this.drawTiles(inside, sink, s.fill)) {
        if (strokes) await this.drawPath(s, sink, data, "stroke");
        return;
      }
    }

    const fill = await this.paint(s, fills ? s.fill : null, local);
    const stroke = await this.paint(s, strokes ? s.stroke : null, local);
    const lineWidth = s.lineWidth * scale;
    const drawn = Math.max(lineWidth, thinnestLine);
    let attributes = ` fill="${fill}"`;
    if (fills && s.fillAlpha < 1) attributes += ` fill-opacity="${round(s.fillAlpha, 3)}"`;
    if (fills && /^eo|EO/.test(kind)) attributes += ' fill-rule="evenodd"';
    if (strokes) {
      const unit = even ? scale : 1;
      attributes += ` stroke="${stroke}" stroke-width="${round(even ? drawn : drawn / scale, 3)}"`;
      if (s.cap) attributes += ` stroke-linecap="${s.cap === 1 ? "round" : "square"}"`;
      if (s.join) attributes += ` stroke-linejoin="${s.join === 1 ? "round" : "bevel"}"`;
      else if (s.miter !== 4) attributes += ` stroke-miterlimit="${round(Math.max(1, s.miter))}"`;
      if (s.dash?.length && s.dash.some(value => value > 0)) {
        attributes += ` stroke-dasharray="${s.dash.map(value => round(value * unit, 3)).join(" ")}"`;
        if (s.phase) attributes += ` stroke-dashoffset="${round(s.phase * unit, 3)}"`;
      }
      if (s.strokeAlpha < 1) attributes += ` stroke-opacity="${round(s.strokeAlpha, 3)}"`;
    }
    const box = strokes ? grow(path.box, drawn / 2) : path.box;
    this.emit(s, sink, {
      type: "path", fill: fills ? this.plainColor(s.fill) : null, stroke: strokes ? this.plainColor(s.stroke) : null, width: strokes ? round(lineWidth, 3) : 0,
    }, box, `<path d="${d}"${even ? "" : ` transform="${matrixText(local)}"`}${attributes}/>`);
  }

  // A pattern that shows only a few tiles is drawn directly: programs also use patterns to place
  // a single picture.
  async drawTiles(s, sink, paint) {
    const matrix = multiply(s.base, paint.matrix);
    const area = intersect(s.rect, [0, 0, this.width, this.height]);
    if (isEmpty(area)) return true;
    const [x0, y0, x1, y1] = boxOf(area, invert(matrix));
    const columns = [Math.floor((x0 - paint.box[2]) / paint.stepX + 1e-6) + 1, Math.ceil((x1 - paint.box[0]) / paint.stepX - 1e-6) - 1];
    const rows = [Math.floor((y0 - paint.box[3]) / paint.stepY + 1e-6) + 1, Math.ceil((y1 - paint.box[1]) / paint.stepY - 1e-6) - 1];
    const count = Math.max(0, columns[1] - columns[0] + 1) * Math.max(0, rows[1] - rows[0] + 1);
    if (count > 4) return false;
    for (let row = rows[0]; row <= rows[1]; row += 1) {
      for (let column = columns[0]; column <= columns[1]; column += 1) {
        const m = multiply(matrix, [1, 0, 0, 1, column * paint.stepX, row * paint.stepY]);
        const state = { ...this.start(m), rect: s.rect, shapes: s.shapes, groups: s.groups, groupAlpha: s.groupAlpha, fillAlpha: s.fillAlpha, blend: s.blend, mask: s.mask };
        this.openGroup(state);
        if (!paint.colored) state.fill = state.stroke = paint.color;
        this.addClip(state, this.rectangle(paint.box, m), "nonzero");
        await this.walk(paint.list, state, sink);
      }
    }
    return true;
  }

  // --- Pictures ---

  async drawImage(s, sink, source, places, part = null) {
    if (!this.tag().visible) return;
    const image = await this.object(source);
    if (!image?.width) return void this.warn("image", "unreadable");
    if (places.every(place => isEmpty(intersect(boxOf([0, 0, 1, 1], place), s.rect)))) return;
    let key = image.ref ? `ref ${image.ref}` : typeof source === "string" ? `${this.number} ${source}` : `inline ${this.book.id()}`;
    if (part) key += ` ${part.x} ${part.y} ${part.w} ${part.h}`;
    const name = await this.book.addImage(key, async () => {
      const jpeg = part ? null : await this.book.originalJpeg(image);
      if (jpeg) return { width: image.width, height: image.height, type: "image/jpeg", bytes: jpeg };
      const pixels = part ? cropPixels(image, part.x, part.y, part.w, part.h) : pixelsOf(image);
      return pixels && { width: pixels.width, height: pixels.height, type: "image/png", bytes: await encodePng(pixels, this.book.pause) };
    });
    if (!name) return void this.warn("image", "empty");
    for (const place of places) this.place(s, sink, name, image, place);
  }

  // A picture that is only a shape, painted in the current colour.
  async drawMask(s, sink, source, places) {
    if (!s.fill || !this.tag().visible) return;
    const image = typeof source.data === "string" ? await this.object(source.data) : source;
    if (!image?.data && !image?.bitmap) return void this.warn("image", "unreadable");
    const plain = typeof s.fill === "string";
    const [red, green, blue] = plain ? rgbOf(s.fill) : [255, 255, 255];
    const key = `mask ${typeof source.data === "string" ? `${this.number} ${source.data}` : this.book.id()} ${red} ${green} ${blue}`;
    const { width, height } = image;
    const name = await this.book.addImage(key, async () => {
      let pixels = { width, height, data: image.data, off: [red, green, blue, 255], on: [red, green, blue, 0] };
      if (image.bitmap) {
        pixels = pixelsOf(image);
        for (let at = 0; at < pixels.data.length; at += 4) pixels.data.set([red, green, blue], at);
      }
      return { width, height, type: "image/png", bytes: await encodePng(pixels, this.book.pause) };
    });
    for (const place of places) {
      if (plain) {
        this.place(s, sink, name, image, place);
        continue;
      }
      const hidden = [];
      this.place({ ...this.start(s.m), rect: everywhere }, hidden, name, image, place);
      const inside = { ...s };
      this.openGroup(inside);
      inside.mask = { inner: hidden[0]?.svg ?? "", subtype: "Luminosity", backdrop: "#000000" };
      await this.drawPath({ ...inside, m: place }, sink, [0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 4], "fill");
    }
  }

  place(s, sink, name, image, m) {
    const box = boxOf([0, 0, 1, 1], m);
    const upright = Math.abs(m[1]) + Math.abs(m[2]) < 1e-3 * (Math.abs(m[0]) + Math.abs(m[3])) && m[0] > 0 && m[3] < 0;
    let attributes = upright
      ? `x="${round(box[0])}" y="${round(box[1])}" width="${round(box[2] - box[0])}" height="${round(box[3] - box[1])}"`
      : `width="1" height="1" transform="${matrixText(multiply(m, [1, 0, 0, -1, 0, 1]))}"`;
    const alpha = s.fillAlpha;
    if (alpha * s.groupAlpha <= 0) return;
    if (alpha < 1) attributes += ` opacity="${round(alpha, 3)}"`;
    // Codes and icons with few pixels keep their edges when they are enlarged.
    if (!image.interpolate && Math.hypot(m[0], m[1]) > image.width * 2) attributes += ' style="image-rendering:pixelated"';
    this.emit(s, sink, { type: "image", name }, box, `<image href="images/${name}" ${attributes} preserveAspectRatio="none"/>`);
  }

  // --- Text ---

  async fontOf(name) {
    const { fonts } = this.book;
    if (!fonts.has(name)) {
      const source = name ? await this.object(name) : null;
      let known = typeof source === "object" ? source : null;
      let drawn = null;
      if (known?.isType3Font) {
        const outlines = new Map();
        for (const [glyph, list] of known.charProcOperatorList ?? []) outlines.set(glyph, outlineOf(list, this.book.names, known.fontMatrix));
        drawn = drawnFont(known, outlines);
        known = drawn.font;
      }
      const font = new BookFont(`t${fonts.size + 1}`, known);
      Object.assign(font, { em: drawn?.em ?? 1, shapes: drawn?.shapes ?? null });
      fonts.set(name, font);
    }
    return fonts.get(name);
  }

  // Works out the letters of one string and moves the pen behind it.
  async readText(s, glyphs) {
    const font = await this.fontOf(s.font);
    const source = s.font ? await this.object(s.font) : null;
    const written = Math.abs(s.size);
    const size = written * font.em;
    if (!size || !glyphs?.length) return null;
    const direction = Math.sign(s.size);
    const matrix = multiply(multiply(s.m, s.tm), [s.stretch * direction, 0, 0, -direction, s.x, s.y + s.rise]);
    const unit = written * (source?.fontMatrix?.[0] || 0.001);
    const vertical = Boolean(source?.vertical);
    font.checkLetters(glyphs);

    // The letters with their places; x runs along the line.
    const letters = [];
    let x = 0;
    for (const glyph of glyphs) {
      if (typeof glyph === "number") {
        x += (vertical ? 1 : -1) * glyph * written / 1000;
        continue;
      }
      if (!glyph) continue;
      const spacing = ((glyph.isSpace ? s.wordSpace : 0) + s.charSpace) * direction;
      const text = font.letters(glyph);
      const width = vertical ? -glyph.vmetric[0] * unit : glyph.width * unit;
      const letter = { glyph, text, x, width };
      if (vertical) {
        letter.dx = -glyph.vmetric[1] * unit;
        letter.dy = glyph.vmetric[2] * unit;
        x += width + spacing;
      } else x += width + spacing;
      letters.push(letter);
    }
    if (vertical) s.y -= x * direction;
    else s.x += x * s.stretch * direction;
    return letters.length ? { s: { ...s, tag: this.tag() }, font, source, size, matrix, vertical, letters, charSpace: s.charSpace * direction / size } : null;
  }

  // Draws a line of text. Returns its outline when it also narrows the clip.
  async drawLine(sink, { s, font, source, size, matrix, vertical, letters, charSpace }) {
    let outline = null;
    for (const part of splitLetters(letters, size, charSpace)) {
      const piece = await this.drawText(s, sink, { font, source, size, matrix, vertical, letters: part });
      if (piece && s.mode >= 4) outline = { inner: (outline?.inner ?? "") + piece.inner, box: outline ? union(outline.box, piece.box) : piece.box };
    }
    return outline;
  }

  async drawText(s, sink, { font, source, size, matrix, vertical, letters }) {
    // A Type 3 font with coloured or drawn glyphs that make no font: they stay drawings, with
    // the text over them.
    const type3 = Boolean(source?.isType3Font) && !letters.every(({ glyph, text }) => (text !== null && !text.trim()) || font.shapes?.has(glyph.operatorListId));
    const down = Math.hypot(matrix[2], matrix[3]) || 1;
    const along = vertical ? down : Math.hypot(matrix[0], matrix[1]);
    const shown = size * down;
    const first = letters[0];
    const last = letters.at(-1);
    const end = last.x + last.width;
    const flat = vertical
      ? [Math.min(...letters.map(letter => letter.dx ?? 0)), Math.min(first.x, end) - size * 0.1, Math.max(...letters.map(letter => (letter.dx ?? 0) + size)), Math.max(first.x, end) + size * 0.1]
      : [Math.min(first.x, end), -size * 0.75, Math.max(first.x, end), size * 0.22];
    const box = boxOf(flat, matrix);

    let text = "";
    const chars = [];
    let broken = 0;
    for (const letter of joinAccents(letters, size)) {
      const content = letter.text ?? "\ufffd";
      if (letter.text === null) broken += 1;
      for (let index = 0; index < content.length; index += 1) {
        chars.push(round((letter.x + letter.width * index / content.length - first.x) * along));
      }
      text += content;
    }
    const strokeOnly = (s.mode & 3) === 1;
    const color = this.plainColor(strokeOnly ? s.stroke : s.fill);
    const alpha = (strokeOnly ? s.strokeAlpha : s.fillAlpha) * s.groupAlpha;
    const invisible = (s.mode & 3) === 3 || alpha <= 0 || !color;
    if (broken && s.tag.visible && !invisible) this.unreadable.set(font, (this.unreadable.get(font) ?? 0) + broken);

    let inner;
    if (type3) {
      font.drawings = true;
      const shapes = [];
      if (!invisible) {
        for (const { glyph, x } of letters) {
          const list = source.charProcOperatorList?.get(glyph.operatorListId);
          if (!list) continue;
          // Type 3 glyphs are little drawings; they are not turned upside down like letters.
          const place = multiply(multiply(matrix, [1, 0, 0, -1, x, 0]), multiply([size / font.em, 0, 0, size / font.em, 0, 0], source.fontMatrix));
          const { marks } = this;
          this.marks = [];
          await this.walk(list, { ...s, m: place, base: place, rect: everywhere, shapes: [], mask: null, groups: [], blend: "source-over", mode: 0 }, shapes);
          this.marks = marks;
        }
      }
      inner = shapes.map(shape => shape.svg).join("") + this.textSvg({ font, size, matrix, vertical, letters }, ' fill-opacity="0"');
    } else {
      if (!invisible) font.drawn = true;
      let attributes = "";
      const local = textPlace(matrix).local;
      if (invisible) attributes = ' fill-opacity="0"';
      else {
        const fill = strokeOnly ? "none" : await this.paint(s, s.fill?.kind === "mesh" ? this.plainColor(s.fill) : s.fill, local);
        if (fill !== "#000000") attributes += ` fill="${fill}"`;
        if (s.fillAlpha < 1 && !strokeOnly) attributes += ` fill-opacity="${round(s.fillAlpha, 3)}"`;
        if ((s.mode & 3) === 1 || (s.mode & 3) === 2) {
          const stroke = await this.paint(s, s.stroke, local);
          attributes += ` stroke="${stroke}" stroke-width="${round(Math.max(s.lineWidth * scaleOf(s.m), 0.1), 3)}"`;
          if (s.strokeAlpha < 1) attributes += ` stroke-opacity="${round(s.strokeAlpha, 3)}"`;
        }
      }
      inner = this.textSvg({ font, size, matrix, vertical, letters }, attributes);
    }
    const angle = round(Math.atan2(matrix[1], matrix[0]) * 180 / Math.PI + (vertical ? 90 : 0), 1);
    const slant = Math.abs(matrix[0] * matrix[2] + matrix[1] * matrix[3]) / (Math.hypot(matrix[0], matrix[1]) * down || 1);
    const [startX, startY] = apply(matrix, vertical ? 0 : first.x, vertical ? first.x : 0);
    if (text.trim()) {
      // Outlined letters in their own colour are how programs fake a bold font.
      const thick = (s.mode & 3) === 2 && s.lineWidth * scaleOf(s.m) > shown * 0.015;
      this.emit(s, sink, {
        type: "text", text, box: null, base: round(startY), size: round(shown), angle, font: font.id,
        bold: font.bold || thick, italic: font.italic || (slant > 0.15 && slant < 0.5), mono: font.mono, color: color ?? "#000000",
        invisible, chars, start: [round(startX), round(startY)],
      }, box, inner);
    }
    if (s.mode < 4) return null;
    font.drawn = true;
    return { inner: this.textSvg({ font, size, matrix, vertical, letters }, ""), box: grow(box, shown * 0.3) };
  }

  // The value of a form field. Many programs only store it and leave the drawing to the viewer.
  drawField({ subtype, id, rect, hidden, fieldType, fieldValue, password, checkBox, radioButton, options, multiLine, textAlignment, defaultAppearanceData: look }) {
    if (subtype !== "Widget" || hidden || !rect || this.shownFields.has(id)) return;
    const values = [fieldValue].flat().filter(value => typeof value === "string" && value.trim());
    if (!values.length || (fieldType === "Btn" && (values[0] === "Off" || !(checkBox || radioButton)))) return;
    const box = boxOf(rect, this.transform);
    const [width, height] = [box[2] - box[0], box[3] - box[1]];
    const state = this.start(identity);
    // A radio button without a drawing does not say which of its buttons is the chosen one.
    if (password || radioButton || !/^(Tx|Ch|Btn)$/.test(fieldType) || width < 2 || height < 2 || isEmpty(intersect(box, state.rect))) {
      return this.warn("form", password ? "password" : radioButton ? "radio button" : "field");
    }
    const shown = checkBox ? ["✓"] : fieldType === "Ch"
      ? values.map(value => options?.find(({ exportValue }) => exportValue === value)?.displayValue ?? value) : values[0].split(/\r\n?|\n/);
    const { fonts } = this.book;
    if (!fonts.has("form")) fonts.set("form", Object.assign(new BookFont(`t${fonts.size + 1}`, { name: "Helvetica", missingFile: true }), { em: 1, shapes: null }));
    const font = fonts.get("form");
    const lines = shown.map(line => readableText([...line].filter(letter => letter >= " ").join(""))?.trim()).filter(Boolean);
    let size = checkBox ? Math.min(width, height) * 0.9 : look?.fontSize || Math.min(12, height * 0.7 / (multiLine ? 1 : Math.max(1, lines.length)));
    const wide = text => [...text].reduce((sum, letter) => sum + letterWidth(letter), 0);
    if (!checkBox && !multiLine) size = Math.min(size, Math.max(4, (width - 4) / Math.max(...lines.map(wide), 0.1)));
    const rows = multiLine ? lines.flatMap(line => wrapLine(line, (width - 4) / size, wide)) : lines;
    const color = look?.fontColor?.length === 3 ? `#${[...look.fontColor].map(value => value.toString(16).padStart(2, "0")).join("")}` : "#000000";
    let base = multiLine || rows.length > 1 ? box[1] + 2 + size * 0.8 : (box[1] + box[3]) / 2 + size * 0.35;
    for (const text of rows) {
      const length = wide(text) * size;
      const x = checkBox || textAlignment === 1 ? (box[0] + box[2] - length) / 2 : textAlignment === 2 ? box[2] - 2 - length : box[0] + 2;
      this.emit(state, this.items, {
        type: "text", text, box: null, base: round(base), size: round(size), angle: 0, font: font.id, bold: false, italic: false, mono: false, color, invisible: false, start: [round(x), round(base)],
      }, [x, base - size * 0.75, x + length, base + size * 0.22], `<text x="${round(x)}" y="${round(base)}" class="f-${font.id}" font-size="${round(size, 3)}"${color === "#000000" ? "" : ` fill="${color}"`}>${escapeText(text)}</text>`);
      base += size * 1.15;
    }
  }

  textSvg({ font, size, matrix, vertical, letters }, attributes) {
    const { upright, scale, local } = textPlace(matrix);
    const placeX = value => round(upright ? matrix[4] + value * scale : value * scale);
    const placeY = value => round(upright ? matrix[5] + value * scale : value * scale);
    const parts = [];
    let plain = null;
    let blank = true;
    for (const { glyph, text, x, dx, dy } of letters) {
      const isBlank = text !== null && !text.trim();
      // Several spaces in a row would be one for the reader and shift the places after them.
      if (isBlank && blank) continue;
      blank = isBlank;
      const { text: written, feature } = isBlank ? { text: " ", feature: null } : font.encode(font.shapes?.get(glyph.operatorListId) ?? glyph.fontChar, text);
      if (!written) continue;
      const hidden = !isBlank && !font.missing && !font.shapes && glyph.isInFont === false;
      const place = { x: placeX(vertical ? dx : x), y: vertical ? placeY(x + dy) : null };
      const own = feature || hidden || written.length > 1 || /^\p{M}/u.test(written);
      if (own) {
        parts.push({ text: written, xs: [place.x], ys: [place.y], feature, hidden, mark: /^\p{M}/u.test(written) });
        plain = null;
      } else {
        if (!plain) parts.push(plain = { text: "", xs: [], ys: [] });
        plain.text += written;
        plain.xs.push(place.x);
        plain.ys.push(place.y);
      }
    }
    if (!parts.length) return "";
    const common = `class="f-${font.id}" font-size="${round(size * scale, 3)}"${upright ? "" : ` transform="${matrixText(local)}"`}${attributes}`;
    const baseline = vertical ? "" : ` y="${placeY(0)}"`;
    const places = part => `x="${part.xs.join(" ")}"${vertical ? ` y="${part.ys.join(" ")}"` : ""}`;
    // A mark over a letter is moved by the reader unless it stands in a text of its own.
    const groups = [];
    for (const part of parts) {
      if (part.mark || groups.at(-1)?.at(-1).mark || !groups.length) groups.push([part]);
      else groups.at(-1).push(part);
    }
    return groups.map(group => {
      if (group.length === 1 && !group[0].feature && !group[0].hidden) return `<text ${places(group[0])}${baseline} ${common}>${escapeText(group[0].text)}</text>`;
      return `<text${baseline} ${common}>${group.map(part => `<tspan ${places(part)}${part.feature ? ` style="font-feature-settings:'${part.feature}'"` : ""}${part.hidden ? ' fill-opacity="0"' : ""}>${escapeText(part.text)}</tspan>`).join("")}</text>`;
    }).join("");
  }
}

// Adds a string to a line when it goes on in the same way; says whether it did.
function joinLines(line, next) {
  const [a, b] = [line.s, next.s];
  if (line.vertical || next.vertical || line.font !== next.font || line.size !== next.size || line.charSpace !== next.charSpace) return false;
  const alike = ["fill", "stroke", "fillAlpha", "strokeAlpha", "groupAlpha", "lineWidth", "mode", "blend", "mask", "groups", "shapes"];
  if (a.tag.visible !== b.tag.visible || a.tag.mark !== b.tag.mark) return false;
  if (alike.some(key => a[key] !== b[key]) || String(a.rect) !== String(b.rect) || (a.fill?.kind && String(a.base) !== String(b.base))) return false;
  if ([0, 1, 2, 3].some(index => Math.abs(line.matrix[index] - next.matrix[index]) > 1e-4 * Math.abs(line.matrix[0] || line.matrix[1]))) return false;
  const [x, y] = apply(invert(line.matrix), next.matrix[4], next.matrix[5]);
  const last = line.letters.at(-1);
  const gap = (x + next.letters[0].x - last.x - last.width) / line.size;
  if (Math.abs(y) > 0.01 * line.size || gap > partGap || gap < -0.3) return false;
  for (const letter of next.letters) line.letters.push({ ...letter, x: letter.x + x });
  return true;
}

// About the widths of Helvetica, for text the PDF itself does not place.
function letterWidth(letter) {
  if (/[iıljtfrI.,:;!'()\s|]/.test(letter)) return 0.28;
  if (/[mwMW@%]/.test(letter)) return 0.85;
  return /\p{Lu}/u.test(letter) ? 0.69 : 0.55;
}

function wrapLine(line, width, measure) {
  const rows = [""];
  for (const word of line.split(/\s+/)) {
    const longer = rows.at(-1) ? `${rows.at(-1)} ${word}` : word;
    if (rows.at(-1) && measure(longer) > width) rows.push(word);
    else rows[rows.length - 1] = longer;
  }
  return rows;
}

// Level text gets its place on the page; anything else needs a matrix.
function textPlace(m) {
  const scale = Math.hypot(m[2], m[3]) || 1;
  const upright = m[0] > 0 && Math.abs(m[1]) + Math.abs(m[2]) < 1e-3 * scale && Math.abs(m[0] - m[3]) < 2e-3 * scale;
  const local = upright ? identity : [m[0] / scale, m[1] / scale, m[2] / scale, m[3] / scale, m[4], m[5]];
  return { upright, scale, local };
}

// Adds the spaces that are only gaps and cuts the text where a gap is too wide for a space.
function splitLetters(all, size, charSpace) {
  // Chrome paints a soft hyphen as a space without moving the pen. It separates nothing.
  const letters = all.filter(({ text, x, width }, index) => text === null || text.trim() || width <= 0
    || index + 1 === all.length || all[index + 1].x - x > width * 0.4);
  const gaps = letters.slice(1).map((letter, index) => (letter.x - letters[index].x - letters[index].width) / size);
  const onlyLetters = letters.every(({ text }) => text && /^\p{L}+$/u.test(text));
  // Widely set words have a gap after every letter; only the wider ones are spaces.
  let tracking = Math.max(0, charSpace);
  if (gaps.length >= 5 && onlyLetters) tracking = Math.max(tracking, Math.min(...gaps));
  if (tracking < 0.03) tracking = 0;
  const limit = tracking + Math.max(spaceGap, tracking * 0.4);
  const parts = [[]];
  for (const [index, letter] of letters.entries()) {
    const gap = index ? gaps[index - 1] : 0;
    const part = parts.at(-1);
    const isBlank = letter.text !== null && !letter.text.trim();
    const before = part.at(-1);
    if (index && (gap > partGap + tracking || gap < -1.2)) parts.push([letter]);
    else {
      if (before && gap > limit && !isBlank && (before.text === null || /\S$/.test(before.text))) {
        part.push({ glyph: { fontChar: " " }, text: " ", x: before.x + before.width, width: gap * size });
      }
      part.push(letter);
    }
  }
  return parts.map(part => {
    let from = 0;
    while (from < part.length && part[from].text !== null && !part[from].text.trim()) from += 1;
    return part.slice(from);
  }).filter(part => part.length);
}

// Accents some TeX fonts paint as a glyph of their own, over the letter that follows.
const accents = {
  "˘": "\u0306", "¨": "\u0308", "´": "\u0301", "`": "\u0300", "ˆ": "\u0302", "^": "\u0302", "˜": "\u0303", "~": "\u0303",
  "¸": "\u0327", "˙": "\u0307", "ˇ": "\u030c", "˝": "\u030b", "˚": "\u030a", "¯": "\u0304", "˛": "\u0328",
};

function joinAccents(letters, size) {
  const result = [];
  for (let index = 0; index < letters.length; index += 1) {
    const [letter, next] = [letters[index], letters[index + 1]];
    const mark = accents[letter.text];
    const middle = next && next.x + next.width / 2 - letter.x - letter.width / 2;
    if (mark && next?.text && /^\p{L}/u.test(next.text) && Math.abs(middle) < size * 0.25) {
      const base = next.text[0].replace("ı", "i").replace("ȷ", "j");
      result.push({ ...next, text: `${(base + mark).normalize("NFC")}${next.text.slice(1)}` });
      index += 1;
    } else if (mark && result.length && /\p{L}$/u.test(result.at(-1).text ?? "")
      && Math.abs(result.at(-1).x + result.at(-1).width / 2 - letter.x - letter.width / 2) < size * 0.2) {
      const base = result.pop();
      result.push({ ...base, text: (base.text + mark).normalize("NFC") });
    } else result.push(letter);
  }
  return result;
}

// --- Links, contents and structure ---

async function resolveTarget(pdf, destination, cache) {
  const target = typeof destination === "string" ? await pdf.getDestination(destination).catch(() => null) : destination;
  if (!Array.isArray(target)) return null;
  const [reference, kind, ...values] = target;
  let page = null;
  if (Number.isInteger(reference)) page = reference + 1;
  else if (reference && typeof reference === "object") {
    const key = `${reference.num} ${reference.gen}`;
    if (!cache.has(key)) cache.set(key, await pdf.getPageIndex(reference).then(index => index + 1, () => null));
    page = cache.get(key);
  }
  if (!page || page > pdf.numPages) return null;
  const name = kind?.name;
  const place = name === "XYZ" ? [values[0], values[1]] : name === "FitH" || name === "FitBH" ? [null, values[0]] : name === "FitR" ? [values[0], values[3]] : [null, null];
  return { page, place };
}

const targetY = (transforms, target) => {
  const [x, y] = target.place;
  const m = transforms[target.page - 1];
  return typeof y === "number" && m ? round(apply(m, typeof x === "number" ? x : 0, y)[1]) : null;
};

async function readOutline(pdf, transforms, cache) {
  const result = [];
  const visit = async (entries, level) => {
    let first = null;
    for (const entry of entries ?? []) {
      const title = (entry.title ?? "").replace(/[\s\u0000-\u001f]+/g, " ").trim();
      const target = await resolveTarget(pdf, entry.dest, cache);
      const place = target && { page: target.page, y: targetY(transforms, target) };
      const row = { title, level, page: place?.page ?? null, y: place?.y ?? null };
      if (title) result.push(row);
      const below = await visit(entry.items, title ? level + 1 : level);
      // An entry without a target of its own opens what follows below it.
      if (!row.page && below) [row.page, row.y] = [below.page, below.y];
      first ??= row.page ? { page: row.page, y: row.y } : below;
    }
    return first;
  };
  await visit(await pdf.getOutline().catch(() => null), 1);
  return result.filter(row => row.page);
}

function readStructure(node, marks) {
  if (!node) return null;
  const result = { role: node.role ?? "", children: [] };
  if (node.alt) result.alt = node.alt;
  for (const key of ["colSpan", "rowSpan", "scope", "lang"]) if (node[key] !== undefined) result[key] = node[key];
  for (const child of node.children ?? []) {
    if (child.type === "content") {
      if (child.id) result.children.push({ id: marks(child.id) });
    } else if (!child.type) result.children.push(readStructure(child, marks));
  }
  return result;
}

function hasContent(node) {
  return node.id || node.children?.some(hasContent);
}

const cleanUrl = url => (/^(https?:|mailto:)/i.test(url ?? "") ? url : null);

// `pdf` is a document of pdf.js opened with `extractOptions`, `OPS` its table of instructions.
export async function extractPdf(pdf, { OPS, progress = () => {}, signal = null, limit } = {}) {
  const book = new Extractor(pdf, OPS, { progress, signal, limit });
  const pages = [];
  const transforms = [];
  const links = [];
  const targets = new Map();
  let readable = 0;
  let failure = null;
  for (let number = 1; number <= pdf.numPages; number += 1) {
    await book.pause();
    let page;
    try {
      page = await pdf.getPage(number);
    } catch (error) {
      // One damaged page does not cost the book, but it is reported.
      failure = error;
      book.warn("page", number, String(error?.message || error?.name || error));
      transforms.push(null);
      pages.push({ number, width: pages.at(-1)?.width ?? 595, height: pages.at(-1)?.height ?? 842, items: [], defs: new Map(), links: [], structure: null });
      progress(number, pdf.numPages);
      continue;
    }
    readable += 1;
    const walker = new PageWalker(book, page, number);
    transforms.push(walker.transform);
    let items = [];
    try {
      items = await walker.run();
    } catch (error) {
      if (signal?.aborted || error instanceof SizeError) throw error;
      items = walker.items;
      book.warn("page", number, String(error?.message ?? error));
    }
    const [annotations, tree] = await Promise.all([
      page.getAnnotations().catch(() => []), page.getStructTree().catch(() => null),
    ]);
    for (const annotation of annotations) walker.drawField(annotation);
    const known = new Set(items.map(item => item.mark));
    // Content inside a form carries the number of the form instead of the page.
    const structure = readStructure(tree, id => (known.has(id) ? id : `${walker.prefix}${/_mc\d+$/.exec(id)?.[0] ?? ""}`));
    const result = {
      number, width: walker.width, height: walker.height, items, defs: walker.defs, links: [],
      structure: structure && hasContent(structure) ? structure : null,
    };
    for (const annotation of annotations) {
      if (annotation.subtype !== "Link" || !annotation.rect) continue;
      const box = intersect(boxOf(annotation.rect, walker.transform), [0, 0, walker.width, walker.height]).map(value => round(value));
      const url = cleanUrl(annotation.url ?? annotation.unsafeUrl);
      if (isEmpty(box) || (!url && !annotation.dest)) continue;
      const link = { box, url, page: null, y: null };
      result.links.push(link);
      if (!url) links.push({ link, page: result, target: await resolveTarget(pdf, annotation.dest, targets) });
    }
    pages.push(result);
    page.cleanup();
    progress(number, pdf.numPages);
  }
  if (!readable) throw failure ?? new Error("The PDF has no pages.");
  for (const { link, page, target } of links) {
    if (target) Object.assign(link, { page: target.page, y: targetY(transforms, target) });
    else page.links.splice(page.links.indexOf(link), 1);
  }

  const { info, metadata } = await pdf.getMetadata().catch(() => ({ info: {}, metadata: null }));
  const field = (value, name) => {
    const other = metadata?.get?.(name);
    const text = String(value || (Array.isArray(other) ? other.join(", ") : other) || "").replace(/[\s\u0000-\u001f]+/g, " ").trim();
    return text || null;
  };
  const fonts = new Map();
  for (const font of book.fonts.values()) {
    let data = null;
    try {
      data = font.finish();
    } catch (error) {
      book.warn("font", null, `${font.name}: ${error.message}`);
    }
    fonts.set(font.id, { name: font.name, data, bold: font.bold, italic: font.italic, mono: font.mono, serif: font.serif, ...(font.drawings ? { drawings: true } : {}) });
    await book.pause();
  }
  const title = field(info?.Title, "dc:title");
  return {
    title: /^untitled$/i.test(title ?? "") ? null : title,
    author: field(info?.Author, "dc:creator"),
    language: /^[a-z]{2,3}(?=$|[-_])/i.exec(info?.Language ?? "")?.[0].toLowerCase() ?? null,
    outline: await readOutline(pdf, transforms, targets),
    fonts, images: book.images, pages, warnings: [...book.warnings.values()],
  };
}
