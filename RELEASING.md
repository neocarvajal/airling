# Releasing Airling

Airling builds and publishes its Windows and Android artifacts locally. GitHub is used for source control and hosting the final release; the supported release process does not depend on GitHub Actions.

## Versioning

Keep all five version declarations synchronized:

- `package.json`
- `apps/server/package.json`
- `apps/windows/package.json`
- `apps/windows/src-tauri/tauri.conf.json`
- `apps/android/app/build.gradle.kts`

Prepare the next patch version:

```sh
pnpm release:prepare
```

This increments the patch component once and updates all five files. To choose an exact version, use:

```sh
pnpm version:set 1.2.3
```

Android's `versionCode` is calculated as `MAJOR * 1,000,000 + MINOR * 1,000 + PATCH`. The current scheme supports major versions up to 2100 and minor/patch values up to 999. Do not manually lower or reset the Android version code.

## Local builds

Run release builds from an up-to-date `main` checkout in WSL Ubuntu.

To increment the patch version once and build both platforms with that same version:

```sh
pnpm build:all
```

To build platforms separately, prepare the version once and then run both platform commands without changing the version between them:

```sh
pnpm release:prepare
pnpm android:apk
pnpm windows:installer
```

You can use `pnpm version:set X.Y.Z` instead of `pnpm release:prepare` when selecting an exact version. The individual platform build commands use the version currently recorded in the five metadata files; they do not increment it independently.

Artifacts are written to:

- Android: `artifacts/android/Airling_VERSION.apk`
- Windows: `artifacts/windows/Airling_VERSION_*.exe` and/or `Airling_VERSION_*.msi`

The build commands update version metadata locally but do not commit or push it. Test both installers on the intended devices before publishing.

## Publishing a GitHub Release

The manual publisher requires Git, Node.js, `sha256sum`, GitHub CLI (`gh`) and an authenticated GitHub CLI session.

After generating and testing the artifacts, run:

```sh
pnpm release:publish
```

The publisher:

1. Verifies that the checkout is on `main` and synchronizes its view of `origin/main` and tags.
2. Validates that all five project versions and Android's `versionCode` match.
3. Requires the APK and at least one Windows installer whose filenames match the current version.
4. Prepares SHA-256 checksums for the release assets.
5. Displays the release candidate and requires you to type `PUBLISH`.
6. Commits only the five version metadata files when needed, pushes `main`, creates an annotated `vMAJOR.MINOR.PATCH` tag, and publishes the GitHub Release with the versioned artifacts and checksum manifest.

The publisher does not use GitHub Actions. It refuses to overwrite an existing local tag or GitHub Release. Releases are immutable: use a new version if a published release needs to be replaced.

## Cleaning old local artifacts

Build outputs are stored in `artifacts/android` and `artifacts/windows`. Preview older recognized Airling artifacts:

```sh
pnpm artifacts:clean
```

To remove the listed older artifacts, run:

```sh
pnpm artifacts:clean -- --apply
```

The script requires you to type `DELETE` before removing files. It leaves unrecognized filenames and files outside those artifact directories untouched. This operation does not affect GitHub Releases.

## Distribution status

Current Android artifacts use the debug signing configuration, and Windows installers are unsigned. Treat published builds as early-access/testing releases rather than production-signed distributions. Validate installation, upgrades, pairing and file transfers on real devices before wider distribution.
