// Lines drawn through words or under them. The first changes what a text says, so it is looked
// at closely: the line has to begin and end with the letters it covers.
import { readLines } from "./shapes.js";
import { overlapX } from "./util.js";

// The places of the letters of a piece, without the spaces.
function letterPlaces(item) {
  if (!item.chars) return [{ from: item.box[0], to: item.box[2] }];
  const places = [];
  for (let index = 0; index < item.text.length; index += 1) {
    if (item.text[index].trim()) places.push({ from: item.chars[index], to: item.chars[index + 1] ?? item.box[2] });
  }
  return places;
}

// The bar of a fraction has other text close above or below that is no wider than the bar.
function isFractionBar(from, to, own, items) {
  return items.some(item => {
    const size = Math.max(item.size, own.size);
    const apart = Math.abs(item.base - own.base);
    return apart > size * 0.35 && apart < size * 1.12 && item.box[0] > from - size * 0.5 && item.box[2] < to + size * 0.5 && overlapX(item.box, [from, 0, to, 0]) > 0;
  });
}

function readStroke({ at, from, to }, thickness, items, uprights, size) {
  if (to - from < size * 0.15) return null;
  if (uprights.some(line => (Math.abs(line.at - from) < 1.5 || Math.abs(line.at - to) < 1.5) && line.from < at + 1.5 && line.to > at - 1.5 && line.to - line.from > size * 0.5)) return null;
  const near = items.filter(item => Math.abs(item.base - at) < item.size * 1.6 && overlapX(item.box, [from, 0, to, 0]) > 0);
  // The line of text whose letters lie at the height of the stroke.
  const rows = [];
  for (const item of near) {
    const lift = (item.base - at) / item.size;
    if (lift < -0.36 || lift > 0.52) continue;
    const covered = letterPlaces(item).filter(place => (place.from + place.to) / 2 > from - 0.3 && (place.from + place.to) / 2 < to + 0.3);
    if (!covered.length) continue;
    let row = rows.find(other => Math.abs(other.base - item.base) < item.size * 0.1);
    if (!row) rows.push(row = { base: item.base, size: item.size, items: [], covered: [] });
    row.items.push(item);
    row.covered.push(...covered);
  }
  if (!rows.length) return null;
  const { base, size: letter, items: own, covered } = rows.reduce((a, b) => b.covered.length > a.covered.length ? b : a);
  if (isFractionBar(from, to, { base, size: letter }, near)) return null;
  const lift = (base - at) / letter;
  const before = Math.min(...covered.map(place => place.from)) - from;
  const after = to - Math.max(...covered.map(place => place.to));
  const inked = covered.reduce((sum, place) => sum + place.to - place.from, 0);
  const fits = Math.abs(before) < letter * 0.35 && after < letter * 0.75 && after > -letter * 0.35 && inked > (to - from) * 0.5;
  if (lift < 0.07) return fits && thickness < letter * 0.16 ? { kind: "underline", items: own, from, to } : null;
  if (fits && lift > 0.13 && thickness < letter * 0.2) return { kind: "strike", items: own, from, to };
  // Something runs through letters, but not from word to word. Long lines are rules or drawings.
  const close = before < letter * 2.5 && after < letter * 2.5 && inked > (to - from) * 0.3;
  return close && thickness < letter * 0.45 ? { kind: "unsure", items: [], from, to } : null;
}

// Marks the letters under the strokes of a path: item.strokes = [{ kind, from, to }].
// Returns "strike", "underline", "unsure" or null when the path is something else.
export function markStrokes(path, segments, uprights, size) {
  const items = segments.flatMap(segment => segment.items);
  const lines = readLines(path);
  if (lines.other || !lines.level.length || lines.upright.length || lines.rectangles.length) return null;
  const thickness = lines.level.length === 1 ? path.box[3] - path.box[1] : path.width || 0.5;
  const found = lines.level.map(line => readStroke(line, path.stroke && path.width ? Math.min(thickness, path.width) : thickness, items, uprights, size));
  if (found.some(stroke => !stroke)) return null;
  for (const { kind, items: own, from, to } of found) {
    for (const item of own) if (item.box[0] < to && item.box[2] > from) (item.strokes ||= []).push({ kind, from, to });
  }
  return ["unsure", "strike", "underline"].find(kind => found.some(stroke => stroke.kind === kind));
}
