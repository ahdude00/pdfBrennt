// Sorts what is painted besides text: pictures, drawings, table lines, frames, bullets, rules, decoration.
import { findGrids } from "./grid.js";
import { describe, textOf } from "./segments.js";
import { readLines, readShapes, thinLimit } from "./shapes.js";
import { markStrokes } from "./strokes.js";
import { captionStart } from "./text.js";
import { centerY, groupBoxes, height, holds, near, overlapX, overlapY, unionAll, width } from "./util.js";

const area = box => Math.max(0, width(box)) * Math.max(0, height(box));

function isPageBackground(item, page) {
  const share = area(item.box) / (page.width * page.height);
  return share > 0.82 || (width(item.box) > page.width * 0.93 && height(item.box) > page.height * 0.8);
}

const isWhite = color => /^(#fff|#ffffff|white|rgb\(255, ?255, ?255\))$/i.test(color || "");

// A line drawn under, through or over the words of one line of text.
function decoratesText(line, segments) {
  return segments.some(segment => line.box[0] >= segment.box[0] - segment.size && line.box[2] <= segment.box[2] + segment.size &&
    overlapX(line.box, segment.box) > width(line.box) * 0.8 &&
    centerY(line.box) > segment.base - segment.size * 0.75 && centerY(line.box) < segment.base + segment.size * 0.34);
}

// TeX draws the low line in names such as x86_64 as a small rule between the letters.
function fillsGap(rule, segments) {
  const { box } = rule;
  for (const segment of segments) {
    if (box[1] < segment.base - segment.size * 0.12 || box[3] > segment.base + segment.size * 0.35) continue;
    if (box[0] < segment.box[0] || box[2] > segment.box[2]) continue;
    const at = segment.items.findIndex(item => item.box[0] >= box[2] - 0.5);
    const [before, after] = [segment.items[at - 1], segment.items[at]];
    if (!before || before.box[2] > box[0] + 0.5 || after.box[0] - before.box[2] > width(box) + segment.size * 0.3) continue;
    if (!/[\p{L}\p{N}]$/u.test(before.text) || !/^[\p{L}\p{N}]/u.test(after.text)) continue;
    segment.items.splice(at, 0, { ...before, text: "_", whole: before.whole || before, chars: null, box: [before.box[2], before.box[1], after.box[0], before.box[3]] });
    segment.text = undefined;
    return true;
  }
  return false;
}

// A coloured strip behind the words of one line, such as a marker pen.
function highlightsText(item, segments, size) {
  if (!item.fill || height(item.box) > size * 2.2) return false;
  const inside = segments.filter(segment => holds(item.box, segment.box, 0) || overlapX(item.box, segment.box) > width(item.box) * 0.7 && overlapY(item.box, segment.box) > height(segment.box) * 0.6);
  return inside.length > 0 && Math.abs(inside[0].box[3] - inside[0].box[1] - height(item.box)) < size * 0.75 &&
    unionAll(inside.map(segment => segment.box))[2] >= item.box[2] - size && unionAll(inside.map(segment => segment.box))[0] <= item.box[0] + size;
}

const holdsLetters = (box, segments) => segments.some(({ base, size, items }) => base > box[1] && base - size * 0.5 < box[3] && base < box[3] + size * 0.2 &&
  items.some(item => (item.chars || []).some((x, index) => item.text[index].trim() && x > box[0] && x < box[2] - size * 0.2)));

// Whether the text in an area reads like running text and not like labels.
export function isRunningText(segments, box) {
  const wide = segments.filter(segment => width(segment.box) > width(box) * 0.55 && textOf(segment).split(" ").length > 4);
  return wide.length >= 3 && wide.length >= segments.length * 0.5;
}

// Whether all lines of a cluster run along its outline, or around the text in it.
function isFrame(items, box, segments) {
  if (items.some(item => item.type === "image")) return false;
  const slack = Math.max(6, Math.min(width(box), height(box)) * 0.04);
  const atEdge = part => part[0] > box[2] - slack || part[2] < box[0] + slack || part[1] > box[3] - slack || part[3] < box[1] + slack;
  // A box can be painted line by line, as strips over its whole width.
  const strips = items.every(item => !readLines(item).other && (width(item.box) > width(box) * 0.95 || atEdge(item.box)));
  if (strips) return true;
  return items.every(item => {
    if (atEdge(item.box) || isWhite(item.fill)) return true;
    const lines = readLines(item);
    const covers = area(item.box) > area(box) * 0.8;
    if (covers && !lines.other) return lines.level.length + lines.upright.length <= 8;
    return covers && segments.length > 0 && items.length <= 3;
  });
}

function toRule(item) {
  const [w, h] = [width(item.box), height(item.box)];
  if (h <= thinLimit && w > h * 3) return "level";
  if (w <= thinLimit && h > w * 3) return "upright";
  return null;
}

const mayBeStroke = item => !isWhite(item.fill || item.stroke) && (toRule(item) === "level" || (item.stroke && !item.fill));

export function sortGraphics(page, segments, size) {
  const result = { figures: [], grids: [], rules: [], frames: [], bullets: [], unclear: 0, unsureStrokes: 0 };
  const graphics = page.items.filter(item => item.type !== "text" && item.box[2] > 0 && item.box[3] > 0 && item.box[0] < page.width && item.box[1] < page.height);
  const parts = [];
  const quiet = [];
  const letters = segments.flatMap(segment => segment.items);
  const uprights = graphics.filter(item => item.type === "path" && !isPageBackground(item, page)).flatMap(item => readLines(item).upright);
  for (const item of graphics) {
    if (item.type === "path") {
      if (!item.fill && !item.stroke) continue;
      if (isPageBackground(item, page)) continue;
      if (isWhite(item.fill) && !item.stroke) {
        quiet.push(item);
        continue;
      }
      if (toRule(item) === "level" && width(item.box) < size * 0.8 && fillsGap(item, segments)) continue;
      const stroke = mayBeStroke(item) ? markStrokes(item, letters, uprights, size) : null;
      if (stroke === "unsure") result.unsureStrokes += 1;
      if (stroke || (toRule(item) === "level" && decoratesText(item, segments))) {
        quiet.push(item);
        continue;
      }
    } else if (width(item.box) < 1.5 || height(item.box) < 1.5) {
      quiet.push(item);
      continue;
    }
    parts.push(item);
  }
  const clusters = groupBoxes(parts.map(item => item.box), size * 0.3).map(indexes => {
    const items = indexes.sort((a, b) => a - b).map(index => parts[index]);
    return { items, box: unionAll(items.map(item => item.box)) };
  });
  const drawings = [];
  // A coloured panel with text and pictures on it, such as the banner of a chapter title, is
  // only a background: its pictures count on their own.
  for (const cluster of [...clusters]) {
    const { items, box } = cluster;
    const pictures = items.filter(item => item.type === "image");
    const panels = items.filter(item => item.type === "path");
    if (!pictures.length || !panels.length || !panels.every(item => !readLines(item).other && readLines(item).rectangles.length <= 1)) continue;
    if (!panels.some(item => item.fill && area(item.box) > area(box) * 0.8)) continue;
    const beside = segments.filter(segment => holds(box, segment.box) && !pictures.some(item => holds(item.box, segment.box)));
    if (!beside.length) continue;
    clusters.splice(clusters.indexOf(cluster), 1, ...pictures.map(item => ({ items: [item], box: item.box })));
  }
  // Pictures that only stand close to each other stay apart, unless they are the strips of one.
  for (const cluster of [...clusters]) {
    if (cluster.items.length < 2 || cluster.items.some(item => item.type !== "image")) continue;
    const parts = cluster.items.map(item => ({ items: [item], box: item.box }));
    for (let first = 0; first < parts.length; first += 1) {
      for (let second = first + 1; second < parts.length; second += 1) {
        const [a, b] = [parts[first], parts[second]];
        const shared = Math.max(0, overlapX(a.box, b.box)) * Math.max(0, overlapY(a.box, b.box));
        if (shared < Math.min(area(a.box), area(b.box)) * 0.05 && !stripes(a, b)) continue;
        parts[first] = { items: [...a.items, ...b.items], box: unionAll([a.box, b.box]) };
        parts.splice(second, 1);
        second = first;
      }
    }
    if (parts.length > 1) clusters.splice(clusters.indexOf(cluster), 1, ...parts);
  }
  const inside = box => segments.filter(segment => !segment.used && holds(box, segment.box));
  for (const cluster of clusters) {
    const { items, box } = cluster;
    const [w, h] = [width(box), height(box)];
    const only = items.length === 1 ? items[0] : null;
    if (items.every(item => item.type === "path")) {
      if (h <= thinLimit * 1.6 && w > h * 3) {
        result.rules.push({ box, items, direction: "level" });
        continue;
      }
      if (w <= thinLimit * 1.6 && h > w * 3) {
        result.rules.push({ box, items, direction: "upright" });
        continue;
      }
      const words = inside(box);
      if (w < size * 0.95 && h < size * 0.95 && !words.length) {
        // A small sign in the middle of a line that is more than a dot is a picture.
        const beside = segments.some(segment => segment.base > box[1] && segment.base - segment.size * 0.4 < box[3] && segment.box[0] < box[0] && box[0] - segment.box[2] < size * 0.8);
        if (!beside || items.length < 2 || Math.max(w, h) < size * 0.6) {
          result.bullets.push({ box, items });
          continue;
        }
      }
      if (only && highlightsText(only, segments, size)) continue;
      const lines = items.map(readLines).reduce((all, next) => ({ level: all.level.concat(next.level), upright: all.upright.concat(next.upright),
        rectangles: all.rectangles.concat(next.rectangles), other: all.other + next.other }), { level: [], upright: [], rectangles: [], other: 0 });
      const strokes = lines.level.length + lines.upright.length;
      if (words.length && lines.other <= strokes * 0.05 + 8) {
        const grids = findGrids(lines, words, size);
        const cells = grids?.flatMap(grid => grid.cells) || [];
        const filled = cells.filter(cell => cell.segments.length).length;
        if (filled >= 2 && filled >= cells.length * 0.25) {
          words.forEach(segment => { segment.used = "table"; });
          for (const grid of grids) result.grids.push({ grid, items, box: grids.length > 1 ? [grid.xs[0], grid.ys[0], grid.xs.at(-1), grid.ys.at(-1)] : box });
          continue;
        }
        // Long lines both ways and yet no clear cells: it is no table, and the report says so.
        const long = (list, length) => list.filter(line => line.painted && line.to - line.from > length * 0.8).length;
        if (!lines.other && words.length > 3 && long(lines.level, w) > 2 && long(lines.upright, h) > 2) result.unclear += 1;
      }
      // A key or a button painted around a word of a sentence: the word stays in its line.
      const inLine = words.length > 0 && h < size * 2.4 && segments.some(other => !words.includes(other) && !other.used && words.some(word => Math.abs(word.base - other.base) < size * 0.15 &&
        Math.max(other.box[0] - box[2], box[0] - other.box[2]) < size) && width(other.box) > size * 3);
      // The same around a few letters in the middle of a line.
      if (!words.length && h < size * 2.4 && w < size * 14 && holdsLetters(box, segments)) continue;
      if (isFrame(items, box, words) || inLine) {
        if (words.length) {
          result.frames.push({ box, items, segments: words });
          continue;
        }
      }
      if (!words.length && items.length <= 2 && items.every(item => { const read = readLines(item); return !read.other && read.rectangles.length <= 1; }) &&
        (h < size * 0.9 || w < size * 0.9)) continue;
    }
    drawings.push(cluster);
  }
  growDrawings(drawings, segments, size, page);
  for (const drawing of drawings) {
    // White areas hide things in a drawing, so they come along in their old place.
    const members = new Set(drawing.items);
    for (const item of quiet) if (holds(drawing.box, item.box, 0) && area(item.box) <= area(drawing.box) * 1.1) members.add(item);
    drawing.items = graphics.filter(item => members.has(item));
    result.figures.push(drawing);
  }
  return result;
}

const flowing = (segment, segments, size) => segments.some(other => other !== segment && !other.used &&
  Math.abs(other.size - segment.size) < size * 0.1 && Math.abs(other.base - segment.base) < segment.size * 2 && Math.abs(other.base - segment.base) > segment.size * 0.8 &&
  overlapX(other.box, segment.box) > Math.min(width(other.box), width(segment.box)) * 0.7 && width(other.box) > size * 14);

// Adds the labels in and around a drawing and joins drawings that belong together.
function growDrawings(drawings, segments, size, page) {
  const isPicture = drawing => drawing.items.length === 1 && drawing.items[0].type === "image";
  for (const drawing of drawings) drawing.segments = [];
  const take = (drawing, segment) => {
    segment.used = "drawing";
    drawing.segments.push(segment);
    drawing.box = unionAll([drawing.box, segment.box]);
  };
  for (const drawing of [...drawings]) {
    const words = segments.filter(segment => !segment.used && holds(drawing.box, segment.box, 0));
    if (!words.length) continue;
    if (isRunningText(words, drawing.box) || (isPicture(drawing) && area(drawing.box) > page.width * page.height * 0.6)) {
      // Text that runs over a picture or an ornament is read as text.
      drawing.behindText = true;
      if (!drawing.items.some(item => item.type === "image")) drawings.splice(drawings.indexOf(drawing), 1);
      continue;
    }
    for (const segment of words) take(drawing, segment);
  }
  for (let round = 0; round < 6; round += 1) {
    let changed = false;
    for (const drawing of drawings) {
      if (drawing.behindText || (isPicture(drawing) && !drawing.segments.length)) continue;
      // A small sign between the words of a line has no labels.
      if (height(drawing.box) < size * 2 && !drawing.segments.length) continue;
      for (const segment of segments) {
        if (segment.used || !near(drawing.box, segment.box, size * (segment.size < size * 0.85 ? 1.8 : 0.9), size * 0.75)) continue;
        const text = textOf(segment);
        if (captionStart.test(text) || width(segment.box) > Math.max(size * 12, width(drawing.box) * 0.5)) continue;
        if (segment.size > size * 1.15 || (segment.size > size * 0.97 && !describe(segment).mono && flowing(segment, segments, size))) continue;
        // Beside a drawing only short labels belong to it, not the start of a line of text.
        const besideOnly = overlapY(drawing.box, segment.box) > height(segment.box) * 0.5;
        if (!besideOnly && overlapX(drawing.box, segment.box) < width(segment.box) * 0.5) continue;
        if (segments.some(other => !other.used && other !== segment && Math.abs(other.base - segment.base) < 1 && Math.abs(other.box[0] - segment.box[2]) < size * 1.6 && width(other.box) > size * 8)) continue;
        if (flowing(segment, segments, size)) continue;
        take(drawing, segment);
        changed = true;
      }
    }
    // Parts of one drawing lie close to each other with nothing but labels between them.
    for (let first = 0; first < drawings.length; first += 1) {
      for (let second = first + 1; second < drawings.length; second += 1) {
        const [a, b] = [drawings[first], drawings[second]];
        if (a.behindText || b.behindText) continue;
        const pictures = Number(isPicture(a)) + Number(isPicture(b));
        const reach = pictures ? 0.5 : size * 1.6;
        if (!near(a.box, b.box, reach)) continue;
        if (pictures && !(overlapX(a.box, b.box) > 1 && overlapY(a.box, b.box) > 1) && !stripes(a, b)) continue;
        const joined = unionAll([a.box, b.box]);
        if (segments.some(segment => !segment.used && holds(joined, segment.box, 0) && (captionStart.test(textOf(segment)) || width(segment.box) > size * 12))) continue;
        a.items = [...a.items, ...b.items];
        a.segments = [...a.segments, ...b.segments];
        a.box = joined;
        for (const segment of segments) if (!segment.used && holds(joined, segment.box, 0)) take(a, segment);
        drawings.splice(second, 1);
        second -= 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

// One picture that was cut into strips or tiles.
function stripes(a, b) {
  const sameColumn = Math.abs(a.box[0] - b.box[0]) < 1 && Math.abs(a.box[2] - b.box[2]) < 1;
  const sameRow = Math.abs(a.box[1] - b.box[1]) < 1 && Math.abs(a.box[3] - b.box[3]) < 1;
  return (sameColumn && Math.abs(overlapY(a.box, b.box)) < 0.6) || (sameRow && Math.abs(overlapX(a.box, b.box)) < 0.6);
}


// Which edges of a drawing cut through its parts: the clip ends there and the outline goes on.
function cutEdges({ box, items }, size) {
  const edges = new Set();
  for (const item of items) {
    if (item.type !== "path") continue;
    const shapes = readShapes(item);
    if (!shapes?.length) continue;
    const whole = unionAll(shapes.map(shape => shape.box));
    [whole[0] - item.box[0], whole[1] - item.box[1], item.box[2] - whole[2], item.box[3] - whole[3]].forEach((beyond, side) => {
      if (beyond < -size && Math.abs(item.box[side] - box[side]) < 1.5) edges.add(side);
    });
  }
  return edges;
}

// A sheet of a spreadsheet is printed over several pages, and a chart on it goes on where the
// page ends. Returns the pages with such parts: both halves have to be there.
export function findCutDrawings(sheets) {
  const parts = sheets.flatMap(sheet => sheet.drawings.filter(drawing => drawing.items.length > 3 || width(drawing.box) > 20).map(({ box, items }) => ({ page: sheet.page.number, box, edges: cutEdges({ box, items }, 3) })));
  const pages = new Set();
  const same = (a, b, from, to) => Math.abs(a.box[from] - b.box[from]) < 4 || Math.abs(a.box[to] - b.box[to]) < 4;
  for (const first of parts) {
    for (const second of parts) {
      if (second.page <= first.page || second.page > first.page + 12) continue;
      if ((first.edges.has(2) && second.edges.has(0) && same(first, second, 1, 3)) || (first.edges.has(3) && second.edges.has(1) && same(first, second, 0, 2))) {
        pages.add(first.page);
        pages.add(second.page);
      }
    }
  }
  return [...pages].sort((a, b) => a - b);
}
