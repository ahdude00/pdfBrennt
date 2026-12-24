// Finds a JDK's javac: JAVA_HOME, a JDK under C:/Program Files/Java, or javac on PATH.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const exe = process.platform === "win32" ? ".exe" : "";

export function findJavac() {
  const home = process.env.JAVA_HOME;
  if (home && existsSync(join(home, "bin", `javac${exe}`))) return join(home, "bin", `javac${exe}`);
  const windowsRoot = "C:/Program Files/Java";
  if (process.platform === "win32" && existsSync(windowsRoot)) {
    const jdk = readdirSync(windowsRoot).filter(name => /^jdk/.test(name)).sort().at(-1);
    if (jdk && existsSync(join(windowsRoot, jdk, "bin", "javac.exe"))) return join(windowsRoot, jdk, "bin", "javac.exe");
  }
  return `javac${exe}`;
}
