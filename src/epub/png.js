// Pictures of a PDF as files for an EPUB, without a canvas: decoded pixels become a lossless
// PNG, and a JPEG that every reader shows like the PDF keeps its own bytes.
import { Unzlib, Zlib } from "fflate";

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

function chunk(name, data) {
  const bytes = new Uint8Array(data.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index += 1) bytes[4 + index] = name.charCodeAt(index);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (let index = 4; index < data.length + 8; index += 1) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[index]) & 0xff];
  view.setUint32(data.length + 8, ~crc >>> 0);
  return bytes;
}

export function joinBytes(parts) {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

// The smallest form that keeps every pixel: at most 256 colours need a palette only, a
// picture without colour one channel, a picture without transparency no alpha.
function describe({ data, width, height, channels }) {
  const count = width * height;
  const colors = new Map();
  let gray = true;
  let opaque = true;
  let last = -1;
  for (let pixel = 0, offset = 0; pixel < count; pixel += 1, offset += channels) {
    const red = data[offset];
    const green = data[offset + 1];
    const blue = data[offset + 2];
    const alpha = channels === 4 ? data[offset + 3] : 255;
    const key = ((red << 24) | (green << 16) | (blue << 8) | alpha) >>> 0;
    if (key === last) continue;
    last = key;
    if (red !== green || red !== blue) gray = false;
    if (alpha !== 255) opaque = false;
    if (colors.size <= 256 && !colors.has(key)) colors.set(key, colors.size);
    if (colors.size > 256 && !gray && !opaque) break;
  }
  return { colors: colors.size <= 256 ? colors : null, gray, opaque };
}

function rowReader({ data, width, height, channels }) {
  const { colors, gray, opaque } = describe({ data, width, height, channels });
  if (colors) {
    const depth = colors.size <= 2 ? 1 : colors.size <= 4 ? 2 : colors.size <= 16 ? 4 : 8;
    const palette = new Uint8Array(colors.size * 3);
    const alpha = new Uint8Array(colors.size);
    for (const [key, index] of colors) {
      palette.set([key >>> 24, (key >>> 16) & 0xff, (key >>> 8) & 0xff], index * 3);
      alpha[index] = key & 0xff;
    }
    return {
      depth, colorType: 3, step: 1, size: Math.ceil(width * depth / 8), palette, alpha: opaque ? null : alpha,
      read(row, target) {
        target.fill(0);
        let offset = row * width * channels;
        for (let x = 0; x < width; x += 1, offset += channels) {
          const key = ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | (channels === 4 ? data[offset + 3] : 255)) >>> 0;
          const bit = x * depth;
          target[bit >> 3] |= colors.get(key) << (8 - depth - (bit & 7));
        }
      },
    };
  }
  const step = gray && opaque ? 1 : gray ? 2 : opaque ? 3 : 4;
  return {
    depth: 8, colorType: [0, 0, 4, 2, 6][step], step, size: width * step,
    read(row, target) {
      let offset = row * width * channels;
      for (let position = 0; position < target.length; position += step, offset += channels) {
        target[position] = data[offset];
        if (step === 2) target[position + 1] = data[offset + 3];
        if (step > 2) {
          target[position + 1] = data[offset + 1];
          target[position + 2] = data[offset + 2];
        }
        if (step === 4) target[position + 3] = data[offset + 3];
      }
    },
  };
}

// One bit for each pixel, 1 is `on` and 0 is `off`; both are [red, green, blue, alpha].
function bitReader({ data, width, off, on }) {
  const size = (width + 7) >> 3;
  const plain = String(off) === "0,0,0,255" && String(on) === "255,255,255,255";
  return {
    depth: 1, colorType: plain ? 0 : 3, step: 1, size,
    palette: plain ? null : Uint8Array.of(...off.slice(0, 3), ...on.slice(0, 3)),
    alpha: plain || (off[3] === 255 && on[3] === 255) ? null : Uint8Array.of(off[3], on[3]),
    read(row, target) {
      target.fill(0xff);
      target.set(data.subarray(row * size, (row + 1) * size));
    },
  };
}

function filterRow(row, previous, step, output) {
  // The usual rule: the filter with the smallest sum of differences packs best.
  const size = row.length;
  let best = 0;
  let bestSum = Infinity;
  for (let type = 0; type < 5; type += 1) {
    let sum = 0;
    for (let index = 0; index < size && sum < bestSum; index += 1) {
      const value = (row[index] - predict(type, row, previous, step, index)) & 0xff;
      sum += value < 128 ? value : 256 - value;
    }
    if (sum < bestSum) {
      bestSum = sum;
      best = type;
    }
  }
  output[0] = best;
  for (let index = 0; index < size; index += 1) output[index + 1] = row[index] - predict(best, row, previous, step, index);
}

function predict(type, row, previous, step, index) {
  if (type === 0) return 0;
  if (type === 2) return previous[index];
  const left = index >= step ? row[index - step] : 0;
  if (type === 1) return left;
  if (type === 3) return (left + previous[index]) >> 1;
  const above = previous[index];
  const corner = index >= step ? previous[index - step] : 0;
  const guess = left + above - corner;
  const toLeft = Math.abs(guess - left);
  const toAbove = Math.abs(guess - above);
  const toCorner = Math.abs(guess - corner);
  if (toLeft <= toAbove && toLeft <= toCorner) return left;
  return toAbove <= toCorner ? above : corner;
}

// `image` holds { width, height, data } with either `channels` (3 or 4, eight bits each) or the
// colours `off` and `on` of a one-bit picture. `pause` is awaited between parts of the work, so
// that a large picture does not block the page.
export async function encodePng(image, pause = null) {
  const { width, height } = image;
  const { depth, colorType, step, size, palette, alpha, read } = image.channels ? rowReader(image) : bitReader(image);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = depth;
  header[9] = colorType;

  const packed = [];
  const stream = new Zlib({ level: 6 }, part => packed.push(part));
  const rowsAtOnce = Math.max(1, Math.floor(65536 / (size + 1)));
  let previous = new Uint8Array(size);
  let current = new Uint8Array(size);
  for (let start = 0; start < height; start += rowsAtOnce) {
    const rows = Math.min(rowsAtOnce, height - start);
    const block = new Uint8Array(rows * (size + 1));
    for (let row = 0; row < rows; row += 1) {
      read(start + row, current);
      const output = block.subarray(row * (size + 1), (row + 1) * (size + 1));
      // Filters only help where a byte holds one sample of one pixel.
      if (depth === 8 && colorType !== 3) filterRow(current, previous, step, output);
      else output.set(current, 1);
      [previous, current] = [current, previous];
    }
    stream.push(block, start + rows >= height);
    if (pause) await pause();
  }
  return joinBytes([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10), chunk("IHDR", header),
    ...(palette ? [chunk("PLTE", palette)] : []), ...(alpha ? [chunk("tRNS", alpha)] : []),
    chunk("IDAT", joinBytes(packed)), chunk("IEND", new Uint8Array(0)),
  ]);
}

// --- JPEG files inside the PDF ---

const latin = new TextDecoder("latin1");

// The bytes of a PDF with the places where its objects start. pdf.js only hands out decoded
// pictures; their JPEG files are still here. Streams never sit inside object streams, so each
// one begins with its own "12 0 obj".
export class PdfBytes {
  #bytes;
  #places = null; // "12 0" → where the object starts, or null when there is more than one

  constructor(bytes) {
    this.#bytes = bytes;
  }

  #at(number, generation) {
    if (!this.#places) {
      this.#places = new Map();
      const bytes = this.#bytes;
      // A PDF attached inside this one has objects with the same numbers.
      if (contains(bytes, "%PDF-", 1024)) return -1;
      const digit = value => value >= 0x30 && value <= 0x39;
      for (let at = bytes.indexOf(0x6a, 5); at >= 0; at = bytes.indexOf(0x6a, at + 1)) {
        if (bytes[at - 1] !== 0x62 || bytes[at - 2] !== 0x6f || bytes[at - 3] > 0x20) continue;
        let start = at - 3;
        while (digit(bytes[start - 1])) start -= 1;
        if (start === at - 3 || bytes[start - 1] > 0x20) continue;
        start -= 1;
        while (digit(bytes[start - 1])) start -= 1;
        const name = latin.decode(bytes.subarray(start, at - 3)).replace(/\s/, " ");
        // Which of two is meant only the reader of the whole file knows.
        this.#places.set(name, this.#places.has(name) ? null : at + 1);
      }
    }
    return this.#places.get(`${number} ${generation}`) ?? -1;
  }

  // The beginning of an object as text.
  #text(number, generation, length) {
    const at = this.#at(number, generation);
    return at < 0 ? "" : latin.decode(this.#bytes.subarray(at, at + length));
  }

  #stream(number, generation) {
    const head = this.#text(number, generation, 4096);
    const start = /\bstream(\r\n|\n|\r)/.exec(head);
    if (!start || head.slice(0, start.index).includes("endobj")) return null;
    const dictionary = head.slice(0, start.index);
    const length = /\/Length\s+(\d+)(?:\s+(\d+)\s+R)?/.exec(dictionary);
    const size = Number(length?.[2] ? /^\s*(\d+)/.exec(this.#text(length[1], length[2], 32))?.[1] : length?.[1]);
    if (!size) return null;
    const from = this.#at(number, generation) + start.index + start[0].length;
    // pdf.js looks for the end itself when the length is wrong; here the picture would be cut.
    if (!/^\s*endstream/.test(latin.decode(this.#bytes.subarray(from + size, from + size + 16)))) return null;
    return { dictionary, data: this.#bytes.subarray(from, from + size) };
  }

  // The number of channels when every reader shows the colours alike without knowing the PDF:
  // gray, plain RGB and the sRGB profile. Otherwise only the pixels pdf.js worked out are right.
  #plainColors(dictionary) {
    let space = /\/(?:ColorSpace|CS)\s*(\/\w+|\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(dictionary)?.[1];
    for (let depth = 0; space && /^\d/.test(space) && depth < 3; depth += 1) {
      space = /^\s*(\/\w+|\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(this.#text(...space.split(/\s+/), 512))?.[1];
    }
    if (/^\/(DeviceRGB|RGB)$/.test(space)) return 3;
    if (/^\/(DeviceGray|G)$/.test(space)) return 1;
    const profile = /^\[\s*\/ICCBased\s+(\d+)\s+(\d+)\s+R/.exec(space ?? "");
    const found = profile && this.#stream(profile[1], profile[2]);
    const components = Number(/\/N\s+(\d)/.exec(found?.dictionary ?? "")?.[1]);
    if (components !== 3) return components === 1 ? 1 : null;
    try {
      const bytes = /\/Fl(ateDecode)?\b/.test(found.dictionary) ? inflate(found.data, 8 * 1024 * 1024) : found.data;
      return /s\0?R\0?G\0?B/.test(latin.decode(bytes.subarray(0, 4096))) ? 3 : null;
    } catch {
      return null;
    }
  }

  // The JPEG file behind the picture pdf.js calls "12R" or "12R3", or null when a reader would
  // show it differently.
  jpeg(reference, width, height) {
    const [, number, generation] = /^(\d+)R(\d*)$/.exec(reference) ?? [];
    const found = number && this.#stream(number, generation || 0);
    if (!found) return null;
    const dictionary = found.dictionary.replace(/\/DecodeParms\s*(\[\s*null\s*\]|null)|\/Decode\s*\[(\s*0(\.0)?\s+1(\.0)?)+\s*\]/g, "");
    const filters = (/\/(?:Filter|F)\s*(\/\w+|\[[^\]]*\])/.exec(dictionary)?.[1].match(/\w+/g) ?? []);
    if (!/^DCT(Decode)?$/.test(filters.pop())) return null;
    if (/\/(Decode|D|DecodeParms|DP|SMask|Mask)[\s/[<\d]/.test(dictionary)) return null;
    const components = this.#plainColors(dictionary);
    if (!components) return null;
    try {
      const data = filters.reduce(unpack, found.data);
      return data && cleanJpeg(data, { components, width, height });
    } catch {
      return null;
    }
  }
}

function contains(bytes, text, from) {
  const codes = [...text].map(letter => letter.charCodeAt(0));
  for (let at = bytes.indexOf(codes[0], from); at >= 0; at = bytes.indexOf(codes[0], at + 1)) {
    if (codes.every((code, index) => bytes[at + index] === code)) return true;
  }
  return false;
}

// A few bytes can unpack to gigabytes, so it stops at `limit`.
export function inflate(data, limit) {
  const parts = [];
  let size = 0;
  let done = false;
  const stream = new Unzlib((part, last) => {
    size += part.length;
    if (size > limit) throw new Error("The unpacked data is too large.");
    parts.push(part);
    done = last;
  });
  for (let at = 0; at < data.length && !done; at += 16384) stream.push(data.subarray(at, at + 16384), at + 16384 >= data.length);
  return joinBytes(parts);
}

// Some programs pack the JPEG once more.
function unpack(data, filter) {
  if (!data) return null;
  if (/^(FlateDecode|Fl)$/.test(filter)) return inflate(data, 64 * 1024 * 1024);
  if (!/^(ASCII85Decode|A85)$/.test(filter)) return null;
  const output = new Uint8Array(Math.ceil(data.length / 5) * 4 + 4);
  let length = 0;
  let value = 0;
  let count = 0;
  const flush = bytes => {
    for (let index = 0; index < bytes; index += 1) output[length + index] = Math.floor(value / 256 ** (3 - index)) & 0xff;
    length += bytes;
    value = 0;
    count = 0;
  };
  for (const byte of data) {
    if (byte === 0x7e) break; // "~>" ends the data.
    if (byte <= 0x20) continue;
    if (byte === 0x7a && !count) {
      flush(4);
      continue;
    }
    if (byte < 0x21 || byte > 0x75) return null;
    value = value * 85 + byte - 0x21;
    count += 1;
    if (count === 5) flush(4);
  }
  if (count > 1) {
    const bytes = count - 1;
    for (; count < 5; count += 1) value = value * 85 + 84;
    flush(bytes);
  }
  // A "z" stands for four bytes, so the estimate can be too small.
  return length <= output.length ? output.subarray(0, length) : null;
}

// Checks the headers and removes what a PDF ignores but a browser obeys: the turn in the camera
// data and an embedded colour profile. The picture itself is not touched.
export function cleanJpeg(data, { components, width, height }) {
  if (data[0] !== 0xff || data[1] !== 0xd8) return null; // Encrypted or damaged.
  const kept = [data.subarray(0, 2)];
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  let frame = null;
  let transform = null;
  let ids = "";
  for (let at = 2; at + 4 <= data.length;) {
    if (data[at] !== 0xff) return null;
    const marker = data[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const end = at + 2 + view.getUint16(at + 2);
    if (end > data.length) return null;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc)) {
      if (marker > 0xc2 || data[at + 4] !== 8) return null;
      frame = { height: view.getUint16(at + 5), width: view.getUint16(at + 7), components: data[at + 9] };
      for (let index = 0; index < frame.components; index += 1) ids += String.fromCharCode(data[at + 10 + index * 3]);
    }
    if (marker === 0xee && latin.decode(data.subarray(at + 4, at + 9)) === "Adobe") transform = data[at + 15];
    if (marker !== 0xe1 && marker !== 0xe2) kept.push(data.subarray(at, end));
    if (marker === 0xda) {
      kept.push(data.subarray(end));
      break;
    }
    at = end;
  }
  if (!frame || frame.width !== width || frame.height !== height || frame.components !== components) return null;
  // Three channels without a mark are YCbCr in a PDF; browsers look at the names of the channels.
  if (components === 3 && transform === null && ids === "RGB") return null;
  return joinBytes(kept);
}
