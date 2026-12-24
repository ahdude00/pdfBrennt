// Makes reamkit use src/excel/number-format.js in place of its own number formatting, which
// knows English only. `reamkitNumbers` does it for Vite and `register` for Node.
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const replacement = new URL("../../src/excel/number-format.js", import.meta.url);
const replaces = (source, importer) => /(^|\/)number-format\.js$/u.test(source) && /\/node_modules\/reamkit\//u.test(importer?.replaceAll("\\", "/") ?? "");

export function reamkitNumbers() {
  let replaced = 0;
  let loaded = false;
  return {
    name: "reamkit-number-format",
    enforce: "pre",
    resolveId(source, importer) {
      loaded ||= source === "reamkit";
      if (!replaces(source, importer)) return null;
      replaced += 1;
      return fileURLToPath(replacement);
    },
    // An update of reamkit could move the module. The output would then be in English unnoticed.
    buildEnd() {
      if (loaded && !replaced) this.error("reamkit’s number-format.js was not found, so src/excel/number-format.js is not in use.");
    },
  };
}

export function register() {
  registerHooks({
    resolve(specifier, context, next) {
      return replaces(specifier, context.parentURL) ? { url: replacement.href, shortCircuit: true } : next(specifier, context);
    },
  });
}
