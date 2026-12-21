# Airling — Agent Instructions

These instructions apply to the entire repository. Read this file before changing code, scripts, configuration, or build workflows.

## 1. Product and project boundaries

- Repository: `neocarvajal/airling`.
- Work on the existing `main` branch only. Do not create branches unless the user explicitly asks.
- Commit messages, PR titles, code comments intended for collaboration, and technical documentation should be in English.
- User-facing conversation and operating instructions should be in Spanish.
- Do not claim a change, build, test, installer, or APK succeeded unless its result was actually verified.
- Preserve existing functionality unless the user explicitly asks to change it. Prefer focused, reviewable changes over broad rewrites.

## 2. GitHub Actions policy — do not use

**Airling must not depend on GitHub Actions.**

- Do not create, add, restore, enable, trigger, rerun, or rely on GitHub Actions workflows for builds, tests, releases, deployments, automation, or any other project task.
- Do not use Actions as a build or distribution pipeline. Do not ask the user to enable Actions.
- Do not introduce new `.github/workflows/*.yml` or `.yaml` files.
- Existing workflow files may remain in the repository unless the user explicitly requests their removal. Never trigger them.
- All builds, packaging, versioning, and artifact generation are performed manually and locally on the user's computer.
- GitHub is used for source control and code synchronization (commits, `git pull`, `git push`), not as build infrastructure.

## 3. Local build and versioning policy

The user wants each new local build invocation to produce a newly versioned artifact.

- Windows installers and Android APKs are built locally, on demand.
- Use `pnpm build:all` from WSL Ubuntu when producing both platforms for one release; it increments the version once and builds both platforms with the same version.
- The individual commands `pnpm android:apk` and `pnpm windows:installer` each increment the patch version independently.
- Increment the patch version for each new build invocation, after validating that the required tools and inputs are available and immediately before compilation.
- Set the version in the platform metadata before compiling, and include the same version in the resulting artifact filename.
- Examples: `Airling_0.1.1_x64-setup.exe`, `Airling_0.1.1_x64_en-US.msi`, `Airling_0.1.1.apk`.
- If one command builds multiple platform artifacts as one release/build invocation, use one shared version for all artifacts produced by that invocation. The next separate build invocation increments again.
- If compilation fails, restore only the version fields changed by the build script to their exact previous values. Do not leave a failed build's version increment behind.
- If compilation succeeds, keep the incremented local version so the next build can advance from it.
- Do not automatically commit or push version changes. The user decides when to commit and synchronize them.
- Do not require a clean Git working tree just to build. Preserve unrelated user edits.
- Never use `git reset --hard`, `git clean`, or broad checkout/restore commands to roll back version changes. Roll back only the specific version fields the script changed.
- Do not increment versions during ordinary development, dependency installation, tests, or app startup.
- Do not assume the current versioning script is correct; inspect it and verify its behavior before relying on it.

## 4. Manual release publishing

- Publish only after the user has generated and manually tested the local installers/APK.
- Use `pnpm release:publish` (or `bash scripts/publish-release.sh`) from the WSL repository.
- The publisher requires GitHub CLI (`gh`) authenticated by the user, the `main` branch synchronized with `origin/main`, consistent version metadata, and at least one version-matched artifact under `artifacts/android` or `artifacts/windows`.
- Attach only artifacts whose filenames match the current release version; skip older artifacts. Include a SHA-256 checksum manifest.
- Before publishing, show the release candidate and require the user to type `PUBLISH`.
- On explicit confirmation, commit only the five version metadata files if they are modified, push `main`, create an annotated `vMAJOR.MINOR.PATCH` tag, and publish a GitHub Release with the selected artifacts and generated release notes.
- Never use GitHub Actions. Never stage or commit source changes, generated build outputs, or unrelated user files as part of release publishing.
- Do not claim the release is published until the GitHub CLI confirms successful creation.

## 5. Development environment and safe Windows build synchronization

The user's primary development repository is in WSL Ubuntu at `/home/neocarvajal/airling` (usually `~/airling`).

- The original Windows checkout at `C:\Users\neoca\airling` may contain local changes, generated files, and valuable caches. **Never overwrite, clean, reset, or pull into this original checkout as part of the automated build process.**
- When a Windows-native build is required from WSL, use the dedicated synchronized build worktree at `C:\Users\neoca\airling-build` (mounted in WSL as `/mnt/c/Users/neoca/airling-build`), not the original checkout.
- Synchronize that dedicated worktree to the exact source commit being built. Check its state first; abort rather than overwrite tracked local changes.
- Preserve untracked files and caches unless there is an explicit, safe reason to remove them. Never run `git clean` as a convenience.
- Reuse persistent dependency and Cargo build caches where safe. Do not let cache reuse change the source revision being compiled.
- Windows builds use PowerShell and Windows-native Rust/Tauri tooling. Add the Rust Cargo bin directory to PATH when needed; do not assume `cargo.exe` is already on PATH.
- Android builds use the repository's documented WSL build script and Android toolchain.
- Clearly label commands as **PowerShell** or **WSL Ubuntu**. Do not mix shell syntax.
- Do not recommend disabling Windows Smart App Control or other Windows security protections to make a build pass. Diagnose the blocked binary/path and use a trusted, stable build location instead.
- Do not assume PowerShell must be run as Administrator. Request elevation only when a specific operation demonstrably requires it.

## 5. Application architecture — preserve native platform capabilities

Airling has two platform implementations:

### Windows
- React + TypeScript UI hosted by Tauri 2 / WebView2.
- Use web technologies (React, CSS, SVG) for interface and animations.
- Use Tauri/native integration for Windows capabilities, filesystem access, networking, and application windows.
- Avoid replacing native Tauri functionality with browser-only workarounds where a native API is appropriate.

### Android
- Native Kotlin application with Android XML layouts, CameraX, and ML Kit.
- Keep Android native. Do not rewrite it as a WebView or attempt to make both platforms one web app.
- Use Android-native APIs and animation primitives (Animator, VectorDrawable, etc.) where appropriate.
- Preserve native file access, Storage Access Framework, discovery/networking, camera, and gesture recognition.

### Shared design direction
- Maintain a coherent cross-platform design language through shared design decisions/tokens, while implementing each UI natively for its platform.
- Modernize the interface with a polished, current visual language; use color, spacing, typography, motion, and responsive layouts consistently.
- Do not sacrifice accessibility, legibility, performance, or platform conventions for visual effects.

## 6. User-approved UX requirements

These are product requirements, not optional suggestions:

- The Windows main screen is a focused send/receive station. Keep it spacious, clean, and dynamic.
- Do **not** show a scrolling list of transferred files on the main Windows screen. It creates unnecessary scrolling and visual clutter.
- Provide a discreet **Transfer history** link or entry point. Open a separate window/view for history; do not expand the main screen into a long file list.
- The history view should present relevant sent/received transfer records and the appropriate actions (for example, opening or saving a received file) without cluttering the main station.
- Keep live transfer status/progress visible where it is useful; distinguish live activity from historical records.
- The camera/gesture-recognition feed must continue working, but do **not** show a camera preview rectangle on the main UI. Process camera frames in the background/invisibly and show only the intended interaction feedback.
- During the file-grab gesture, show a vector-style file illustration. Its appearance should reflect the file extension/type where practical.
- While the user holds/grabs the file, animate the illustration with a continuous, restrained bounce. On release/send, transition into a sending animation/state.
- Android should provide corresponding, clear receive feedback/animation when a transfer arrives.
- Use motion to communicate state, not as decoration that distracts from sending and receiving.
- Ensure layouts adapt to the available space on both Windows and Android.

## 7. Transfer and networking requirements

- Windows → Android transfer is already confirmed working in the user's environment. Preserve it.
- Support Android device discovery from Windows.
- Support Android → Windows file sending.
- Preserve manual pairing and device identity/security checks.
- Use local-network discovery (including the existing mDNS/NSD approach where implemented) and robust connection handling.
- Do not assume that a failed TCP probe to an Android port means the network is broken; the Android device may not be listening on that port.
- A browser request to the server root returning `code NOT FOUND` can still demonstrate that the HTTP server is reachable; it does not establish that the root path is a valid API endpoint.
- Do not treat correlation as causation: a successful pairing after opening a browser URL does not prove that opening the URL fixed pairing.
- Known test environment observations (not permanent constants): Windows Wi-Fi was Private, Windows IPv4 `192.168.1.2`, Android IPv4 `192.168.1.7`, and the Windows Node server listened on `0.0.0.0:4318`. Re-check current addresses and ports before relying on them.
- Preserve the required Windows firewall rules and scope them as narrowly as practical. Do not weaken firewall/security settings globally.

## 8. Code-change and validation discipline

Before changing code:
1. Read the relevant implementation, types, styles, platform layout/resources, and build scripts.
2. Trace the existing behavior end-to-end before changing it.
3. Identify platform-specific side effects and compatibility requirements.
4. Make the smallest coherent change that satisfies the request.

After changing code:
- Run the most relevant available formatting, lint, type-check, unit, or build validation locally.
- For UI changes, check both platform implementations and verify that camera/gesture and transfer logic remain connected.
- For networking changes, test discovery, pairing, both transfer directions, and failure/retry behavior where possible.
- For build-script changes, test failure rollback as well as successful artifact naming/version metadata when the environment permits.
- Report exactly what was changed, what was tested, what passed, and what remains unverified.
- Do not state that a build was successful merely because a script was updated or a command was started.

## 9. Communication and handoff

- Give the user commands with the correct shell clearly identified.
- Before asking the user to run a build or test that requires new repository code, tell them to synchronize the intended WSL checkout with `git pull` (or provide the exact safe synchronization step). Do not tell them to pull into the original Windows checkout.
- Explain when a command may take a long time or require a one-time dependency installation.
- Do not ask the user to repeat facts already documented here.
- If a requirement is ambiguous and would materially affect architecture, data safety, or release behavior, ask one focused clarification instead of guessing.
- Keep explanations concise and practical; provide copy/paste-ready commands when useful.
