// Prepares one page: which text counts, which way it lies, and what the tags of the PDF say.
import { buildSegments, prepareText } from "./segments.js";
import { height, holds, Tally, width } from "./util.js";

const countLetters = items => items.reduce((sum, item) => sum + item.text.replace(/\s/g, "").length, 0);

// Pages that lie on their side are turned, so that the rest sees level lines.
function turnPage(page, angle) {
  const quarter = ((Math.round(angle / 90) % 4) + 4) % 4;
  const { width: w, height: h } = page;
  const maps = {
    1: { point: (x, y) => [y, w - x], matrix: `matrix(0 -1 1 0 0 ${w})` },
    2: { point: (x, y) => [w - x, h - y], matrix: `matrix(-1 0 0 -1 ${w} ${h})` },
    3: { point: (x, y) => [h - y, x], matrix: `matrix(0 1 -1 0 ${h} 0)` },
  };
  const { point, matrix } = maps[quarter];
  const turnBox = ([x0, y0, x1, y1]) => {
    const [a, b] = [point(x0, y0), point(x1, y1)];
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  };
  const items = page.items.map(item => {
    const box = turnBox(item.box);
    const turned = { ...item, whole: item, box };
    if (item.type !== "text") return Object.assign(turned, { lines: undefined, shapes: null });
    turned.angle = Math.round((item.angle - quarter * 90) * 10) / 10;
    turned.start = item.start ? point(...item.start) : null;
    turned.base = turned.start ? turned.start[1] : box[3] - height(box) * 0.22;
    return turned;
  });
  const links = page.links.map(link => ({ ...link, box: turnBox(link.box) }));
  return { page: { ...page, width: quarter === 2 ? w : h, height: quarter === 2 ? h : w, items, links }, matrix };
}

const isLevel = item => Math.abs(item.angle || 0) <= 6 || Math.abs(item.angle) >= 354;

export function prepareSheet(source) {
  const sheet = { source, page: source, turned: null, scanned: false, photos: [], uncertain: [], figures: [] };
  let texts = source.items.filter(item => item.type === "text" && item.text.trim());
  const total = countLetters(texts);
  const angles = new Tally();
  for (const item of texts) angles.add(Math.round((item.angle || 0) / 90) * 90 % 360, item.text.trim().length);
  const angle = angles.top() || 0;
  if (angle && angles.get(angle) >= angles.total() * 0.7) {
    const { page, matrix } = turnPage(source, angle);
    sheet.page = page;
    sheet.turned = matrix;
    texts = page.items.filter(item => item.type === "text" && item.text.trim());
  }
  const { page } = sheet;
  const area = page.width * page.height;
  const invisible = texts.filter(item => item.invisible);
  const share = countLetters(invisible) / Math.max(1, total);
  const large = page.items.filter(item => item.type === "image" && width(item.box) * height(item.box) > area * 0.45);
  const pictures = page.items.filter(item => item.type === "image");
  const covered = pictures.reduce((sum, item) => sum + width(item.box) * height(item.box), 0) > area * 0.6;
  if (invisible.length && share > 0.8 && (large.length || covered)) {
    // A scan with a text layer: the letters are in the photo, the invisible text says the same.
    sheet.scanned = true;
    sheet.photos = large.length ? large : pictures;
  } else if (invisible.length) {
    // Invisible copies of visible text would double the words.
    const visible = texts.filter(item => !item.invisible);
    texts = texts.filter(item => !item.invisible || !visible.some(other => holds(other.box, item.box, 2) || holds(item.box, other.box, 2)));
  }
  if (!total && (large.length || covered)) sheet.photoOnly = true;
  sheet.slanted = sheet.scanned ? [] : texts.filter(item => !isLevel(item));
  sheet.segments = buildSegments(prepareText(texts.filter(item => sheet.scanned || isLevel(item))), sheet.scanned);
  if (sheet.photos.length) sheet.page = { ...page, items: page.items.filter(item => !sheet.photos.includes(item)) };
  return sheet;
}

// Text that stands at an angle: labels of drawings, stamps in the margin.
export function slantedSegments(items) {
  const segments = [];
  for (const item of items) {
    const last = segments.at(-1);
    if (last && Math.abs(last.items[0].angle - item.angle) < 1 && Math.abs(last.size - item.size) < 0.5 &&
      item.box[0] < last.box[2] + item.size && item.box[2] > last.box[0] - item.size && item.box[1] < last.box[3] + item.size && item.box[3] > last.box[1] - item.size) {
      last.items.push(item);
      last.box = [Math.min(last.box[0], item.box[0]), Math.min(last.box[1], item.box[1]), Math.max(last.box[2], item.box[2]), Math.max(last.box[3], item.box[3])];
    } else segments.push({ items: [item], size: item.size, base: item.box[3], box: [...item.box], slanted: true });
  }
  for (const segment of segments) segment.text = segment.items.map(item => item.text).join(" ").replace(/\s+/g, " ").trim();
  return segments;
}

// --- Tags ---

const headingRole = /^H([1-6])$/;
const blockRoles = /^(P|H[1-6]?|Title|LI|LBody|Lbl|TD|TH|Caption|Note|FENote|BlockQuote|Quote|TOCI|Code|Formula|Figure|Aside)$/i;

// The tags as a map from the mark of an item to its place: { index, block, heading, role, alt }.
export function readTags(structure) {
  const places = new Map();
  let index = 0;
  const visit = (node, block, heading, table) => {
    const role = node.role || "";
    const level = headingRole.exec(role)?.[1];
    if (level) heading = Number(level);
    else if (/^(Title|H)$/.test(role)) heading = 1;
    if (blockRoles.test(role)) block = node;
    if (/^Table$/i.test(role)) table = node;
    for (const child of node.children || []) {
      if (child.id !== undefined && !child.children) {
        if (!places.has(child.id)) places.set(child.id, { index: index += 1, block, heading, table, role: block?.role || "", alt: node.alt || block?.alt || "" });
      } else visit(child, block, heading, table);
    }
  };
  if (structure) visit(structure, null, 0, null);
  return places;
}
