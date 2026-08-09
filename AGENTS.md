# AGENTS.md

This file contains repository-level instructions for coding agents working on AIZE Suite. Its scope is the entire repository unless a more specific `AGENTS.md` exists in a subdirectory.

## Project summary

AIZE Suite is a Windows-focused development toolkit for Plants vs. Zombies I, Zombie Endless. It includes:

- a browser formation and visual execution editor;
- a JSON execution language and graph executor;
- a deterministic simulator for tests;
- an x86 C++ Toolkit Native bridge;
- an optional Python 3.11/RPZE bridge;
- a native IZE calculator;
- SQLite storage for formally verified solutions.

The supported game profile is Plants vs. Zombies English `1.0.0.1051`. Native memory layouts and remote calls are version-specific.

## Development environment

- Host: 64-bit Windows 10 or Windows 11.
- Shell: PowerShell is preferred for repository commands.
- Node.js: version 24 or newer.
- JavaScript: native ESM; there are currently no third-party npm runtime dependencies.
- Native bridge: Visual Studio 2022, MSVC v143, Windows SDK, CMake 3.15+, C++17, `Win32`/x86 target.
- Optional RPZE bridge: CPython 3.11, `rpze==0.2.3`, `keystone-engine==0.9.2`.

Do not assume the project-local `.python311` directory exists in a clean clone. It is a maintainer runtime and is excluded from Git.

## Important commands

Run focused checks first, then the complete suite when the change is ready:

    node --check <changed-javascript-file>
    node --test test/<relevant-test>.test.js
    npm run check
    npm test

Native builds:

    npm run build:native
    npm run build:ize-calculator

Simulator development server:

    $env:IZE_ADAPTER = "simulator"
    npm start

The local HTTP endpoint defaults to `http://127.0.0.1:1437`.

## Architecture boundaries

- `src/domain/`: pure formation, language, condition, timing, and execution rules. Avoid filesystem, HTTP, process, or game-bridge concerns here.
- `src/application/`: orchestration and use-case workflows.
- `src/adapters/`: simulator and JSON-line RPC adapters.
- `src/infrastructure/`: SQLite, runtime configuration, native calculator integration, and other I/O concerns.
- `src/server.js`: HTTP boundary and static-file serving. Keep business rules out of routes.
- `public/`: browser UI. Use native browser APIs and the existing component/module patterns.
- `native/toolkit_bridge/`: version-specific x86 C++ game bridge.
- `native/ize_calculator/`: native calculator executable.
- `native/rpze_bridge.py`: optional RPZE JSON-line bridge.
- `test/`: unit and HTTP integration coverage.

Keep the JavaScript graph executor as the source of truth for branching, loops, waits, node priority, timeouts, sun gating, and success conditions. Native bridges should expose game operations and snapshots rather than duplicate execution-language policy.

## Coding conventions

- Match the existing code style: two-space indentation, semicolons, double-quoted JavaScript strings, and concise functions.
- Prefer Node built-ins over adding dependencies.
- Keep changes minimal and focused; do not refactor unrelated modules.
- Preserve public API and execution-language compatibility unless the task explicitly requires a breaking change.
- Validate input at HTTP, CLI, database-import, and native RPC boundaries.
- Use `AppError` for expected domain/API failures.
- Keep browser-facing text readable in Chinese. Save source files as UTF-8 without a BOM.
- Do not hardcode developer-specific absolute paths. Use environment variables or `config/runtime.json`.
- Do not add generated binaries, portable runtimes, databases, logs, browser profiles, or research scratch directories to Git.

## Execution semantics that must be preserved

- Visual nodes are evaluated from top to bottom; the first eligible node has priority when sun is limited.
- A node without an explicit sun condition defaults to the zombie's cost.
- Bundled nodes use the first node's placement conditions and require enough sun for the complete bundle.
- Placement delay rechecks all conditions when the delay expires.
- The execution timeout applies to the complete run, not independently to each zombie.
- Success is based on the target rows encoded in the formation, not merely on all nodes having spawned.
- Optional or branch-only nodes must not block success after the target rows are complete.
- Rush/current-field execution must not reset the board or replace the active PVZ process.
- Batch verification must restore initial sun for every trial and retain jump-frame acceleration where precise timing does not require `1cs` polling.
- Formal database admission requires at least 196 successes in 200 trials.

Add or update tests whenever changing these rules.

## Native bridge safety

Native code uses process memory access and remote game calls. Treat this as high-risk code.

- Do not change addresses, structure offsets, calling conventions, or injected assembly without checking the `1.0.0.1051 EN` profile and adding targeted tests or a documented real-game verification.
- Always build the native bridge as `Win32`/x86.
- Do not close or restart a visible user-owned `PlantsVsZombies.exe` unless the user explicitly asks.
- Hidden AIZE-owned batch processes may be stopped during cleanup; preserve the foreground game process.
- When multiple PVZ processes exist, prefer an explicit PID or the unique visible-window process. Never select an arbitrary process.
- Acquire the current PID immediately before non-performance-critical operations because users may restart the game at any time.
- Do not run real-game tests automatically for documentation-only or pure-domain changes.
- Do not tell users to disable antivirus globally. Explain that the native bridge behaves like a game modifier and recommend source builds and hash verification.

## Database rules

- The active database uses SQLite WAL mode. Never distribute or collect only a live `aize.db` file because committed data may still be in `aize.db-wal`.
- Use `SolutionDatabase.exportTo()` or `node src/cli.js export-db <output.db>` to create a consistent single-file snapshot.
- User-facing exports omit `execution_runs` by default.
- Do not commit `data/`, SQLite files, WAL/SHM files, or user databases.
- Preserve the unique solution identity based on canonical plant formation plus target rows.
- Do not weaken formal verification requirements to make ingestion faster.

## UI requirements

- Keep the two-column workstation usable on common desktop resolutions and preserve the responsive single-column layout.
- Avoid full-screen pickers for small selections; use contextual panels where existing UI patterns do so.
- Do not add continuous high-frequency status polling that can interfere with precise execution timing.
- Prefer explicit loading/disabled states for operations that touch the game or filesystem.
- Database export uses the browser directory picker and should remain a single user-facing database operation unless a task explicitly adds more database management UI.

## Files that must stay local

The root `.gitignore` excludes these intentionally:

- `.python311/`, `.venv/`, and `node_modules/`;
- `build/` and native build output;
- `data/` and SQLite sidecar files;
- `config/runtime.json`;
- `.test-data/`, `.edge-e2e/`, `.research/`, and `.tmp-*` directories;
- logs, PID files, private prompts, and local office temporary files.

Do not use force-add to bypass these exclusions without explicit maintainer approval.

## Documentation and release notes

- Update `README.md` when environment requirements, startup commands, supported game versions, or public configuration changes.
- Update the relevant file under `docs/` for execution-language, timing, database, or native-backend design changes.
- Release packaging is maintainer-only and depends on local portable runtimes and manual assets that are not part of a clean source clone.
- Plant artwork provenance is documented in `public/assets/plants/SOURCE.md`; review redistribution rights before a public release.
- The repository is licensed under GNU GPL v3.0. Do not replace or alter the license without explicit maintainer approval.

## Git workflow

- The active development branch is `dev`.
- Do not commit, push, rewrite history, create tags, or change remotes unless explicitly requested.
- Before handing off, report changed files and the exact validation commands run.
