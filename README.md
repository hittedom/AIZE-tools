# AIZE Suite

[English](README.md) | [简体中文](README_CN.md)

AIZE Suite is a developer-oriented toolkit for Plants vs. Zombies **I, Zombie Endless**. It provides a browser-based formation editor, a graph/JSON execution language, native game bridges, accelerated verification workflows, and a SQLite solution database.

The project does **not** include the Plants vs. Zombies executable and does not provide an automatic solver. Users must own a compatible copy of the game.

## Project status

- Primary target: Plants vs. Zombies English `1.0.0.1051` (`PlantsVsZombies.exe`).
- Host operating system: 64-bit Windows 10 or Windows 11.
- Native game process: 32-bit; native bridge binaries must be built for `Win32`/x86.
- Default web address: `http://127.0.0.1:1437`.
- Default backend: Toolkit Native.
- Optional compatibility backend: RPZE.
- Simulator backend: available for development and deterministic regression tests; it is not a frame-accurate replacement for the game.

## Environment requirements

### Required for web development and tests

| Component | Required version | Notes |
| --- | --- | --- |
| Windows | Windows 10/11 x64 | Native integration uses Win32 process APIs. |
| Node.js | `>= 24` | The repository currently uses Node.js `24.16.0` and the built-in `node:sqlite` module. |
| npm | Bundled with Node.js | There are currently no third-party npm runtime dependencies. |
| Git | Recent version | Required for source control only. |

### Required for Toolkit Native builds

| Component | Required version | Notes |
| --- | --- | --- |
| Visual Studio | Visual Studio 2022 | Install **Desktop development with C++**. |
| MSVC toolset | v143 | The bridge is compiled as C++17. |
| Windows SDK | Windows 10 or 11 SDK | Required by the Win32 process APIs. |
| CMake | `>= 3.15` | The current development machine uses `3.31.0-rc1`. |

### Optional RPZE backend

| Component | Tested version | Notes |
| --- | --- | --- |
| CPython | `3.11.9` x64 | RPZE integration is maintained against Python 3.11. |
| rpze | `0.2.3` | Used by `native/rpze_bridge.py`. |
| keystone-engine | `0.9.2` | Assembly dependency used by RPZE. |

Create and activate a Python 3.11 environment, then install the optional backend:

    py -3.11 -m venv .venv
    .venv\Scripts\python.exe -m pip install --upgrade pip
    .venv\Scripts\python.exe -m pip install rpze==0.2.3 keystone-engine==0.9.2

If package downloads require a local proxy:

    .venv\Scripts\python.exe -m pip install --proxy http://127.0.0.1:7900 rpze==0.2.3 keystone-engine==0.9.2

## Getting started

Clone the repository and verify the JavaScript code without connecting to the game:

    git clone <repository-url>
    cd aize
    npm test
    npm run check

Run the web application with the simulator backend:

    $env:IZE_ADAPTER = "simulator"
    npm start

Open `http://127.0.0.1:1437` in Microsoft Edge or Google Chrome.

## Building the native backends

Build the Toolkit Native bridge as a 32-bit executable:

    npm run build:native

Build the native IZE calculator:

    npm run build:ize-calculator

Generated executables are written to `native/bin/` and are intentionally excluded from Git.

The equivalent CMake commands are:

    cmake -S native/toolkit_bridge -B native/toolkit_bridge/build -G "Visual Studio 17 2022" -A Win32
    cmake --build native/toolkit_bridge/build --config Release
    cmake -S native/ize_calculator -B native/ize_calculator/build -G "Visual Studio 17 2022" -A Win32
    cmake --build native/ize_calculator/build --config Release

## Running against the game

1. Build `native/bin/aize_toolkit_bridge.exe`.
2. Start a compatible `PlantsVsZombies.exe` and enter I, Zombie Endless.
3. Start AIZE:

       $env:IZE_ADAPTER = "toolkit"
       npm start

4. Open the web UI and select the game executable when requested.

The native backend is version-specific. Memory addresses and remote call conventions currently target PVZ English `1.0.0.1051`; other versions may crash or return invalid data.

## RPZE backend

To use RPZE for the current-game bridge:

    $env:IZE_ADAPTER = "rpze"
    $env:IZE_RPZE_COMMAND = "$PWD\.venv\Scripts\python.exe"
    $env:IZE_RPZE_ARGS = '["native/rpze_bridge.py"]'
    npm start

The current-game, maintenance, and batch bridges can be configured independently through environment variables.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | Local HTTP port | `1437` |
| `IZE_ADAPTER` | `toolkit`, `rpze`, or `simulator` | `toolkit` |
| `PVZ_PATH` | Absolute path to `PlantsVsZombies.exe` | Loaded from `config/runtime.json` when configured |
| `PVZ_PID` | Explicit game process ID | Automatic visible-process selection |
| `AIZE_DATABASE_FILE` | SQLite database path | `data/aize.db` |
| `AIZE_CONFIG_FILE` | Runtime configuration file | `config/runtime.json` |
| `IZE_TOOLKIT_COMMAND` | Toolkit Native executable | `native\bin\aize_toolkit_bridge.exe` |
| `IZE_RPZE_COMMAND` | Python executable used for RPZE | Project-local Python path when configured |
| `IZE_RPZE_ARGS` | JSON array of RPZE bridge arguments | `["native/rpze_bridge.py"]` |
| `IZE_BATCH_COMMAND` | Batch verification bridge command | RPZE Python command for jump-frame verification |
| `IZE_BATCH_ARGS` | JSON array of batch bridge arguments | `["native/rpze_bridge.py"]` |
| `IZE_MAINTENANCE_COMMAND` | Field-reset/maintenance bridge command | Backend-dependent |

Local machine paths in `config/runtime.json`, SQLite databases, logs, generated binaries, portable runtimes, and test artifacts are excluded from Git.

## Database export

The web UI can export a consistent single-file SQLite snapshot. The export uses SQLite's online backup API, includes committed WAL data and the `solution_candidates` table, and omits local execution history. Successful single executions and accepted multi-trial verifications are recorded as candidates; only records with identical formation, script, required sun, and minimum initial sun are deduplicated.

The same operation is available from the CLI:

    node src/cli.js export-db build/aize-solutions.db

Use `--include-runs` only for maintainer backups:

    node src/cli.js export-db build/aize-full.db --include-runs

## Useful commands

| Command | Description |
| --- | --- |
| `npm start` | Start the local web server. |
| `npm test` | Run the complete Node.js test suite. |
| `npm run check` | Run JavaScript syntax checks. |
| `npm run build:native` | Build the x86 Toolkit Native bridge. |
| `npm run build:ize-calculator` | Build the x86 IZE calculator. |
| `npm run demo` | Run the example formation and script. |
| `node src/cli.js validate <script.json>` | Validate execution-language JSON. |
| `node src/cli.js formation <formation.txt>` | Parse and normalize a formation. |
| `node src/cli.js export-db <output.db>` | Export verified solutions. |

## Repository layout

- `src/domain/`: formation parsing, execution language, conditions, and executor logic.
- `src/application/`: application service and orchestration.
- `src/adapters/`: simulator and JSON-line RPC adapters.
- `src/infrastructure/`: SQLite, runtime configuration, and calculator integration.
- `public/`: browser UI and visual node editor.
- `native/toolkit_bridge/`: x86 C++ Toolkit Native bridge.
- `native/ize_calculator/`: native IZE calculator.
- `native/rpze_bridge.py`: optional RPZE JSON-line bridge.
- `test/`: unit and HTTP integration tests.
- `docs/`: architecture, API, timing, and backend design notes.
- `scripts/`: research, ingestion, packaging, and verification utilities.

## Security and legal notes

- Native backends use `OpenProcess`, `ReadProcessMemory`, `WriteProcessMemory`, and remote game calls. Security products may classify compiled bridges as game modifiers or process-injection tools.
- Do not disable antivirus protection globally. Build from source and verify hashes for distributed binaries.
- The repository must not contain the Plants vs. Zombies executable, user game files, private databases, or portable Python/Node runtimes.
- Plant card images under `public/assets/plants/` are documented in `public/assets/plants/SOURCE.md`. Review artwork redistribution rights before making a public release.
- AIZE Suite is licensed under the GNU General Public License v3.0. See `LICENSE` for the complete terms.

## Documentation

Start with:

- `docs/design.md`
- `docs/api.md`
- `docs/toolkit-native-backend.md`
- `docs/timing-config.md`
