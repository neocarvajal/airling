# Releasing Airling

Airling uses semantic version tags to build and publish matching Windows and Android downloads.

## Versioning

Keep the root workspace, server, Windows package, Tauri bundle, and Android app on the same version. Use the repository script instead of editing each file manually:

```sh
pnpm version:set 0.1.1
```

The command updates:

- `package.json`
- `apps/server/package.json`
- `apps/windows/package.json`
- `apps/windows/src-tauri/tauri.conf.json`
- `apps/android/app/build.gradle.kts`

It also calculates Android's monotonically increasing `versionCode` as `MAJOR * 1,000,000 + MINOR * 1,000 + PATCH`. The current scheme supports major versions up to 2100 and minor/patch values up to 999. Do not reset or manually lower the Android version code.

## Cleaning old build artifacts

Build outputs are stored in `artifacts/android` and `artifacts/windows`. After generating newer builds, preview which older Airling APKs and Windows installers can be removed:

```sh
pnpm artifacts:clean
```

The preview is non-destructive. It determines the newest semantic version independently for Android and Windows, keeps the APK for the newest Android version and all EXE/MSI installers for the newest Windows version, and lists older recognized Airling artifacts.

To actually delete the older files, run:

```sh
pnpm artifacts:clean -- --apply
```

The script asks you to type `DELETE` before removing anything. Unrecognized filenames and files outside the two artifact directories are left untouched. This cleanup is local only and does not change GitHub releases or files already uploaded there.

## Release procedure

Run this from an up-to-date `main` checkout:

1. Complete and test the changes intended for the release.
2. Prepare one shared version with `pnpm release:prepare` (increments the patch once), or set an exact version with `pnpm version:set X.Y.Z`.
3. Run `pnpm android:apk` and `pnpm windows:installer` in either order. Both commands build the version already recorded in the five metadata files; neither increments it independently. To create both artifacts in one operation, use `pnpm build:all`, which increments once and runs both platform builds.
4. If one platform build fails, fix it and rerun that platform command. The shared version is retained so the second artifact keeps the same version. Use `pnpm version:set X.Y.Z` if you intentionally want to abandon that release version.
5. Review the changed version fields and run the normal checks/builds.
6. Commit the version bump on `main`, for example:

   ```sh
   git add package.json apps/server/package.json apps/windows/package.json apps/windows/src-tauri/tauri.conf.json apps/android/app/build.gradle.kts
   git commit -m "chore(release): prepare v0.1.1"
   git push origin main
   ```

7. Create and push an annotated tag pointing to that commit:

   ```sh
   git tag -a v0.1.1 -m "Airling v0.1.1"
   git push origin v0.1.1
   ```

Use the actual version in place of `0.1.1`. Tags must follow `vMAJOR.MINOR.PATCH` or `vMAJOR.MINOR.PATCH-prerelease` and must exactly match all project versions.

## Automated release pipeline

Pushing a `v*` tag starts `.github/workflows/release.yml`:

1. Validate the tag format and ensure all five project version declarations match.
2. Build the Android APK and Windows NSIS installer in parallel.
3. Stop without publishing if either platform build fails.
4. Generate `SHA256SUMS.txt` for both installers.
5. Publish a GitHub Pre-release with generated release notes and these assets:
   - `Airling-Android.apk`
   - `Airling-Windows-Setup.exe`
   - `SHA256SUMS.txt`

The workflow does not create a release from a normal push to `main`; a version tag is required. Do not reuse or move an existing version tag. If a build fails, fix the issue and use a new version tag after updating the project versions.

## Current distribution status

The Android artifact is currently built with the debug signing configuration. The Windows installer is currently unsigned. Releases are therefore early-access/testing releases, not production-signed public distributions. Before removing the Pre-release designation, configure and verify Android release signing and Windows code signing using GitHub Actions secrets, then test installation and upgrade behavior on real devices.
