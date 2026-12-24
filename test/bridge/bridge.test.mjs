// Runs the UYAP bridge with a stand-in for UYAP Editör.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { findJavac } from "../../bridge/javac.mjs";

const javac = findJavac();
const java = javac.replace(/javac(\.exe)?$/u, "java$1");
const origin = "https://ahdude00.github.io";
const packagePath = "tr/com/havelsan/uyap/system/editor/utils/tray";
const path = file => fileURLToPath(new URL(file, import.meta.url));

function hasJdk() {
  try {
    execFileSync(javac, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
// The published site is built with a JDK, so there the test must not be skipped unseen.
const skip = !process.env.CI && !hasJdk() && "a JDK is needed";

let folder;
let bridge;
let port;

function freePort() {
  return new Promise(resolve => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = server.address();
      server.close(() => resolve(free));
    });
  });
}

// fetch does not let a script set Origin.
function convert(document, from = origin) {
  return new Promise((resolve, reject) => {
    const call = request({ host: "127.0.0.1", port, path: "/udf-to-pdf", method: "POST", headers: { Origin: from } }, response => {
      let text = "";
      response.setEncoding("utf8").on("data", part => { text += part; }).on("end", () => resolve({ status: response.statusCode, text }));
    });
    call.on("error", reject);
    call.end(Buffer.from(`PK\x03\x04${document}`, "latin1"));
  });
}

before(async () => {
  if (skip) return;
  folder = mkdtempSync(join(tmpdir(), "pdfbrennt-kopru-test-"));
  const classes = join(folder, "classes");
  const editor = join(folder, "editor");
  const home = join(folder, "home");
  for (const directory of [classes, editor, home]) mkdirSync(directory);
  execFileSync(javac, ["-nowarn", "-encoding", "UTF-8", "-d", classes, path("../../bridge/PdfBrenntKopru.java"), path("TrayUtils.java")], { stdio: "ignore" });
  const editorClasses = join(classes, packagePath);
  writeFileSync(join(editor, "editor-app.jar"), zipSync(Object.fromEntries(
    readdirSync(editorClasses).map(name => [`${packagePath}/${name}`, new Uint8Array(readFileSync(join(editorClasses, name)))]))));
  rmSync(join(classes, "tr"), { recursive: true });
  port = await freePort();
  bridge = spawn(java, ["-Djava.awt.headless=true", `-Duser.home=${home}`, "-Dpdfbrennt.timeoutSeconds=1", "-cp", classes,
    "PdfBrenntKopru", "--console", "--jar", join(editor, "editor-app.jar"), "--port", String(port)], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve, reject) => {
    bridge.stdout.once("data", resolve);
    bridge.once("error", reject);
    bridge.once("exit", code => reject(new Error(`The bridge ended with code ${code}.`)));
  });
});

after(() => {
  bridge?.kill();
  if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

test("the bridge converts for the site and refuses other origins", { skip }, async () => {
  assert.deepEqual(await convert("A"), { status: 200, text: "%PDF-test" });
  assert.equal((await convert("A", "https://example.com")).status, 403);
});

test("a document that never ends does not block the next ones", { skip }, async () => {
  for (let round = 0; round < 2; round += 1) {
    const stuck = await convert("H");
    assert.equal(stuck.status, 500);
    assert.match(stuck.text, /1 saniyede bitiremedi/u);
    assert.equal((await convert("A")).status, 200);
  }
});

test("a document that waits behind a stuck one is converted", { skip }, async () => {
  const [stuck, waiting] = await Promise.all([convert("H"), convert("A")]);
  assert.equal(stuck.status, 500);
  assert.equal(waiting.status, 200);
});
