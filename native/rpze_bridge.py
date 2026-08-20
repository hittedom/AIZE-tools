"""PVZ 1.0.0.1051 <-> AIZE JSON-line bridge using rpze 3.x."""
from __future__ import annotations

import csv
import ctypes
import io
import json
import os
import subprocess
import sys
import time
from contextlib import nullcontext
from typing import Any

from rpze.basic import asm
from rpze.basic.inject import ConnectedContext, InjectedGame, close_by_pids, inject
from rpze.iztest.consts import plant_abbr_to_type, zombie_abbr_to_type
from rpze.iztest.operations import enter_ize
from rpze.structs.game_board import get_board
from rpze.structs.griditem import GriditemType
from rpze.structs.zombie import ZombieStatus, ZombieType
from rpze.rp_extend import Controller

GAME_PATH = os.environ.get(
    "PVZ_PATH",
    r"C:\Program Files (x86)\pvz\Plants_Vs_Zombies_V1.0.0.1051_EN\PlantsVsZombies.exe",
)


def hide_process_windows(pid: int) -> None:
    if os.name != "nt":
        return
    user32 = ctypes.windll.user32

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def hide_window(hwnd: int, _: int) -> bool:
        window_pid = ctypes.c_ulong()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(window_pid))
        if window_pid.value == pid:
            user32.ShowWindow(hwnd, 0)
        return True

    user32.EnumWindows(hide_window, 0)
PLANT_TO_CODE = {plant_type: code for code, plant_type in plant_abbr_to_type.items() if plant_type is not None}
ZOMBIE_ALIASES = {
    "imp": "xg", "cone": "lz", "conehead": "lz", "pole": "cg", "pole_vaulting": "cg",
    "bucket": "tt", "buckethead": "tt", "bungee": "bj", "digger": "kg", "ladder": "tz",
    "football": "gl", "dancer": "ww", "dancing": "ww",
}
ZOMBIE_COSTS = {"xg": 50, "lz": 75, "cg": 75, "tt": 125, "bj": 125, "kg": 125, "tz": 150, "gl": 175, "ww": 350}
ZOMBIE_TO_NAME = {
    ZombieType.imp: "imp", ZombieType.conehead: "cone", ZombieType.pole_vaulting: "pole",
    ZombieType.buckethead: "bucket", ZombieType.bungee: "bungee", ZombieType.digger: "digger",
    ZombieType.ladder: "ladder", ZombieType.football: "football", ZombieType.dancing: "dancer",
}
AUTO_COLLECT_ADDRESS = 0x0043158F


def list_pvz_pids() -> list[int]:
    output = subprocess.check_output(
        ["tasklist", "/FI", "IMAGENAME eq PlantsVsZombies.exe", "/FO", "CSV", "/NH"],
        text=True,
        encoding="mbcs",
        errors="replace",
    )
    return [int(row[1]) for row in csv.reader(io.StringIO(output)) if row and row[0].lower() == "plantsvszombies.exe"]


def find_pid() -> int | None:
    configured = os.environ.get("PVZ_PID")
    pids = list_pvz_pids()
    if not pids:
        return None
    selected = int(configured) if configured else max(pids)
    if selected not in pids:
        raise RuntimeError("The configured PVZ_PID does not identify a running PlantsVsZombies.exe process")
    for pid in pids:
        if pid != selected:
            close_by_pids((pid,))
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline and any(pid != selected for pid in list_pvz_pids()):
        time.sleep(0.02)
    return selected


class RpzeBackend:
    def __init__(self) -> None:
        self.mode = os.environ.get("AIZE_RPZE_MODE", "current")
        self.owns_process = self.mode == "test"
        if self.owns_process:
            self.game = InjectedGame(GAME_PATH, close_when_exit=False)
            enter_ize(self.game.controller)
            hide_process_windows(self.game.controller.pid)
        else:
            pid = find_pid()
            if pid is None:
                raise RuntimeError("No running PlantsVsZombies.exe process was found")
            try:
                controller = Controller(pid)
                with ConnectedContext(controller):
                    controller.get_p_board()
            except Exception as exc:
                if "already been connected" in str(exc):
                    raise RuntimeError("The PVZ rpze bridge is already connected by another process; close the old AIZE server first") from exc
                controller = inject([pid], set_console=False)[0]
            self.game = InjectedGame(controller, close_when_exit=False)
        self.controller = self.game.controller
        self.board = None
        self.formation: dict[str, Any] | None = None
        self.zombie_ids: dict[str, tuple[int, int]] = {}
        self.zombie_spawn_times: dict[str, int] = {}
        self.start_game_time = 0
        self.next_board_ready = False
        self.requested_speed = 0
        self.persistent_jump_context: ConnectedContext | None = None
        if self.owns_process:
            self.persistent_jump_context = ConnectedContext(self.controller, ensure_jump_frame=True)
            self.persistent_jump_context.__enter__()

    def connected(self, ensure_jump_frame: bool = True):
        if self.persistent_jump_context is not None:
            return nullcontext(self.controller)
        return ConnectedContext(self.controller, ensure_jump_frame=ensure_jump_frame)

    def _has_ize_board(self) -> bool:
        with self.connected(False) as controller:
            return (
                controller.read_i32(0x6A9EC0, 0x7F8) == 70
                and bool(controller.read_u32(0x6A9EC0, 0x768))
            )

    def _ensure_ize_board(self) -> bool:
        if self._has_ize_board():
            return False
        enter_ize(self.controller)
        if not self._has_ize_board():
            raise RuntimeError("Failed to enter I, Zombie Endless")
        return True

    def _jump_to_next_ize_round(self, completed_round: int) -> int:
        code = """
            push edi
            mov edi, [0x6A9EC0]
            mov edi, [edi + 0x768]
            mov edi, [edi + 0x160]
            call 0x00429E50
            mov edi, [0x6A9EC0]
            mov edi, [edi + 0x768]
            mov edi, [edi + 0x160]
            push edi
            call 0x0042A890
            pop edi
            ret
        """
        with self.connected(False) as controller:
            if not asm.run(code, controller):
                raise RuntimeError(f"Failed to jump after round {completed_round + 1}")
            self.board = get_board(controller)
            next_round = self.board.challenge_survival_stage
            brain_count = sum(
                1 for item in ~self.board.griditem_list
                if item.type_ is GriditemType.brain and not item.is_dead
            )
        if next_round <= completed_round:
            raise RuntimeError(f"Round did not advance: {completed_round + 1} -> {next_round + 1}")
        if brain_count != 5:
            raise RuntimeError(
                f"Round {next_round + 1} was not initialized: expected 5 brains, found {brain_count}"
            )
        return next_round

    def start(self, formation: dict[str, Any]) -> dict[str, Any]:
        self.formation = formation
        self.zombie_ids.clear()
        self.zombie_spawn_times.clear()
        entered = self._ensure_ize_board()
        if self.mode != "test" and not entered and not self.next_board_ready:
            current_board = get_board(self.controller)
            brains = [item for item in ~current_board.griditem_list if item.type_ is GriditemType.brain and not item.is_dead]
            if not brains:
                self._jump_to_next_ize_round(current_board.challenge_survival_stage)
        self.next_board_ready = False
        with self.connected() as controller:
            self.board = get_board(controller)
            board = self.board
            board.plant_list.free_all().reset_stack()
            board.zombie_list.free_all().reset_stack()
            board.projectile_list.free_all().reset_stack()
            board.griditem_list.free_all().reset_stack()
            for row, cells in enumerate(formation["plants"]):
                for col, code in enumerate(cells):
                    plant_type = plant_abbr_to_type.get(str(code).lower())
                    if plant_type is not None:
                        board.iz_new_plant(row, col, plant_type)
            for row in range(5):
                board.new_iz_brain(row)
            board.sun_num = int(formation["initialSun"])
            controller.skip_frames()
            self.start_game_time = board.game_time
        return {"ok": True, "pid": self.controller.pid}

    def attach(self, formation: dict[str, Any]) -> dict[str, Any]:
        self.formation = formation
        self.zombie_ids.clear()
        self.zombie_spawn_times.clear()
        self._ensure_ize_board()
        with self.connected(False) as controller:
            self.board = get_board(controller)
            self.start_game_time = self.board.game_time
        self.next_board_ready = False
        return {"ok": True, "sun": self.board.sun_num}

    def place_plants(self, formation: dict[str, Any]) -> dict[str, Any]:
        with self.connected() as controller:
            self.board = get_board(controller)
            board = self.board
            sun_before = board.sun_num
            board.plant_list.free_all().reset_stack()
            for row, cells in enumerate(formation["plants"]):
                for col, code in enumerate(cells):
                    plant_type = plant_abbr_to_type.get(str(code).lower())
                    if plant_type is not None:
                        board.iz_new_plant(row, col, plant_type)
            controller.skip_frames()
            if board.sun_num != sun_before:
                raise RuntimeError("Plant placement changed sun unexpectedly")
            if self._plant_codes() != formation["plants"]:
                raise RuntimeError("Submitted plants do not match the game board")
            if self.formation is None:
                self.formation = formation
            else:
                self.formation["plants"] = formation["plants"]
        return {"ok": True, "sun": sun_before}

    def reset_field(self, formation: dict[str, Any]) -> dict[str, Any]:
        self.formation = formation
        self.zombie_ids.clear()
        self.zombie_spawn_times.clear()
        self._ensure_ize_board()
        with self.connected() as controller:
            self.board = get_board(controller)
            board = self.board
            board.plant_list.free_all().reset_stack()
            board.zombie_list.free_all().reset_stack()
            board.projectile_list.free_all().reset_stack()
            board.griditem_list.free_all().reset_stack()
            for row, cells in enumerate(formation["plants"]):
                for col, code in enumerate(cells):
                    plant_type = plant_abbr_to_type.get(str(code).lower())
                    if plant_type is not None:
                        board.iz_new_plant(row, col, plant_type)
            brain_rows = sorted({int(row) for row in formation["targetRows"]})
            for row in brain_rows:
                board.new_iz_brain(row - 1)
            board.sun_num = int(formation["initialSun"])
            controller.skip_frames()
            self.start_game_time = board.game_time
            actual_brains = sorted(
                item.row + 1 for item in ~board.griditem_list
                if item.type_ is GriditemType.brain and not item.is_dead
            )
            if actual_brains != brain_rows:
                raise RuntimeError(f"Reset brains do not match target rows: expected {brain_rows}, found {actual_brains}")
            if self._plant_codes() != formation["plants"]:
                raise RuntimeError("Reset plants do not match the submitted formation")
            if board.sun_num != int(formation["initialSun"]):
                raise RuntimeError("Reset sun does not match the submitted initial sun")
        return {"ok": True, "pid": self.controller.pid, "sun": int(formation["initialSun"]), "brainRows": brain_rows}

    def advance_round(self) -> dict[str, Any]:
        assert self.board is not None
        with self.connected():
            completed_round = self.board.challenge_survival_stage
        next_round = self._jump_to_next_ize_round(completed_round)
        self.next_board_ready = True
        return {
            "ok": True,
            "completedRound": completed_round + 1,
            "nextRound": next_round + 1,
            "nextBoardBrains": 5,
            "giftDue": False,
            "giftClaimed": True,
        }

    def _plant_codes(self) -> list[list[str]]:
        assert self.board is not None
        plants = [["0"] * 5 for _ in range(5)]
        for plant in ~self.board.plant_list:
            if 0 <= plant.row < 5 and 0 <= plant.col < 5 and not plant.is_dead:
                plants[plant.row][plant.col] = PLANT_TO_CODE.get(plant.type_, str(int(plant.type_)))
        return plants

    def spawn(self, zombies: list[dict[str, Any]]) -> dict[str, Any]:
        assert self.board is not None
        with self.connected():
            prepared = []
            for zombie in zombies:
                alias = ZOMBIE_ALIASES.get(zombie["type"], zombie["type"])
                zombie_type = zombie_abbr_to_type.get(alias)
                if zombie_type is None:
                    return {"ok": False, "reason": f"Unsupported zombie type: {zombie['type']}"}
                prepared.append((zombie, alias, zombie_type))
            total_cost = sum(ZOMBIE_COSTS[alias] for _, alias, _ in prepared)
            before_sun = self.board.sun_num
            if total_cost > before_sun:
                return {"ok": False, "reason": f"Insufficient sun: need {total_cost}, current {before_sun}"}
            for zombie, _, zombie_type in prepared:
                placed = self.board.iz_place_zombie(int(zombie["row"]) - 1, int(zombie.get("col", 6)) - 1, zombie_type)
                self.zombie_ids[zombie["id"]] = placed.id.tpl()
                self.zombie_spawn_times[zombie["id"]] = self.board.game_time - self.start_game_time
            self.board.sun_num = before_sun - total_cost
        return {"ok": True, "cost": total_cost}

    def step(self, cs: int) -> dict[str, Any]:
        with self.connected() as controller:
            controller.skip_frames(int(cs))
        return {"ok": True}

    def step_snapshot(self, cs: int) -> dict[str, Any]:
        with self.connected() as controller:
            controller.skip_frames(int(cs))
        return self.snapshot()

    def snapshot(self) -> dict[str, Any]:
        assert self.board is not None and self.formation is not None
        with self.connected():
            plants = [{
                "row": plant.row + 1, "col": plant.col + 1, "code": PLANT_TO_CODE.get(plant.type_, str(int(plant.type_))),
                "hp": plant.hp, "alive": not plant.is_dead, "memoryAddress": plant.base_ptr,
            } for plant in ~self.board.plant_list]
            zombies = []
            executor_objects = set(self.zombie_ids.values())
            for custom_id, object_id in self.zombie_ids.items():
                zombie = self.board.zombie_list.find(*object_id)
                zombies.append({
                    "id": custom_id, "source": "executor", "type": ZOMBIE_TO_NAME.get(zombie.type_, "unknown") if zombie else "unknown",
                    "row": (zombie.row + 1) if zombie else 0, "x": zombie.x if zombie else -1,
                    "hp": sum(max(0, value) for value in (zombie.hp, zombie.accessories_hp_1, zombie.accessories_hp_2)) if zombie else 0,
                    "alive": bool(zombie and not zombie.is_dead),
                    "poleLanded": bool(zombie and zombie.type_ == ZombieType.pole_vaulting and zombie.status == ZombieStatus.pole_vaulting_walking),
                    "memoryAddress": zombie.base_ptr if zombie else 0,
                    "spawnedAtCs": self.zombie_spawn_times[custom_id],
                })
            for zombie in ~self.board.zombie_list:
                object_id = zombie.id.tpl()
                if zombie.is_dead or object_id in executor_objects:
                    continue
                zombies.append({
                    "id": f"external_{object_id[1]}_{object_id[0]}", "source": "external",
                    "type": ZOMBIE_TO_NAME.get(zombie.type_, "unknown"), "row": zombie.row + 1, "x": zombie.x,
                    "hp": sum(max(0, value) for value in (zombie.hp, zombie.accessories_hp_1, zombie.accessories_hp_2)),
                    "alive": True,
                    "poleLanded": bool(zombie.type_ == ZombieType.pole_vaulting and zombie.status == ZombieStatus.pole_vaulting_walking),
                    "memoryAddress": zombie.base_ptr, "spawnedAtCs": self.board.game_time - self.start_game_time,
                })
            brains = {item.row + 1 for item in ~self.board.griditem_list if item.type_ is GriditemType.brain and not item.is_dead}
            target_rows = [int(row) for row in self.formation["targetRows"]]
            completed = [row for row in target_rows if row not in brains]
            return {
                "timeCs": self.board.game_time - self.start_game_time, "sun": self.board.sun_num, "plants": plants, "zombies": zombies,
                "targetRowsCompleted": completed, "goalReached": len(completed) == len(target_rows),
                "endlessRound": self.board.challenge_survival_stage + 1,
            }

    def extract_formation(self) -> dict[str, Any]:
        with self.connected() as controller:
            self.board = get_board(controller)
            plants = self._plant_codes()
            brains = sorted(item.row + 1 for item in ~self.board.griditem_list if item.type_ is GriditemType.brain and not item.is_dead)
            return {"version": 1, "targetRows": brains or [1, 2, 3, 4, 5], "initialSun": self.board.sun_num, "plants": plants, "warnings": []}

    def auto_collect_status(self) -> dict[str, Any]:
        with self.connected(False) as controller:
            value = controller.read_u8(AUTO_COLLECT_ADDRESS)
            if value not in (0x75, 0xEB):
                raise RuntimeError(f"Unexpected auto-collect opcode: 0x{value:02X}")
            return {"enabled": value == 0xEB}

    def set_auto_collect(self, enabled: bool) -> dict[str, Any]:
        with self.connected(False) as controller:
            current = controller.read_u8(AUTO_COLLECT_ADDRESS)
            if current not in (0x75, 0xEB):
                raise RuntimeError(f"Unexpected auto-collect opcode: 0x{current:02X}")
            controller.write_u8(0xEB if enabled else 0x75, AUTO_COLLECT_ADDRESS)
        return {"enabled": enabled}

    def game_speed_status(self) -> dict[str, Any]:
        with self.connected(False) as controller:
            frame_duration = controller.read_i32(0x6A9EC0, 0x454)
            if not frame_duration or frame_duration < 1:
                raise RuntimeError("Invalid game frame duration")
        actual = 10.0 / frame_duration
        multiplier = self.requested_speed
        if multiplier < 1 or multiplier > 10 or max(1, int(10.0 / multiplier + 0.5)) != frame_duration:
            multiplier = max(1, min(10, int(actual + 0.5)))
        return {"multiplier": multiplier, "frameDurationMs": frame_duration, "actualMultiplier": actual}

    def set_game_speed(self, multiplier: int) -> dict[str, Any]:
        if multiplier < 1 or multiplier > 10:
            raise RuntimeError("Game speed multiplier must be 1-10")
        frame_duration = max(1, int(10.0 / multiplier + 0.5))
        with self.connected(False) as controller:
            controller.write_i32(frame_duration, 0x6A9EC0, 0x454)
        self.requested_speed = multiplier
        return {"multiplier": multiplier, "frameDurationMs": frame_duration, "actualMultiplier": 10.0 / frame_duration}

    def close(self) -> dict[str, Any]:
        if self.persistent_jump_context is not None:
            try:
                self.persistent_jump_context.__exit__(None, None, None)
            except Exception:
                pass
            self.persistent_jump_context = None
        try:
            self.controller.end()
        except Exception:
            pass
        if self.owns_process:
            close_by_pids((self.controller.pid,))
        return {"ok": True}

    def detach(self) -> dict[str, Any]:
        pid = self.controller.pid
        if self.persistent_jump_context is not None:
            try:
                self.persistent_jump_context.__exit__(None, None, None)
            finally:
                self.persistent_jump_context = None
        self.controller.end()
        self.owns_process = False
        return {"ok": True, "pid": pid}


def main() -> None:
    backend: RpzeBackend | None = None
    try:
        for line in sys.stdin:
            request = json.loads(line)
            try:
                method = request["method"]
                if method == "ping":
                    result = {"ok": True, "protocol": 1}
                else:
                    backend = backend or RpzeBackend()
                    params = request.get("params", {})
                    handlers = {
                        "start": lambda: backend.start(params["formation"]), "attach": lambda: backend.attach(params["formation"]), "placePlants": lambda: backend.place_plants(params["formation"]),
                        "resetField": lambda: backend.reset_field(params["formation"]),
                        "spawn": lambda: backend.spawn(params["zombies"]),
                        "step": lambda: backend.step(params["cs"]), "stepSnapshot": lambda: backend.step_snapshot(params["cs"]), "snapshot": backend.snapshot,
                        "advanceRound": backend.advance_round,
                        "extractFormation": backend.extract_formation, "close": backend.close,
                        "detach": backend.detach,
                        "autoCollectStatus": backend.auto_collect_status,
                        "setAutoCollect": lambda: backend.set_auto_collect(bool(params["enabled"])),
                        "gameSpeedStatus": backend.game_speed_status,
                        "setGameSpeed": lambda: backend.set_game_speed(int(params["multiplier"])),
                    }
                    result = handlers[method]()
                response = {"id": request["id"], "result": result}
            except Exception as exc:
                response = {"id": request.get("id"), "error": {"message": f"{type(exc).__name__}: {exc}"}}
            print(json.dumps(response, ensure_ascii=False), flush=True)
    finally:
        if backend is not None:
            backend.close()


if __name__ == "__main__":
    main()
