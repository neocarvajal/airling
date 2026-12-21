import fs from "node:fs";
import pathModule from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = pathModule.resolve(pathModule.dirname(fileURLToPath(import.meta.url)), "..");
const absolutePath = (relativePath) => pathModule.join(ROOT_DIR, relativePath);
const version = process.argv[2];

if (!version || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("Usage: pnpm version:set <MAJOR.MINOR.PATCH[-prerelease]>");
  process.exit(1);
}

const [major, minor, patch] = version.split(/[.-]/).slice(0, 3).map(Number);
if (major > 2100 || minor > 999 || patch > 999) {
  console.error("Android versionCode supports major <= 2100 and minor/patch <= 999.");
  process.exit(1);
}
const androidVersionCode = major * 1_000_000 + minor * 1_000 + patch;

const jsonFiles = [
  "package.json",
  "apps/server/package.json",
  "apps/windows/package.json",
  "apps/windows/src-tauri/tauri.conf.json",
];

// Validate and prepare every target before writing any file.
const preparedJson = jsonFiles.map((relativePath) => {
  const data = JSON.parse(fs.readFileSync(absolutePath(relativePath), "utf8"));
  data.version = version;
  return [absolutePath(relativePath), JSON.stringify(data, null, 2) + "\n"];
});

const gradlePath = absolutePath("apps/android/app/build.gradle.kts");
const gradle = fs.readFileSync(gradlePath, "utf8");
if (!/(versionName\s*=\s*")[^"]+(")/.test(gradle)) {
  throw new Error("Could not find versionName in " + gradlePath);
}
const updatedGradle = gradle.replace(/(versionName\s*=\s*")[^"]+(")/, "$1" + version + "$2");

if (!/versionCode\s*=\s*\d+/.test(updatedGradle)) {
  throw new Error("Could not find versionCode in " + gradlePath);
}
const withVersionCode = updatedGradle.replace(/versionCode\s*=\s*\d+/, "versionCode = " + androidVersionCode);

for (const [targetPath, content] of preparedJson) {
  fs.writeFileSync(targetPath, content);
}
fs.writeFileSync(gradlePath, withVersionCode);
console.log("Updated all Airling projects to " + version + " (Android versionCode " + androidVersionCode + ").");
