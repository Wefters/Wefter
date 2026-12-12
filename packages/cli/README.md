<div align="center">
  <img alt="Wefter" src="https://raw.githubusercontent.com/Wefters/Wefter/master/Logo/Light/Logo.svg" width="280">

  <h1>@wefterjs/cli</h1>
  <p><strong>The <code>wefter</code> command: sync, build, run, and eject native mobile projects.</strong></p>

  <p>
    <a href="https://www.npmjs.com/package/@wefterjs/cli"><img alt="npm version" src="https://img.shields.io/npm/v/@wefterjs/cli?style=flat-square&color=blue"></a>
    <a href="https://github.com/Wefters/Wefter/blob/master/LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
    <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white">
  </p>

  <p>
    <a href="https://wefter.dev/cli"><strong>CLI reference</strong></a> ·
    <a href="https://github.com/Wefters/Wefter">Wefter monorepo</a>
  </p>
</div>

---

`@wefterjs/cli` reads `wefter.config.json`, resolves declared plugins, verifies lockfiles, merges native dependencies and permissions, and manages native compilation, device deployment, and live reloading.

## Installation

```bash
pnpm add -D @wefterjs/cli
```

For the `wefter` command everywhere, install it globally:

```bash
npm install -g @wefterjs/cli
```

Pre-releases are published under the `beta` tag (`pnpm add -D @wefterjs/cli@beta`, `npm install -g @wefterjs/cli@beta`). Without an install, run it once with `npx @wefterjs/cli init`.

The CLI is installed as a development dependency. It operates on the build host and does not ship inside the compiled mobile application. The runtime counterpart is [`@wefterjs/core`](../core).

## System requirements

- Node.js 18 or later
- JDK 17 and Android SDK (`ANDROID_HOME` or `ANDROID_SDK_ROOT`, with `platform-tools` on `PATH`) for Android builds
- macOS with Xcode 16 or later for iOS builds

Run `wefter doctor` to inspect machine setup and missing dependencies automatically. Complete instructions are available in the [environment setup guide](https://wefter.dev/docs/environment-setup).

## Quick start

```bash
# Initialize Wefter in an existing web project
wefter init

# Add a plugin
wefter add @wefterjs/scanner
pnpm add @wefterjs/scanner

# Sync and launch on Android with live reload
wefter run android --watch
```

## Command reference

| Command                                                                                                                                                                                               | Description                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `wefter init [projectDir]`                                                                                                                                                                            | Configures an existing web project by creating `wefter.config.json`, adding `@wefterjs/core` and `@wefterjs/cli` dependencies, and updating `.gitignore`.                                                                                                                                                                                                                            |
| `wefter doctor [projectDir] [--release-readiness]`                                                                                                                                                    | Checks environment prerequisites (Node, JDK, Android SDK, Xcode, command-line tools). The `--release-readiness` flag checks signing configs, asset configurations, and production readiness.                                                                                                                                                                                         |
| `wefter sync [projectDir] [--update-lock]`                                                                                                                                                            | Resolves declared plugins, verifies `wefter.lock.json`, copies native plugin sources, merges permissions and Gradle/SPM dependencies, and generates typed registries. Use `--update-lock` to record updated versions.                                                                                                                                                                |
| `wefter build <android\|ios\|all> [projectDir] [--release] [--env <name>] [--app-version <x.y.z>] [--build-number <n>] [--format <apk\|aab\|both>] [--output <dir>] [--unsigned] [--strict] [--json]` | Builds the app and copies the results to `build/<platform>/<env>/<version>-<build>/` with a `build-info.json`. `--release` builds the `production` environment, signed: an App Bundle and an APK on Android, an `.ipa` on iOS. Runs the `wefter:build:before`, `wefter:build:after` and `wefter:build:failed` hooks from `package.json`. See `wefter build --help` for every option. |
| `wefter run <android\|ios\|all> [projectDir] [--watch] [--env <name>] [--simulator <name>] [--debug]`                                                                                                 | Synchronizes, compiles, installs, and starts the app on a connected physical device, emulator, or simulator. `all` runs it on Android and iOS, with one dev server. The `--watch` flag starts the local dev server and proxies live updates to the native web view. `--debug` streams the full Xcode/Gradle/`adb` output.                                                            |
| `wefter eject [projectDir]`                                                                                                                                                                           | Copies the disposable native project out of `.wefter/native/` to standalone `android/` and `ios/` folders for direct hand editing. After ejection, `wefter sync` stops regenerating those projects.                                                                                                                                                                                  |
| `wefter audit [projectDir]`                                                                                                                                                                           | Read-only inspection command that prints all resolved plugins, permissions, dependencies, and lockfile status without modifying files.                                                                                                                                                                                                                                               |
| `wefter add <plugin> [projectDir]`                                                                                                                                                                    | Resolves a plugin from the registry, writes it into `wefter.config.json`, and records it in `package.json`.                                                                                                                                                                                                                                                                          |
| `wefter create-plugin <name> [targetDir]`                                                                                                                                                             | Scaffolds a new standalone Wefter plugin with TypeScript, Android (Kotlin), iOS (Swift), and testing boilerplate.                                                                                                                                                                                                                                                                    |
| `wefter plugin validate [pluginDir]`                                                                                                                                                                  | Checks a plugin directory against the `plugin.json` schema and platform file layout rules.                                                                                                                                                                                                                                                                                           |
| `wefter icon generate <source> [projectDir]`                                                                                                                                                          | Generates Android launcher icon mipmap densities from a source image.                                                                                                                                                                                                                                                                                                                |
| `wefter splash generate [targetPath] [projectDir]`                                                                                                                                                    | Creates an example splash screen asset directory to configure in `wefter.config.json`.                                                                                                                                                                                                                                                                                               |

Run `wefter <command> --help` to inspect all options for a specific command.

## Build output, logs and shortcuts

`wefter run` and `wefter build` show one line per step (a spinner while it runs, `✔` or `✖` when it's done) instead of the raw Xcode, Gradle and `adb` output. Dev server (Vite) messages are always shown.

- **Failures** show the real errors, a fix for problems Wefter recognises, the path of the full log, and the same command with `--debug`.
- **Logs**: every `run` and `build` writes `.wefter/logs/<command>-<platform>-<time>.log`; the last 10 are kept.
- **`--debug`** streams every tool's output live and prints each command before it runs.
- **`--json`** (`build` only) prints the result, with every built file's path, size and SHA-256, as JSON on stdout; progress goes to stderr.
- **CI / piped output**: no spinner; each step prints a start line and a result line.

With `wefter run <platform> --watch` in a terminal, press `r` to reload the app (or restart it if no web view is connected), `Ctrl+R` to rebuild and relaunch the native app, `o` to open DevTools, `c` to clear, `h` for help and `q` to quit. With `run all`, they act on both apps, and `Ctrl+R` also retries a platform that failed to start.

## Synchronization workflow

The Wefter architecture keeps native project files disposable. By default, developers do not manually maintain Xcode or Gradle project folders.

When `wefter sync` runs:

1. `wefter.config.json` is parsed to find declared plugins, splash settings, environment configurations, and target platforms.
2. The plugin scanner validates each plugin manifest (`plugin.json`) and reads declared Android dependencies, iOS Swift package dependencies, permissions, and native source directories.
3. A clean native project is created in `.wefter/native/android` or `.wefter/native/ios` based on the templates in `shells/`.
4. Native Kotlin and Swift files from each plugin are copied into the project.
5. `AndroidManifest.xml` permissions, Gradle dependencies, and iOS `Info.plist` usage keys are merged.
6. A typed registry (`GeneratedRegistry.kt` on Android, `GeneratedRegistry.swift` on iOS) is emitted so the native bridge can route calls directly without reflection.
7. Compiled web assets from `webDir` are copied into the native asset bundle.

If custom native configuration is required that cannot be expressed through plugins or `wefter.config.json`, run `wefter eject`. This copies the native shells to `android/` and `ios/` at the project root and transfers ownership of the build files to the developer.

## Programmatic API

Core CLI actions are exported as a TypeScript library for programmatic orchestration and scripting:

```ts
import { sync, buildApp, runAllChecks } from "@wefterjs/cli";

// Run doctor diagnostics programmatically
const doctorResults = await runAllChecks();

// Run synchronization
await sync(process.cwd(), { updateLock: false });

// Build a signed release for both platforms
const results = await buildApp(process.cwd(), ["android", "ios"], {
  release: true,
  buildNumber: 42,
});
for (const result of results) console.log(result.platform, result.primary.path);
```

## Development

```bash
pnpm dev     # runs the CLI binary directly from TypeScript source via tsx
pnpm build   # compiles TypeScript via tsc
pnpm test    # executes CLI test suites with Vitest
```

## License

[MIT](../../LICENSE) © 2026 Sandip Ghimire
