// Works out how a scanned page lies. No browser dependencies.

const maxSkew = 10;

// The points where the brightness jumps from one row to the next: the upper and lower edges of
// letters. Shadows on photographed pages change slowly and leave no points. The size of a jump
// depends on the scan: blurred or pale letters have softer edges.
export function edgePoints(gray, width, height) {
  const jumps = new Uint32Array(256);
  for (let index = width; index < gray.length; index += 1) jumps[Math.abs(gray[index] - gray[index - width])] += 1;
  let threshold = 48;
  let count = jumps.subarray(threshold).reduce((sum, value) => sum + value, 0);
  while (threshold > 10 && count < gray.length * 0.01) {
    threshold -= 1;
    count += jumps[threshold];
  }
  const points = [];
  for (let y = 1; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (Math.abs(gray[index] - gray[index - width]) >= threshold) points.push(x, y);
    }
  }
  return points;
}

// How sharply the points fall into rows when the page is turned by an angle.
function rowSharpness(points, width, height, degrees) {
  const slope = Math.tan(degrees * Math.PI / 180);
  const margin = Math.ceil(Math.abs(slope) * width) + 2;
  const rows = new Float64Array(height + 2 * margin);
  for (let index = 0; index < points.length; index += 2) {
    rows[Math.round(points[index + 1] - points[index] * slope) + margin] += 1;
  }
  let total = 0;
  for (const count of rows) total += count * count;
  return total;
}

// The angle in degrees by which the lines of text go down to the right. 0 when no angle is
// clearly better than the page as it is.
export function estimateSkew(gray, width, height) {
  const points = edgePoints(gray, width, height);
  if (points.length < 400) return 0;
  const score = degrees => rowSharpness(points, width, height, degrees);
  let best = 0;
  let bestScore = score(0);
  const straight = bestScore;
  const search = (from, to, step) => {
    for (let angle = from; angle <= to + 1e-9; angle += step) {
      const value = score(angle);
      if (value > bestScore) [best, bestScore] = [angle, value];
    }
  };
  search(-maxSkew, maxSkew, 0.5);
  search(best - 0.4, best + 0.4, 0.1);
  return bestScore > straight * 1.05 && Math.abs(best) >= 0.2 ? Math.round(best * 10) / 10 : 0;
}

// A canvas transform that turns a page straight about its centre, and the way back for points.
export function straighten(degrees, width, height) {
  const angle = -degrees * Math.PI / 180;
  const [cos, sin, x, y] = [Math.cos(angle), Math.sin(angle), width / 2, height / 2];
  return {
    transform: [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y],
    toPage: (px, py) => [cos * (px - x) + sin * (py - y) + x, -sin * (px - x) + cos * (py - y) + y],
  };
}

const hasLetter = text => /[\p{L}\p{N}]/u.test(text);

// Specks and pictures become words that the engine itself is unsure about. Real words are
// often read right with little confidence, so the limits are low: for a search, a word too many
// does less harm than one that is missing.
export function isReliable({ text, confidence }) {
  if (!hasLetter(text)) return confidence >= 80;
  return confidence >= (text.length <= 2 ? 30 : 20);
}

// The mean confidence of the letters on a page. Long words count more than specks.
export function pageConfidence(words) {
  let letters = 0;
  let total = 0;
  for (const { text, confidence } of words) {
    if (!hasLetter(text)) continue;
    const weight = text.length ** 2;
    letters += weight;
    total += confidence * weight;
  }
  return letters ? total / letters : 0;
}
