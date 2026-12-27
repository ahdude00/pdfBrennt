// Boxes are [x0, y0, x1, y1] in points with the origin at the top left of the page.

export const width = box => box[2] - box[0];
export const height = box => box[3] - box[1];
export const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
export const unionAll = boxes => boxes.reduce(union);
export const overlapX = (a, b) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
export const overlapY = (a, b) => Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
export const near = (a, b, gapX, gapY = gapX) => overlapX(a, b) > -gapX && overlapY(a, b) > -gapY;
export const centerX = box => (box[0] + box[2]) / 2;
export const centerY = box => (box[1] + box[3]) / 2;

// Whether the middle of the inner box lies in the outer box.
export function holds(outer, inner, slack = 1) {
  const x = centerX(inner);
  const y = centerY(inner);
  return x > outer[0] - slack && x < outer[2] + slack && y > outer[1] - slack && y < outer[3] + slack;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

export function quantile(values, share) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

// Counts with a weight and tells which key weighs most.
export class Tally extends Map {
  add(key, weight = 1) {
    this.set(key, (this.get(key) || 0) + weight);
    return this;
  }

  top() {
    let best;
    let weight = 0;
    for (const [key, value] of this) if (value > weight) [best, weight] = [key, value];
    return best;
  }

  total() {
    let sum = 0;
    for (const value of this.values()) sum += value;
    return sum;
  }
}

// The most common value among numbers that differ a little, for example line distances.
export function commonValue(values, tolerance) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  let best = 0;
  let bestCount = 0;
  let start = 0;
  for (let end = 0; end < sorted.length; end += 1) {
    while (sorted[end] - sorted[start] > tolerance) start += 1;
    if (end - start + 1 > bestCount) {
      bestCount = end - start + 1;
      best = sorted[(start + end) >> 1];
    }
  }
  return best;
}

// Merges numbers that lie close together and returns the middle of every group.
export function clusterValues(values, tolerance) {
  const groups = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    const group = groups.at(-1);
    if (group && value - group.last <= tolerance) {
      group.last = value;
      group.sum += value;
      group.count += 1;
    } else groups.push({ last: value, sum: value, count: 1 });
  }
  return groups.map(group => group.sum / group.count);
}

// Joins boxes that touch or nearly touch. Returns groups of indexes.
export function groupBoxes(boxes, gap) {
  const parent = boxes.map((_, index) => index);
  const find = index => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]];
    return index;
  };
  const order = boxes.map((_, index) => index).sort((a, b) => boxes[a][0] - boxes[b][0]);
  let active = [];
  for (const index of order) {
    const box = boxes[index];
    active = active.filter(other => boxes[other][2] >= box[0] - gap);
    let covered = false;
    for (const other of active) {
      if (overlapY(boxes[other], box) > -gap) {
        parent[find(index)] = find(other);
        covered ||= boxes[other][2] >= box[2] && boxes[other][1] <= box[1] && boxes[other][3] >= box[3];
      }
    }
    // A box inside another one can never reach further, which keeps dense charts fast.
    if (!covered) active.push(index);
  }
  const groups = new Map();
  boxes.forEach((_, index) => {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(index);
  });
  return [...groups.values()];
}
