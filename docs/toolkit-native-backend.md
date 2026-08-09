# Toolkit Native Backend Implementation Research

## Decision

Add a standalone x86 C++ bridge that controls Plants vs. Zombies through Win32 process APIs and short-lived remote calls. Keep the existing JavaScript graph executor as the only implementation of branching, loops, waits, timeouts, and sun gating. Keep rpze as an optional compatibility backend.

## Source baseline

- PvZ Toolkit source: `lmintlcx/pvztoolkit`, local commit `99fcdecf53f80bd02d784eee243fa5b12a9e59c1`.
- Target game: Plants vs. Zombies `1.0.0.1051 EN`.
- PE timestamp used by PvZ Toolkit for this build: `0x49ECF563`.
- PvZ Toolkit is GPLv3. The new bridge can therefore reuse its implementation if the resulting source is distributed under compatible terms.

The bridge does not need FLTK. It only needs the Windows API, a JSON library, and the small process/memory/remote-code portions of the Toolkit implementation.

## Build target

- Visual Studio 2022 x86 compiler.
- C++17.
- Console executable: `native/bin/aize_toolkit_bridge.exe`.
- JSON Lines over stdin/stdout.
- No injected persistent DLL and no shared-memory mutex.

Build as x86 so generated addresses, pointers, and calling conventions match the 32-bit game directly. A 64-bit controller is technically possible, but x86 removes avoidable pointer-width and assembler complexity.

## Process session

Attach by explicit PID where possible. When no PID is supplied, enumerate `PlantsVsZombies.exe` and reject ambiguous multiple matches.

Record both:

- process ID;
- process creation time.

Every mutating operation verifies both values. This prevents accidentally attaching to a newly started process that reused the same PID.

Open the process with the minimum required rights:

```text
PROCESS_QUERY_INFORMATION
PROCESS_VM_READ
PROCESS_VM_WRITE
PROCESS_VM_OPERATION
PROCESS_CREATE_THREAD
PROCESS_SYNCHRONIZE
```

Version detection must read the PE header from the remote process. The supported profile is selected only when the PE timestamp equals `0x49ECF563`. Key function prologues should also be checked before the first remote call.

## 1.0.0.1051 EN profile

### Root pointers

```text
LawnApp* global               0x006A9EC0
LawnApp::Board                +0x768
Board::Challenge              +0x160
LawnApp::gameMode             +0x7F8
LawnApp::gameUI               +0x7FC
LawnApp::frameDuration        +0x454
```

I, Zombie Endless is game mode `70`. A usable board requires a non-null Board pointer and UI state `2` or `3`.

### Board values

```text
sun                           +0x5560
mainCounter                   +0x5568
gameTime                      +0x556C
scene                         +0x554C
```

Use `gameTime` for script centiseconds and spawn elapsed conditions. `mainCounter` is useful for diagnostics but is not the executor clock.

### DataArray headers

```text
Zombie DataArray              Board +0x90
Plant DataArray               Board +0xAC
GridItem DataArray            Board +0x11C

DataArray.data                +0x00
DataArray.maxLength           +0x04
DataArray.nextIndex           +0x0C
DataArray.objectCount         +0x10
DataArray.nextRank            +0x14
```

Toolkit Native snapshots also expose each live plant's `arrayIndex`, `objectRank`, and absolute `memoryAddress`. Since plant objects are fixed-size `0x14C` DataArray entries, lower `arrayIndex` and lower `memoryAddress` represent an earlier plant slot.

Plant timing fields follow the RPZE structure offsets: `stateCountdownCs` at `+0x54`, `generateCountdownCs` at `+0x58`, `maxGenerateCountdownCs` at `+0x5C`, and `launchCountdownCs` at `+0x90`.

## Batch verification

Interactive single execution continues to use Toolkit Native. Native batch verification uses a separate RPZE bridge by default so that `Controller.start_jump_frame()` and `skip_frames()` directly advance game logic without waiting for the normal frame interval. Every trial calls `start(formation)` again, clears the previous board state, and restores `formation.initialSun` before any zombie is placed.

The batch bridge can be overridden with `IZE_BATCH_COMMAND` and `IZE_BATCH_ARGS`. The default command is `.python311\\python.exe` with `native/rpze_bridge.py`.

Every object stores a four-byte identity at the end of its structure:

```text
uint16 index
uint16 rank
```

The stable identity is `(index, rank)`, not the object address alone.

### Zombie layout

```text
size                          0x15C
row                           +0x1C
type                          +0x24
status                        +0x28
x                             +0x2C
timeSinceSpawn                +0x60
bodyHp                        +0xC8
armor1Hp                      +0xD0
armor2Hp                      +0xDC
dead                          +0xEC
id                            +0x158
```

The AIZE zombie HP condition should use total remaining combat HP:

```text
max(0, bodyHp) + max(0, armor1Hp) + max(0, armor2Hp)
```

### Plant layout

```text
size                          0x14C
row                           +0x1C
type                          +0x24
col                           +0x28
hp                            +0x40
maxHp                         +0x44
dead                          +0x141
squished                      +0x142
asleep                        +0x143
id                            +0x148
```

A plant is alive when both `dead` and `squished` are false.

### GridItem layout

```text
size                          0xEC
type                          +0x08
col                           +0x10
row                           +0x14
brainCounter                  +0x18
dead                          +0x20
id                            +0xE8
```

An I, Zombie brain has type `12`. `goal.reached` is true when none of the target rows has a live type-12 GridItem.

### Challenge values

```text
endless stage, zero based     Challenge +0x6C
```

## Remote call engine

Reuse the Toolkit model without a persistent injected module:

1. Generate a short x86 instruction buffer.
2. Allocate remote executable memory with `VirtualAllocEx`.
3. Relocate relative `CALL` instructions.
4. Write the code with `WriteProcessMemory`.
5. Run it with `CreateRemoteThread`.
6. Wait with a finite timeout, initially five seconds.
7. Read the thread exit code when useful.
8. Close the thread handle and release remote memory.

Never use an infinite wait. A timed-out remote call returns a hard backend error and prevents subsequent mutation until the session is revalidated.

The remote stub must preserve nonvolatile registers when calling game functions and must follow each target function's actual cleanup convention. Calling conventions are encoded in the version profile operation implementation, not guessed by a generic caller.

## Required game operations

### Place an I, Zombie plant

Preferred function:

```text
Challenge::IZombiePlacePlantInSquare  0x0042A660
```

Calling sequence:

```asm
push ebx
push edi
mov ebx, row
push col
push plantType
mov edi, challenge
call 0x0042A660
pop edi
pop ebx
ret
```

Capture `PlantDataArray.nextIndex` before the call. On success, that slot contains the new plant and its `(index, rank)` identity can be read immediately.

This is preferable to generic `PutPlant` followed by a separate I, Zombie setup call because it matches the mode's native placement path.

### Place an I, Zombie zombie

Function:

```text
Challenge::IZombiePlaceZombie         0x0042A0F0
```

Calling sequence:

```asm
mov eax, row
push col
push zombieType
mov ecx, challenge
call 0x0042A0F0
ret
```

Capture `ZombieDataArray.nextIndex` before the call. The new zombie occupies that slot. Read and store `(index, rank)` after the call and map it to the script zombie ID.

### Clear the board

Required primitives:

```text
Plant::Die                       0x004679B0
GridItem::GridItemDie            0x0044D000
Board::ProcessDeleteQueue        0x0041BAD0
```

Zombies can initially be killed by writing status `3`, matching PvZ Toolkit. For deterministic formation replacement, the implementation should subsequently process the delete queue and verify zero live zombies before placing the new formation.

Clear live plants and all GridItems that interfere with I, Zombie setup, especially brains of type `12`. Do not reset DataArray internals by direct writes in the first implementation; use native deletion paths and postcondition checks.

### Initialize brains

Preferred implementation:

```text
Challenge::IZombieInitLevel            0x0042A890
```

It creates five brains and a randomized default I, Zombie formation. Therefore it is appropriate after advancing a completed round, but not as the final step of applying a user formation unless the generated plants are cleared afterward.

For formation application, use this order:

1. clear zombies, plants, and relevant GridItems;
2. call `IZombieInitLevel`;
3. clear only the plants generated by the initializer;
4. place the submitted plants;
5. set submitted sun;
6. verify exactly five brains and exact plant layout.

This reuses the game's own brain initialization and avoids manually reconstructing render fields.

### Advance round

```text
Challenge::PuzzleNextStageClear        0x00429E50
Challenge::IZombieInitLevel            0x0042A890
```

The original game reloads the Challenge pointer between these calls. The remote stub must do the same:

```asm
push edi
mov edi, [0x006A9EC0]
mov edi, [edi + 0x768]
mov edi, [edi + 0x160]
call 0x00429E50

mov eax, [0x006A9EC0]
mov eax, [eax + 0x768]
mov eax, [eax + 0x160]
push eax
call 0x0042A890
pop edi
ret
```

`IZombieInitLevel` removes its own four-byte argument. Do not adjust the stack again after the call.

Postconditions:

- endless stage increased by one;
- five live brains exist;
- Board and Challenge pointers are valid;
- PID and process creation time are unchanged.

### Auto collect

```text
address                       0x0043158F
enabled opcode                0xEB
disabled opcode               0x75
```

Validate that the current byte is one of the expected opcodes before writing.

## Formation transaction

`start(formation)` is a transaction with postconditions:

1. validate session, version, mode, Board, and Challenge;
2. kill all zombies;
3. delete all plants;
4. delete relevant GridItems;
5. call `IZombieInitLevel`;
6. delete initializer-generated plants;
7. place submitted plants through the I, Zombie function;
8. write submitted sun;
9. read the board back;
10. reject unless plants, sun, and five brains exactly match.

The transaction does not restart the game and does not change PID.

## Snapshot contract

The native bridge should return the existing adapter shape:

```json
{
  "timeCs": 123,
  "sun": 150,
  "plants": [
    {"row": 1, "col": 1, "code": "h", "hp": 300, "alive": true}
  ],
  "zombies": [
    {"id": "n1_z1", "row": 1, "x": 612.0, "hp": 640, "alive": true, "spawnedAtCs": 20}
  ],
  "targetRowsCompleted": [],
  "goalReached": false,
  "endlessRound": 1
}
```

The JavaScript condition evaluator can remain unchanged.

## Timing model

The Toolkit backend does not stop or jump the main loop. `step(cs)` waits until remote `Board::gameTime` advances by the requested amount, polling every 5-10 milliseconds and checking process liveness.

If the game is paused, minimized with background execution disabled, or showing a modal screen, `step` eventually returns a timeout that identifies the stalled game clock.

## RPC methods

The bridge implements the same methods as the rpze bridge:

```text
ping
start
spawn
step
snapshot
advanceRound
extractFormation
autoCollectStatus
setAutoCollect
close
```

Recommended diagnostic additions:

```text
connect
status
readProfile
```

`close` only releases the bridge's process handle. It never terminates the game.

## JavaScript integration

Generalize the current RPC configuration:

```text
IZE_ADAPTER=toolkit | rpze | simulator
IZE_TOOLKIT_COMMAND=native/bin/aize_toolkit_bridge.exe
IZE_RPZE_COMMAND=D:/Code/aize/.python311/python.exe
IZE_RPZE_ARGS=["native/rpze_bridge.py"]
```

Both native backends can use the existing `JsonRpcAdapter`. The service should treat `toolkit` and `rpze` as persistent native adapters and use `simulator` only when explicitly selected.

## Implementation milestones

### Milestone 1: read-only bridge

- x86 CMake target;
- JSON-line transport;
- attach and version validation;
- status, snapshot, and formation extraction;
- tests for pointer-chain and DataArray parsing.

Acceptance: repeatedly start and stop the bridge 100 times against one unchanged game PID without affecting the game.

### Milestone 2: formation writer

- remote call engine;
- clear board;
- initialize brains;
- place all supported plants;
- set sun;
- exact read-back validation.

Acceptance: apply ten different formations sequentially without restarting the game.

### Milestone 3: zombie execution

- zombie aliases and costs;
- native placement;
- `(index, rank)` tracking;
- zombie and plant condition snapshots;
- real-time `step`.

Acceptance: execute the current visual scripts, including dead, HP threshold, placed, and elapsed triggers.

### Milestone 4: continuous rounds

- direct next-round transition;
- five-brain postcondition;
- no reward collection;
- carried sun between rounds;
- PID and creation-time continuity checks.

Acceptance: five-round smoke test, then 20-round and 100-round endurance tests with the same PID.

### Milestone 5: backend selection

- UI/backend status display;
- Toolkit Native as default;
- rpze as optional compatibility backend;
- backend-specific health diagnostics and error messages.

## Confirmed feasibility

A read-only proof was run against the current game process using only `OpenProcess` and `ReadProcessMemory`, without rpze. It successfully read:

```text
mode                          70
UI                            3
sun                           150
round                         1
plants                        25
zombies                       0
brains                        rows 1,2,3,4,5
```

The current machine also has a working Visual Studio 2022 x86 C++ compiler, so no additional compiler installation is required.

## Main risks

1. Remote call mistakes can crash the game. Every function needs an explicit version-specific stub and byte-signature validation.
2. `CreateRemoteThread` can hang inside a game function. Always use finite timeouts and mark the session unsafe after timeout.
3. Board replacement is not atomic. Keep the mutation sequence short and verify the final state before allowing script execution.
4. Zombie slots are reused. Always validate both index and rank.
5. Game modal screens stop normal progress. Detect UI and game-clock stalls and report them directly.
6. The existing generic `rpc` configuration conflates backend type and transport. Refactor configuration before making Toolkit Native the default.
