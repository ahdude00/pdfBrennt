// Paints the drawings of a book as pictures, for readers that cannot show them as SVG. One
// drawing at a time on one canvas, so that phones can do it too.

// Pixels for a 300 dpi reader per CSS pixel of the book.
const sharpness = 300 / 96;
const maxWidth = 1860;
const maxSide = 4096;
// Uncompressed, a picture takes four bytes for each pixel.
const pictureLimit = { phone: 3_000_000, computer: 6_000_000 };
const bookLimit = { phone: 120_000_000, computer: 400_000_000 };
// Below the size in the book, letters in a drawing are no longer readable.
const leastSharpness = 1;

const isPhone = () => window.matchMedia("(pointer: coarse)").matches || (navigator.deviceMemory ?? 8) < 4;

// The pixels of every drawing. They get coarser together when the book has very many. A drawing
// that does not fit even then gets null.
export function pictureSizes(drawings, phone = false) {
  const kind = phone ? "phone" : "computer";
  const scales = drawings.map(({ width, height }) => {
    if (!(width > 0 && height > 0 && Number.isFinite(width * height))) return 0;
    return Math.min(sharpness, maxWidth / width, maxSide / width, maxSide / height, Math.sqrt(pictureLimit[kind] / (width * height)));
  });
  const area = scales.reduce((sum, scale, index) => sum + (scale ? drawings[index].width * drawings[index].height * scale ** 2 : 0), 0);
  const share = Math.min(1, Math.sqrt(bookLimit[kind] / area));
  let left = bookLimit[kind] * 1.01;
  return drawings.map(({ width, height }, index) => {
    if (!scales[index]) return null;
    // A large drawing may already lie below the least sharpness by itself.
    const scale = Math.max(scales[index] * share, Math.min(scales[index], leastSharpness));
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    left -= size.width * size.height;
    return left < 0 ? null : size;
  });
}

// Browsers scale an SVG picture from the size it names itself.
export function sizedSvg(svg, { width, height }) {
  return svg.replace(/<svg\b[^>]*>/, tag => `${tag.replace(/\s(?:width|height)=(?:"[^"]*"|'[^']*')/g, "").replace(/\/?>$/, "")} width="${width}" height="${height}">`);
}

async function load(svg) {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const image = new Image();
  const release = () => {
    URL.revokeObjectURL(url);
    image.removeAttribute("src");
  };
  try {
    image.src = url;
    await image.decode();
    return { image, release };
  } catch (error) {
    release();
    throw error;
  }
}

export function createPainter(drawings) {
  const sizes = pictureSizes(drawings, isPhone());
  const canvas = document.createElement("canvas");
  // Without transparency, which some e-readers paint black.
  const context = canvas.getContext("2d", { alpha: false });
  return {
    // Returns { type, bytes, width, height }, or null when this drawing cannot be painted.
    async paint({ svg }, index) {
      const size = sizes[index];
      if (!size) return null;
      let picture;
      try {
        picture = await load(sizedSvg(svg, size));
        if (svg.includes("@font-face")) {
          // Some browsers load the fonts inside only when the picture is painted for the first time.
          [canvas.width, canvas.height] = [64, 64];
          context.drawImage(picture.image, 0, 0, 64, 64);
          await new Promise(resolve => { setTimeout(resolve, 30); });
        }
        [canvas.width, canvas.height] = [size.width, size.height];
        context.fillStyle = "#fff";
        context.fillRect(0, 0, size.width, size.height);
        context.drawImage(picture.image, 0, 0, size.width, size.height);
        const blob = await new Promise(resolve => { canvas.toBlob(resolve, "image/png"); });
        if (blob?.type !== "image/png") return null;
        return { type: "image/png", bytes: new Uint8Array(await blob.arrayBuffer()), ...size };
      } catch {
        return null;
      } finally {
        picture?.release();
      }
    },
    close() {
      canvas.width = canvas.height = 0;
    },
  };
}
