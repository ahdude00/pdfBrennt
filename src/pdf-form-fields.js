// Draws the form fields of pages into the pages. A copied page leaves the form of its document
// behind, and without a form some viewers, Chrome among them, show no field at all.
import {
  AnnotationFlags, concatTransformationMatrix, drawObject, PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber,
  PDFRef, PDFStream, PDFString, popGraphicsState, pushGraphicsState,
} from "pdf-lib";

const key = name => PDFName.of(name);

function numbers(array, count) {
  if (!(array instanceof PDFArray) || array.size() !== count) return null;
  const values = Array.from({ length: count }, (_, index) => array.lookup(index));
  return values.every(value => value instanceof PDFNumber) ? values.map(value => value.asNumber()) : null;
}

// The box around some points, as [left, bottom, right, top].
function boxAround(points) {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// The drawing a viewer shows for the field in its present state.
function appearanceRef(widget) {
  const appearances = widget.lookup(key("AP"));
  if (!(appearances instanceof PDFDict)) return null;
  let ref = appearances.get(key("N"));
  const states = appearances.lookup(key("N"));
  if (states instanceof PDFDict) {
    const state = widget.lookup(key("AS"));
    ref = state instanceof PDFName ? states.get(state) : undefined;
  }
  return ref instanceof PDFRef && widget.context.lookup(ref) instanceof PDFStream ? ref : null;
}

// Moves the drawing into the rectangle of the field (PDF 32000-1, 12.5.5).
function placement(stream, rectangle) {
  const box = numbers(stream.dict.lookup(key("BBox")), 4);
  if (!box) return null;
  const [a, b, c, d, e, f] = numbers(stream.dict.lookup(key("Matrix")), 6) ?? [1, 0, 0, 1, 0, 0];
  const [x0, y0, x1, y1] = box;
  const [left, bottom, right, top] = boxAround([[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]));
  if (!(right > left && top > bottom)) return null;
  const scaleX = (rectangle[2] - rectangle[0]) / (right - left);
  const scaleY = (rectangle[3] - rectangle[1]) / (top - bottom);
  return [scaleX, 0, 0, scaleY, rectangle[0] - left * scaleX, rectangle[1] - bottom * scaleY];
}

// Whether the field holds text or a choice. Field values can stand at the parents of a widget.
function hasValue(widget) {
  const seen = new Set();
  for (let field = widget; field instanceof PDFDict && !seen.has(field); field = field.lookup(key("Parent"))) {
    seen.add(field);
    const value = field.lookup(key("V"));
    if (value === undefined) continue;
    if (value instanceof PDFArray) return value.size() > 0;
    return (value instanceof PDFString || value instanceof PDFHexString) && value.decodeText().trim() !== "";
  }
  return false;
}

// Pages can share their resources. What is added for one page must not reach the others.
function ownResources(node) {
  const resources = node.Resources()?.clone(node.context) ?? node.context.obj({});
  const objects = resources.lookup(key("XObject"));
  resources.set(key("XObject"), objects instanceof PDFDict ? objects.clone(node.context) : node.context.obj({}));
  node.set(key("Resources"), resources);
}

// Draws the visible fields of a page and takes them out of its annotations. Returns how many were
// drawn, and how many hold a value but no drawing of it. Those stay as they are.
export function drawFormFields(page) {
  const counts = { drawn: 0, missing: 0 };
  const { node } = page;
  const annotations = node.lookup(key("Annots"));
  if (!(annotations instanceof PDFArray)) return counts;
  const operators = [];
  const drawn = [];
  for (let index = 0; index < annotations.size(); index += 1) {
    const widget = annotations.lookup(index);
    if (!(widget instanceof PDFDict) || widget.lookup(key("Subtype")) !== key("Widget")) continue;
    const flags = widget.lookup(key("F"));
    if (flags instanceof PDFNumber && flags.asNumber() & (AnnotationFlags.Hidden | AnnotationFlags.NoView)) continue;
    const corners = numbers(widget.lookup(key("Rect")), 4);
    const rectangle = corners && boxAround([corners.slice(0, 2), corners.slice(2)]);
    // Signatures without a picture have an empty rectangle.
    if (!rectangle || rectangle[2] <= rectangle[0] || rectangle[3] <= rectangle[1]) continue;
    const ref = appearanceRef(widget);
    const stream = ref && node.context.lookup(ref);
    const matrix = stream && placement(stream, rectangle);
    if (!matrix) {
      if (hasValue(widget)) counts.missing += 1;
      continue;
    }
    // The layer of the field goes on to decide whether it is shown.
    if (widget.has(key("OC")) && !stream.dict.has(key("OC"))) stream.dict.set(key("OC"), widget.get(key("OC")));
    if (!drawn.length) ownResources(node);
    operators.push(pushGraphicsState(), concatTransformationMatrix(...matrix), drawObject(node.newXObject("Field", ref)), popGraphicsState());
    drawn.push(index);
  }
  if (!drawn.length) return counts;
  page.pushOperators(...operators);
  for (const index of drawn.reverse()) annotations.remove(index);
  counts.drawn = drawn.length;
  return counts;
}
