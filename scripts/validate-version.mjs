import fs from "node:fs";
import pathModule from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = pathModule.resolve(pathModule.dirname(fileURLToPath(import.meta.url)), "..");
const absolutePath = (relativePath) => pathModule.join(ROOT_DIR, relativePath);
const root = JSON.parse(fs.readFileSync(absolutePath("package.json"), "utf8")).version;
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(root ?? "")) {
  throw new Error("The root package version must be stable MAJOR.MINOR.PATCH.");
}

const jsonPaths = [
  "apps/server/package.json",
  "apps/windows/package.json",
  "apps/windows/src-tauri/tauri.conf.json",
];
for (const relativePath of jsonPaths) {
  const version = JSON.parse(fs.readFileSync(absolutePath(relativePath), "utf8")).version;
  if (version !== root) {
    throw new Error(relativePath + " has version " + version + "; expected " + root);
  }
}

const gradle = fs.readFileSync(absolutePath("apps/android/app/build.gradle.kts"), "utf8");
const androidVersion = gradle.match(/versionName\s*=\s*"([^"]+)"/)?.[1];
if (androidVersion !== root) {
  throw new Error("Android versionName is " + (androidVersion ?? "missing") + "; expected " + root);
}
const [major, minor, patch] = root.split(".").map(Number);
const expectedCode = major * 1_000_000 + minor * 1_000 + patch;
const actualCode = Number(gradle.match(/versionCode\s*=\s*(\d+)/)?.[1]);
if (actualCode !== expectedCode) {
  throw new Error("Android versionCode is " + (actualCode || "missing") + "; expected " + expectedCode);
}

console.log("Airling version metadata is consistent: " + root + " (Android versionCode " + expectedCode + ").");
