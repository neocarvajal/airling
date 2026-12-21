import fs from "node:fs";

const version = process.argv[2];

if (!version || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error("Usage: pnpm version:set <MAJOR.MINOR.PATCH[-prerelease]>");
  process.exit(1);
}

const jsonFiles = [
  "package.json",
  "apps/server/package.json",
  "apps/windows/package.json",
  "apps/windows/src-tauri/tauri.conf.json",
];

for (const path of jsonFiles) {
  const data = JSON.parse(fs.readFileSync(path, "utf8"));
  data.version = version;
  fs.writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
}

const gradlePath = "apps/android/app/build.gradle.kts";
const gradle = fs.readFileSync(gradlePath, "utf8");
const updatedGradle = gradle.replace(
  /(versionName\s*=\s*")[^"]+(")/,
  `$1${version}$2`,
);

if (updatedGradle === gradle) {
  throw new Error(`Could not find versionName in ${gradlePath}`);
}

fs.writeFileSync(gradlePath, updatedGradle);
console.log(`Updated all Airling projects to ${version}.`);
