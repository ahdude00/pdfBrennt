// Reads the outline of painted paths, so that one path holding a whole grid can be understood.
import { height, union, width } from "./util.js";

const counts = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const pathTag = /<path\b[^>]*>/g;
const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const maximumLength = 60000;

function readMatrix(value) {
  const numbers = /matrix\(([^)]*)\)/.exec(value || "")?.[1].trim().split(/[\s,]+/).map(Number);
  return numbers?.length === 6 && numbers.every(Number.isFinite) ? numbers : [1, 0, 0, 1, 0, 0];
}

// Splits a path into its parts: { box, curved, straight: [[x0, y0, x1, y1]], closed }.
// Returns null when the path is too long or uses commands that are not expected here.
export function readShapes(item) {
  if (item.shapes !== undefined) return item.shapes;
  item.shapes = null;
  const tag = [...item.svg.matchAll(pathTag)].map(([text]) => text).at(-1);
  const data = tag && attribute(tag, "d");
  if (!data || data.length > maximumLength) return null;
  const matrix = readMatrix(attribute(tag, "transform"));
  const at = (x, y) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
  const parts = [];
  let part = null;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  const include = point => {
    if (part) part.box = part.box ? union(part.box, [...point, ...point]) : [...point, ...point];
  };
  const lineTo = (nextX, nextY) => {
    const [from, to] = [at(x, y), at(nextX, nextY)];
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) > 0.01) part?.straight.push([...from, ...to]);
    include(to);
    [x, y] = [nextX, nextY];
  };
  for (const [, command, rest] of data.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const upper = command.toUpperCase();
    const count = counts[upper];
    if (count === undefined || (command !== upper && upper !== "Z") || upper === "A" || upper === "S" || upper === "T") return null;
    const values = rest.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)?.map(Number) || [];
    if (upper === "Z") {
      if (part) {
        lineTo(startX, startY);
        part.closed = true;
      }
      continue;
    }
    for (let index = 0; index + count <= values.length; index += count) {
      const points = values.slice(index, index + count);
      if (upper === "M" && index === 0) {
        [x, y] = [startX, startY] = points;
        part = { box: null, curved: false, closed: false, straight: [] };
        parts.push(part);
        include(at(x, y));
      } else if (upper === "M" || upper === "L") lineTo(points[0], points[1]);
      else if (upper === "H") lineTo(points[0], y);
      else if (upper === "V") lineTo(x, points[0]);
      else {
        if (part) part.curved = true;
        for (let next = 0; next < count; next += 2) include(at(points[next], points[next + 1]));
        [x, y] = points.slice(-2);
      }
    }
  }
  item.shapes = parts.filter(({ straight, curved }) => straight.length || curved);
  return item.shapes;
}

const level = line => Math.abs(line[1] - line[3]) < 0.6 && Math.abs(line[0] - line[2]) > 0.6;
const upright = line => Math.abs(line[0] - line[2]) < 0.6 && Math.abs(line[1] - line[3]) > 0.6;

export const thinLimit = 2.6;

// What a path means for tables and frames: level lines, upright lines, rectangles, or anything else.
export function readLines(item) {
  if (item.lines) return item.lines;
  const lines = { level: [], upright: [], rectangles: [], other: 0 };
  item.lines = lines;
  const addLevel = (y, x0, x1, painted) => lines.level.push({ at: y, from: Math.min(x0, x1), to: Math.max(x0, x1), painted });
  const addUpright = (x, y0, y1, painted) => lines.upright.push({ at: x, from: Math.min(y0, y1), to: Math.max(y0, y1), painted });
  const box = item.box;
  const addFilled = ([x0, y0, x1, y1]) => {
    if (y1 - y0 <= thinLimit && x1 - x0 > y1 - y0) addLevel((y0 + y1) / 2, x0, x1, true);
    else if (x1 - x0 <= thinLimit) addUpright((x0 + x1) / 2, y0, y1, true);
    else {
      lines.rectangles.push({ box: [x0, y0, x1, y1], fill: item.fill });
      addLevel(y0, x0, x1, false);
      addLevel(y1, x0, x1, false);
      addUpright(x0, y0, y1, false);
      addUpright(x1, y0, y1, false);
    }
  };
  const shapes = readShapes(item);
  if (!shapes) {
    if (width(box) <= thinLimit || height(box) <= thinLimit) addFilled(box);
    else lines.other += 1;
    return lines;
  }
  for (const shape of shapes) {
    const clipped = [Math.max(shape.box[0], box[0]), Math.max(shape.box[1], box[1]), Math.min(shape.box[2], box[2]), Math.min(shape.box[3], box[3])];
    if (clipped[2] < clipped[0] - 0.5 || clipped[3] < clipped[1] - 0.5) continue;
    const square = !shape.curved && shape.straight.every(line => level(line) || upright(line));
    const isRectangle = square && shape.straight.length >= 3 && shape.straight.length <= 5;
    if (width(clipped) <= thinLimit || height(clipped) <= thinLimit) addFilled(clipped);
    else if (shape.straight.length === 1 && !shape.curved && item.stroke && !item.fill && square) {
      // A line is a line, however thick.
      const [line] = shape.straight;
      if (level(line)) addLevel(line[1], line[0], line[2], true);
      else addUpright(line[0], line[1], line[3], true);
    } else if (isRectangle && item.fill) {
      addFilled(clipped);
      if (item.stroke) for (const line of [...lines.level.slice(-2), ...lines.upright.slice(-2)]) line.painted = true;
    } else if (square && item.stroke && !item.fill) {
      if (isRectangle) lines.rectangles.push({ box: clipped, fill: null });
      for (const line of shape.straight) {
        if (level(line)) addLevel(line[1], line[0], line[2], true);
        else addUpright(line[0], line[1], line[3], true);
      }
    } else lines.other += 1;
  }
  return lines;
}
