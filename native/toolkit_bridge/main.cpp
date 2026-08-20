#include <Windows.h>
#include <TlHelp32.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <map>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <thread>
#include <typeinfo>
#include <unordered_map>
#include <utility>
#include <vector>
#include <nlohmann/json.hpp>

using json = nlohmann::json;

namespace {
constexpr uint32_t kImageBase = 0x00400000;
constexpr uint32_t kExpectedTimestamp = 0x49ECF563;
constexpr uint32_t kLawnAppGlobal = 0x006A9EC0;
constexpr uint32_t kAutoCollectAddress = 0x0043158F;
constexpr uint32_t kFrameDurationOffset = 0x454;
constexpr uint32_t kCallPlacePlant = 0x0042A660;
constexpr uint32_t kCallPlaceZombie = 0x0042A0F0;
constexpr uint32_t kCallDeletePlant = 0x004679B0;
constexpr uint32_t kCallDeleteGridItem = 0x0044D000;
constexpr uint32_t kCallProcessDeleteQueue = 0x0041BAD0;
constexpr uint32_t kCallPuzzleNextStageClear = 0x00429E50;
constexpr uint32_t kCallIZombieInitLevel = 0x0042A890;
constexpr uint32_t kZombieSize = 0x15C;
constexpr uint32_t kPlantSize = 0x14C;
constexpr uint32_t kGridItemSize = 0xEC;

struct ScopedHandle {
    HANDLE value = nullptr;
    ScopedHandle() = default;
    explicit ScopedHandle(HANDLE handle) : value(handle) {}
    ScopedHandle(const ScopedHandle&) = delete;
    ScopedHandle& operator=(const ScopedHandle&) = delete;
    ScopedHandle(ScopedHandle&& other) noexcept : value(other.value) { other.value = nullptr; }
    ~ScopedHandle() { reset(); }
    void reset(HANDLE handle = nullptr) {
        if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value);
        value = handle;
    }
    explicit operator bool() const { return value && value != INVALID_HANDLE_VALUE; }
};

std::runtime_error windows_error(const std::string& action) {
    return std::runtime_error(action + " failed with Win32 error " + std::to_string(GetLastError()));
}

std::string lower_ascii(std::string value) {
    std::transform(value.begin(), value.end(), value.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
    return value;
}

std::string hex32(uint32_t value) {
    char buffer[16]{};
    std::snprintf(buffer, sizeof(buffer), "%08X", value);
    return buffer;
}

BOOL CALLBACK find_visible_window(HWND window, LPARAM parameter) {
    if (!IsWindowVisible(window)) return TRUE;
    DWORD window_pid = 0;
    GetWindowThreadProcessId(window, &window_pid);
    auto* target = reinterpret_cast<std::pair<DWORD, bool>*>(parameter);
    if (window_pid != target->first) return TRUE;
    target->second = true;
    return FALSE;
}

bool has_visible_window(DWORD pid) {
    std::pair<DWORD, bool> target{pid, false};
    EnumWindows(find_visible_window, reinterpret_cast<LPARAM>(&target));
    return target.second;
}

class CodeBuffer {
public:
    enum Register : uint8_t { EAX = 0, ECX = 1, EDX = 2, EBX = 3, ESP = 4, EBP = 5, ESI = 6, EDI = 7 };
    void byte(uint8_t value) { code_.push_back(value); }
    void dword(uint32_t value) { for (int shift = 0; shift < 32; shift += 8) byte(static_cast<uint8_t>((value >> shift) & 0xFF)); }
    void push(Register reg) { byte(static_cast<uint8_t>(0x50 + reg)); }
    void pop(Register reg) { byte(static_cast<uint8_t>(0x58 + reg)); }
    void push_imm(uint32_t value) { byte(0x68); dword(value); }
    void mov_imm(Register reg, uint32_t value) { byte(static_cast<uint8_t>(0xB8 + reg)); dword(value); }
    void mov_abs(Register reg, uint32_t address) {
        if (reg == EAX) { byte(0xA1); dword(address); return; }
        byte(0x8B); byte(static_cast<uint8_t>(0x05 + reg * 8)); dword(address);
    }
    void mov_ptr_add(Register reg, uint32_t offset) {
        byte(0x8B); byte(static_cast<uint8_t>(0x80 + reg * 9));
        if (reg == ESP) byte(0x24);
        dword(offset);
    }
    void dec_ptr(Register reg, uint32_t offset) {
        byte(0xFF); byte(static_cast<uint8_t>(0x88 + reg)); dword(offset);
    }
    void call(uint32_t address) { byte(0xE8); call_offsets_.push_back(code_.size()); dword(address); }
    void ret() { byte(0xC3); }
    const std::vector<uint8_t>& code() const { return code_; }
    const std::vector<size_t>& call_offsets() const { return call_offsets_; }
private:
    std::vector<uint8_t> code_;
    std::vector<size_t> call_offsets_;
};

class ProcessSession {
public:
    ProcessSession() { attach(find_pid()); }
    DWORD pid() const { return pid_; }

    template <typename T>
    T read(uint32_t address) const {
        T value{};
        SIZE_T read_size = 0;
        if (!ReadProcessMemory(process_.value, reinterpret_cast<LPCVOID>(static_cast<uintptr_t>(address)), &value, sizeof(value), &read_size) || read_size != sizeof(value)) {
            throw windows_error("ReadProcessMemory at 0x" + hex32(address));
        }
        return value;
    }

    template <typename T>
    void write(uint32_t address, const T& value) const {
        SIZE_T write_size = 0;
        if (!WriteProcessMemory(process_.value, reinterpret_cast<LPVOID>(static_cast<uintptr_t>(address)), &value, sizeof(value), &write_size) || write_size != sizeof(value)) {
            throw windows_error("WriteProcessMemory at 0x" + hex32(address));
        }
    }

    uint32_t lawn() const { return read<uint32_t>(kLawnAppGlobal); }
    uint32_t board() const {
        const auto app = lawn();
        return app ? read<uint32_t>(app + 0x768) : 0;
    }
    uint32_t challenge() const {
        const auto current_board = board();
        return current_board ? read<uint32_t>(current_board + 0x160) : 0;
    }
    int game_mode() const { return read<int32_t>(lawn() + 0x7F8); }
    int game_ui() const { return read<int32_t>(lawn() + 0x7FC); }

    void require_ize() const {
        validate_process();
        if (!board() || !challenge()) throw std::runtime_error("The game board or Challenge object is unavailable");
        if (game_mode() != 70) throw std::runtime_error("The game is not in I, Zombie Endless (mode 70)");
        const int ui = game_ui();
        if (ui != 2 && ui != 3) throw std::runtime_error("The current game UI is not playable: " + std::to_string(ui));
    }

    void run(CodeBuffer builder, const char* operation, DWORD timeout_ms = 5000) {
        validate_process();
        auto code = builder.code();
        if (code.empty()) throw std::runtime_error("Remote code buffer is empty");
        auto* remote = VirtualAllocEx(process_.value, nullptr, code.size(), MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
        if (!remote) throw windows_error("VirtualAllocEx");
        const auto remote_base = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(remote));
        for (const auto offset : builder.call_offsets()) {
            uint32_t target = 0;
            std::memcpy(&target, code.data() + offset, sizeof(target));
            const int32_t relative = static_cast<int32_t>(target - (remote_base + static_cast<uint32_t>(offset) + 4));
            std::memcpy(code.data() + offset, &relative, sizeof(relative));
        }
        SIZE_T written = 0;
        if (!WriteProcessMemory(process_.value, remote, code.data(), code.size(), &written) || written != code.size()) {
            VirtualFreeEx(process_.value, remote, 0, MEM_RELEASE);
            throw windows_error("WriteProcessMemory for remote code");
        }
        FlushInstructionCache(process_.value, remote, code.size());
        std::cerr << "toolkit pid=" << pid_ << " remote-start operation=" << operation
                  << " address=0x" << hex32(remote_base) << " bytes=" << code.size() << '\n' << std::flush;
        ScopedHandle thread(CreateRemoteThread(process_.value, nullptr, 0, reinterpret_cast<LPTHREAD_START_ROUTINE>(remote), nullptr, 0, nullptr));
        if (!thread) {
            VirtualFreeEx(process_.value, remote, 0, MEM_RELEASE);
            throw windows_error("CreateRemoteThread");
        }
        const DWORD wait = WaitForSingleObject(thread.value, timeout_ms);
        if (wait == WAIT_TIMEOUT) {
            unsafe_ = true;
            std::cerr << "toolkit pid=" << pid_ << " remote-timeout operation=" << operation << '\n' << std::flush;
            throw std::runtime_error("Remote game call timed out; reconnect the backend before continuing");
        }
        if (wait != WAIT_OBJECT_0) {
            VirtualFreeEx(process_.value, remote, 0, MEM_RELEASE);
            throw windows_error("WaitForSingleObject for remote call");
        }
        DWORD exit_code = 0;
        if (!GetExitCodeThread(thread.value, &exit_code)) {
            VirtualFreeEx(process_.value, remote, 0, MEM_RELEASE);
            throw windows_error("GetExitCodeThread for remote call");
        }
        VirtualFreeEx(process_.value, remote, 0, MEM_RELEASE);
        std::cerr << "toolkit pid=" << pid_ << " remote-finish operation=" << operation
                  << " exit=" << exit_code << '\n' << std::flush;
        if ((exit_code & 0xC0000000u) == 0xC0000000u && exit_code != 0xFFFFFFFFu) {
            unsafe_ = true;
            throw std::runtime_error(std::string("Remote game operation ") + operation
                + " terminated with exception 0x" + hex32(exit_code));
        }
    }

private:
    ScopedHandle process_;
    DWORD pid_ = 0;
    FILETIME creation_time_{};
    bool unsafe_ = false;

    static DWORD find_pid() {
        const bool batch_mode = [] {
            const char* mode = std::getenv("AIZE_RPZE_MODE");
            return mode && std::string(mode) == "test";
        }();
        const DWORD configured_pid = [] {
            const char* configured = std::getenv("PVZ_PID");
            return configured ? static_cast<DWORD>(std::stoul(configured)) : 0;
        }();
        ScopedHandle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
        if (!snapshot) throw windows_error("CreateToolhelp32Snapshot");
        PROCESSENTRY32W entry{};
        entry.dwSize = sizeof(entry);
        std::vector<DWORD> matches;
        if (Process32FirstW(snapshot.value, &entry)) {
            do {
                if (_wcsicmp(entry.szExeFile, L"PlantsVsZombies.exe") == 0) matches.push_back(entry.th32ProcessID);
            } while (Process32NextW(snapshot.value, &entry));
        }
        if (matches.empty()) throw std::runtime_error("No running PlantsVsZombies.exe process was found");
        DWORD selected = configured_pid;
        if (selected && std::find(matches.begin(), matches.end(), selected) == matches.end()) {
            throw std::runtime_error("The configured PVZ_PID does not identify a running PlantsVsZombies.exe process");
        }
        if (!selected && matches.size() != 1) {
            std::vector<DWORD> visible_matches;
            std::copy_if(matches.begin(), matches.end(), std::back_inserter(visible_matches), has_visible_window);
            if (visible_matches.size() == 1) selected = visible_matches.front();
            else if (!batch_mode) selected = *std::max_element(matches.begin(), matches.end());
            if (!selected) throw std::runtime_error("Multiple PlantsVsZombies.exe processes were found; set PVZ_PID explicitly");
        }
        if (!selected) selected = matches.front();
        if (!batch_mode) {
            for (const auto pid : matches) {
                if (pid == selected) continue;
                ScopedHandle process(OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, pid));
                if (!process) throw windows_error("OpenProcess to close extra PVZ PID " + std::to_string(pid));
                if (!TerminateProcess(process.value, 0)) throw windows_error("TerminateProcess for extra PVZ PID " + std::to_string(pid));
                WaitForSingleObject(process.value, 3000);
            }
        }
        return selected;
    }

    void attach(DWORD pid) {
        constexpr DWORD rights = PROCESS_QUERY_INFORMATION | PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION | PROCESS_CREATE_THREAD | SYNCHRONIZE;
        process_.reset(OpenProcess(rights, FALSE, pid));
        if (!process_) throw windows_error("OpenProcess for PID " + std::to_string(pid));
        pid_ = pid;
        FILETIME exit_time{}, kernel_time{}, user_time{};
        if (!GetProcessTimes(process_.value, &creation_time_, &exit_time, &kernel_time, &user_time)) throw windows_error("GetProcessTimes");
        const auto pe_offset = read<uint32_t>(kImageBase + 0x3C);
        const auto timestamp = read<uint32_t>(kImageBase + pe_offset + 0x08);
        if (timestamp != kExpectedTimestamp) throw std::runtime_error("Unsupported PVZ executable timestamp: 0x" + hex32(timestamp));
    }

    void validate_process() const {
        if (unsafe_) throw std::runtime_error("The native session is unsafe after a timed-out remote call");
        if (WaitForSingleObject(process_.value, 0) != WAIT_TIMEOUT) throw std::runtime_error("The PVZ process has exited");
        FILETIME creation{}, exit_time{}, kernel_time{}, user_time{};
        if (!GetProcessTimes(process_.value, &creation, &exit_time, &kernel_time, &user_time)) throw windows_error("GetProcessTimes");
        if (CompareFileTime(&creation, &creation_time_) != 0) throw std::runtime_error("The PVZ process identity changed");
    }
};

struct ObjectId { uint16_t index = 0; uint16_t rank = 0; };
struct ZombieRef { ObjectId object; int spawned_at = 0; };

const std::unordered_map<std::string, int> kPlantCodes = {
    {"1", 0x00}, {"h", 0x01}, {"o", 0x03}, {"t", 0x04}, {"b", 0x05}, {"z", 0x06},
    {"2", 0x07}, {"p", 0x08}, {"d", 0x0A}, {"x", 0x0D}, {"w", 0x11}, {"3", 0x12},
    {"_", 0x15}, {"j", 0x16}, {"l", 0x1C}, {"5", 0x1D}, {"c", 0x1F}, {"y", 0x22}, {"s", 0x25}
};

std::unordered_map<int, std::string> reverse_plant_codes() {
    std::unordered_map<int, std::string> result;
    for (const auto& item : kPlantCodes) result[item.second] = item.first;
    return result;
}

struct ZombieInfo { int type; int cost; };
const std::unordered_map<std::string, ZombieInfo> kZombieTypes = {
    {"imp", {0x18, 50}}, {"xg", {0x18, 50}}, {"cone", {0x02, 75}}, {"conehead", {0x02, 75}}, {"lz", {0x02, 75}},
    {"pole", {0x03, 75}}, {"pole_vaulting", {0x03, 75}}, {"cg", {0x03, 75}}, {"bucket", {0x04, 125}}, {"buckethead", {0x04, 125}}, {"tt", {0x04, 125}},
    {"bungee", {0x14, 125}}, {"bj", {0x14, 125}}, {"xt", {0x14, 125}}, {"digger", {0x11, 125}}, {"kg", {0x11, 125}},
    {"ladder", {0x15, 150}}, {"tz", {0x15, 150}}, {"ft", {0x15, 150}}, {"football", {0x07, 175}}, {"gl", {0x07, 175}},
    {"dancer", {0x08, 350}}, {"dancing", {0x08, 350}}, {"ww", {0x08, 350}}, {"mj", {0x08, 350}}
};

std::string zombie_name(int type) {
    switch (type) {
        case 0x18: return "imp";
        case 0x02: return "cone";
        case 0x03: return "pole";
        case 0x04: return "bucket";
        case 0x14: return "bungee";
        case 0x11: return "digger";
        case 0x15: return "ladder";
        case 0x07: return "football";
        case 0x08: return "dancer";
        default: return "unknown";
    }
}

class ToolkitBackend {
public:
    json status() {
        return {{"ok", true}, {"backend", "toolkit-native"}, {"pid", session_.pid()}, {"mode", session_.game_mode()}, {"ui", session_.game_ui()}};
    }

    json start(const json& formation) {
        session_.require_ize();
        rebuild_current_field(formation);
        return {{"ok", true}, {"pid", session_.pid()}};
    }

    json attach(const json& formation) {
        session_.require_ize();
        formation_ = formation;
        zombie_refs_.clear();
        start_game_time_ = game_time();
        return {{"ok", true}, {"pid", session_.pid()}, {"sun", session_.read<int32_t>(session_.board() + 0x5560)}};
    }

    json reset_field(const json& formation) {
        session_.require_ize();
        rebuild_current_field(formation);
        const auto brains = brain_rows();
        return {{"ok", true}, {"pid", session_.pid()}, {"sun", formation.at("initialSun")}, {"brainRows", std::vector<int>(brains.begin(), brains.end())}};
    }

    json place_plants(const json& formation) {
        session_.require_ize();
        const auto board = session_.board();
        const int sun_before = session_.read<int32_t>(board + 0x5560);
        clear_plants();
        place_formation(formation);
        verify_plants(formation);
        const int sun_after = session_.read<int32_t>(board + 0x5560);
        if (sun_after != sun_before) throw std::runtime_error("Plant placement changed sun unexpectedly");
        if (formation_.is_null()) formation_ = formation;
        else formation_["plants"] = formation.at("plants");
        return {{"ok", true}, {"pid", session_.pid()}, {"sun", sun_after}};
    }

    json spawn(const json& zombies) {
        session_.require_ize();
        struct Prepared { std::string id; int row; int col; int type; int cost; };
        std::vector<Prepared> prepared;
        int total_cost = 0;
        for (const auto& zombie : zombies) {
            const auto name = lower_ascii(zombie.at("type").get<std::string>());
            const auto found = kZombieTypes.find(name);
            if (found == kZombieTypes.end()) return {{"ok", false}, {"reason", "Unsupported zombie type: " + name}};
            const int row = zombie.at("row").get<int>();
            const int col = zombie.value("col", 6);
            if (row < 1 || row > 5) return {{"ok", false}, {"reason", "Zombie row must be 1-5"}};
            if (found->second.type == 0x14) {
                if (col < 1 || col > 5) return {{"ok", false}, {"reason", "Bungee zombie column must be 1-5"}};
            } else if (col < 6 || col > 9) {
                return {{"ok", false}, {"reason", "Non-bungee zombie column must be 6-9"}};
            }
            prepared.push_back({zombie.at("id").get<std::string>(), row, col, found->second.type, found->second.cost});
            total_cost += found->second.cost;
        }
        const auto current_board = session_.board();
        const int before_sun = session_.read<int32_t>(current_board + 0x5560);
        if (before_sun < total_cost) return {{"ok", false}, {"reason", "Insufficient sun: need " + std::to_string(total_cost) + ", current " + std::to_string(before_sun)}};
        for (const auto& zombie : prepared) place_zombie(zombie.id, zombie.row - 1, zombie.col - 1, zombie.type);
        session_.write<int32_t>(current_board + 0x5560, before_sun - total_cost);
        return {{"ok", true}, {"cost", total_cost}};
    }

    json step(int centiseconds) {
        if (centiseconds < 0) throw std::runtime_error("step centiseconds must be non-negative");
        session_.require_ize();
        const int target = game_time() + centiseconds;
        const auto timeout = std::chrono::steady_clock::now() + std::chrono::milliseconds(std::max(3000, centiseconds * 50));
        while (game_time() < target) {
            if (std::chrono::steady_clock::now() >= timeout) throw std::runtime_error("The game clock did not advance while waiting for " + std::to_string(centiseconds) + "cs");
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
        return {{"ok", true}};
    }

    json snapshot() {
        session_.require_ize();
        json plants = json::array();
        for (const auto& plant : read_plants()) {
            const char* magnet_state = plant.state == 26 ? "sucking" : plant.state == 27 ? "charging" : "ready";
            plants.push_back({
                {"row", plant.row}, {"col", plant.col}, {"code", plant.code}, {"hp", plant.hp}, {"alive", true},
                {"state", plant.state}, {"stateCountdownCs", std::max(0, plant.state_countdown)},
                {"generateCountdownCs", std::max(0, plant.generate_countdown)}, {"maxGenerateCountdownCs", std::max(0, plant.max_generate_countdown)},
                {"launchCountdownCs", std::max(0, plant.launch_countdown)}, {"canAttack", plant.can_attack},
                {"arrayIndex", plant.array_index}, {"objectRank", plant.object_rank}, {"memoryAddress", plant.memory_address},
                {"magnetState", plant.code == "c" ? json(magnet_state) : json(nullptr)}
            });
        }
        json zombies = json::array();
        std::set<uint32_t> executor_objects;
        for (const auto& item : zombie_refs_) {
            const uint32_t object_key = (static_cast<uint32_t>(item.second.object.rank) << 16) | item.second.object.index;
            executor_objects.insert(object_key);
            const auto zombie = read_zombie(item.second.object);
            if (!zombie) {
                zombies.push_back({{"id", item.first}, {"source", "executor"}, {"type", "unknown"}, {"row", 0}, {"x", -1}, {"hp", 0}, {"alive", false}, {"hasMetal", false}, {"poleLanded", false}, {"memoryAddress", 0}, {"spawnedAtCs", item.second.spawned_at}});
            } else {
                zombies.push_back({{"id", item.first}, {"source", "executor"}, {"type", zombie_name(zombie->type)}, {"row", zombie->row}, {"x", zombie->x}, {"hp", zombie->hp}, {"alive", zombie->alive}, {"hasMetal", zombie->has_metal}, {"poleLanded", zombie->pole_landed}, {"memoryAddress", zombie->memory_address}, {"spawnedAtCs", item.second.spawned_at}});
            }
        }
        for (const auto& zombie : read_all_zombies()) {
            const uint32_t object_key = (static_cast<uint32_t>(zombie.object.rank) << 16) | zombie.object.index;
            if (executor_objects.count(object_key)) continue;
            zombies.push_back({
                {"id", "external_" + std::to_string(zombie.object.rank) + "_" + std::to_string(zombie.object.index)},
                {"source", "external"}, {"type", zombie_name(zombie.type)}, {"row", zombie.row}, {"x", zombie.x},
                {"hp", zombie.hp}, {"alive", zombie.alive}, {"hasMetal", zombie.has_metal}, {"poleLanded", zombie.pole_landed},
                {"memoryAddress", zombie.memory_address}, {"spawnedAtCs", game_time() - start_game_time_}
            });
        }
        const auto brains = brain_rows();
        json completed = json::array();
        const auto targets = formation_.value("targetRows", std::vector<int>{1, 2, 3, 4, 5});
        for (const int row : targets) if (!brains.count(row)) completed.push_back(row);
        return {
            {"timeCs", game_time() - start_game_time_}, {"sun", session_.read<int32_t>(session_.board() + 0x5560)},
            {"plants", plants}, {"zombies", zombies}, {"targetRowsCompleted", completed},
            {"goalReached", completed.size() == targets.size()}, {"endlessRound", session_.read<int32_t>(session_.challenge() + 0x6C) + 1}
        };
    }

    json set_sun(int sun) {
        session_.require_ize();
        if (sun < 0) throw std::runtime_error("Sun must be a non-negative integer");
        session_.write<int32_t>(session_.board() + 0x5560, sun);
        if (!formation_.is_null()) formation_["initialSun"] = sun;
        return {{"ok", true}, {"pid", session_.pid()}, {"sun", session_.read<int32_t>(session_.board() + 0x5560)}};
    }

    json advance_round() {
        session_.require_ize();
        const int completed = session_.read<int32_t>(session_.challenge() + 0x6C);
        CodeBuffer code;
        code.push(CodeBuffer::EDI);
        code.mov_abs(CodeBuffer::EDI, kLawnAppGlobal);
        code.mov_ptr_add(CodeBuffer::EDI, 0x768);
        code.mov_ptr_add(CodeBuffer::EDI, 0x160);
        code.call(kCallPuzzleNextStageClear);
        code.mov_abs(CodeBuffer::EDI, kLawnAppGlobal);
        code.mov_ptr_add(CodeBuffer::EDI, 0x768);
        code.mov_ptr_add(CodeBuffer::EDI, 0x160);
        code.push(CodeBuffer::EDI);
        code.call(kCallIZombieInitLevel);
        code.pop(CodeBuffer::EDI);
        code.ret();
        session_.run(std::move(code), "advance-round");
        const int next = session_.read<int32_t>(session_.challenge() + 0x6C);
        if (next <= completed) throw std::runtime_error("Round did not advance");
        if (brain_rows().size() != 5) throw std::runtime_error("Next round was not initialized with five brains");
        return {{"ok", true}, {"completedRound", completed + 1}, {"nextRound", next + 1}, {"nextBoardBrains", 5}, {"giftDue", false}, {"giftClaimed", true}};
    }

    json extract_formation() {
        session_.require_ize();
        std::vector<std::vector<std::string>> grid(5, std::vector<std::string>(5, "0"));
        for (const auto& plant : read_plants()) if (plant.row >= 1 && plant.row <= 5 && plant.col >= 1 && plant.col <= 5) grid[plant.row - 1][plant.col - 1] = plant.code;
        auto brains = brain_rows();
        std::vector<int> targets(brains.begin(), brains.end());
        if (targets.empty()) targets = {1, 2, 3, 4, 5};
        return {{"version", 1}, {"targetRows", targets}, {"initialSun", session_.read<int32_t>(session_.board() + 0x5560)}, {"plants", grid}, {"warnings", json::array()}};
    }

    json auto_collect_status() {
        const auto value = session_.read<uint8_t>(kAutoCollectAddress);
        if (value != 0x75 && value != 0xEB) throw std::runtime_error("Unexpected auto-collect opcode");
        return {{"enabled", value == 0xEB}};
    }

    json set_auto_collect(bool enabled) {
        const auto current = session_.read<uint8_t>(kAutoCollectAddress);
        if (current != 0x75 && current != 0xEB) throw std::runtime_error("Unexpected auto-collect opcode");
        session_.write<uint8_t>(kAutoCollectAddress, enabled ? 0xEB : 0x75);
        return {{"enabled", enabled}};
    }

    json game_speed_status() {
        session_.require_ize();
        const int frame_duration = session_.read<int32_t>(session_.lawn() + kFrameDurationOffset);
        if (frame_duration <= 0) throw std::runtime_error("Invalid game frame duration");
        const double actual = 10.0 / frame_duration;
        int multiplier = requested_speed_;
        if (multiplier < 1 || multiplier > 10 || std::max(1, static_cast<int>(std::lround(10.0 / multiplier))) != frame_duration) {
            multiplier = std::clamp(static_cast<int>(std::lround(actual)), 1, 10);
        }
        return {{"multiplier", multiplier}, {"frameDurationMs", frame_duration}, {"actualMultiplier", actual}};
    }

    json set_game_speed(int multiplier) {
        session_.require_ize();
        if (multiplier < 1 || multiplier > 10) throw std::runtime_error("Game speed multiplier must be 1-10");
        const int frame_duration = std::max(1, static_cast<int>(std::lround(10.0 / multiplier)));
        session_.write<int32_t>(session_.lawn() + kFrameDurationOffset, frame_duration);
        requested_speed_ = multiplier;
        return {{"multiplier", multiplier}, {"frameDurationMs", frame_duration}, {"actualMultiplier", 10.0 / frame_duration}};
    }


private:
    struct PlantSnapshot {
        int row;
        int col;
        int type;
        int hp;
        int state;
        int state_countdown;
        int generate_countdown;
        int max_generate_countdown;
        int launch_countdown;
        bool can_attack;
        int array_index;
        int object_rank;
        uint32_t memory_address;
        std::string code;
    };
    struct ZombieSnapshot { ObjectId object; int type; int row; float x; int hp; bool alive; bool has_metal; bool pole_landed; uint32_t memory_address; };
    ProcessSession session_;
    json formation_ = {{"targetRows", std::vector<int>{1, 2, 3, 4, 5}}};
    std::map<std::string, ZombieRef> zombie_refs_;
    int start_game_time_ = 0;
    int requested_speed_ = 0;

    int game_time() const { return session_.read<int32_t>(session_.board() + 0x556C); }

    uint32_t array_data(uint32_t header) const { return session_.read<uint32_t>(header); }
    int array_max(uint32_t header) const { return std::max(0, session_.read<int32_t>(header + 0x04)); }
    int array_next(uint32_t header) const { return session_.read<int32_t>(header + 0x0C); }

    ObjectId object_id(uint32_t base, uint32_t size) const {
        return {session_.read<uint16_t>(base + size - 4), session_.read<uint16_t>(base + size - 2)};
    }

    std::vector<PlantSnapshot> read_plants() const {
        const auto header = session_.board() + 0xAC;
        const auto data = array_data(header);
        const auto reverse = reverse_plant_codes();
        std::vector<PlantSnapshot> plants;
        for (int index = 0; index < array_max(header); ++index) {
            const auto base = data + static_cast<uint32_t>(index) * kPlantSize;
            const auto id = object_id(base, kPlantSize);
            if (!id.rank || session_.read<uint8_t>(base + 0x141) || session_.read<uint8_t>(base + 0x142)) continue;
            const int type = session_.read<int32_t>(base + 0x24);
            const auto found = reverse.find(type);
            plants.push_back({
                session_.read<int32_t>(base + 0x1C) + 1,
                session_.read<int32_t>(base + 0x28) + 1,
                type,
                session_.read<int32_t>(base + 0x40),
                session_.read<int32_t>(base + 0x3C),
                session_.read<int32_t>(base + 0x54),
                session_.read<int32_t>(base + 0x58),
                session_.read<int32_t>(base + 0x5C),
                session_.read<int32_t>(base + 0x90),
                session_.read<uint8_t>(base + 0x48) != 0,
                index,
                id.rank,
                base,
                found == reverse.end() ? std::to_string(type) : found->second
            });
        }
        return plants;
    }

    std::optional<ZombieSnapshot> read_zombie(ObjectId id) const {
        const auto header = session_.board() + 0x90;
        if (id.index >= array_max(header)) return std::nullopt;
        const auto base = array_data(header) + static_cast<uint32_t>(id.index) * kZombieSize;
        const auto current = object_id(base, kZombieSize);
        if (current.rank != id.rank || !current.rank) return std::nullopt;
        const bool dead = session_.read<uint8_t>(base + 0xEC) != 0;
        const int body = session_.read<int32_t>(base + 0xC8);
        const int armor1 = session_.read<int32_t>(base + 0xD0);
        const int armor2 = session_.read<int32_t>(base + 0xDC);
        const int type = session_.read<int32_t>(base + 0x24);
        const int phase = session_.read<int32_t>(base + 0x28);
        const bool has_object = session_.read<uint8_t>(base + 0xBC) != 0;
        const int helm_type = session_.read<int32_t>(base + 0xC4);
        const int shield_type = session_.read<int32_t>(base + 0xD8);
        const bool has_metal = helm_type == 2 || helm_type == 3 || shield_type == 1 || shield_type == 3 || ((type == 17 || type == 18) && has_object);
        return ZombieSnapshot{
            current,
            type,
            session_.read<int32_t>(base + 0x1C) + 1,
            session_.read<float>(base + 0x2C),
            std::max(0, body) + std::max(0, armor1) + std::max(0, armor2),
            !dead,
            has_metal,
            type == 3 && phase == 0x0D,
            base
        };
    }

    std::vector<ZombieSnapshot> read_all_zombies() const {
        const auto header = session_.board() + 0x90;
        const auto data = array_data(header);
        std::vector<ZombieSnapshot> zombies;
        for (int index = 0; index < array_max(header); ++index) {
            const auto base = data + static_cast<uint32_t>(index) * kZombieSize;
            const auto object = object_id(base, kZombieSize);
            if (!object.rank || session_.read<uint8_t>(base + 0xEC)) continue;
            const auto zombie = read_zombie(object);
            if (zombie && zombie->alive) zombies.push_back(*zombie);
        }
        return zombies;
    }

    std::set<int> brain_rows() const {
        const auto header = session_.board() + 0x11C;
        const auto data = array_data(header);
        std::set<int> rows;
        for (int index = 0; index < array_max(header); ++index) {
            const auto base = data + static_cast<uint32_t>(index) * kGridItemSize;
            const auto id = object_id(base, kGridItemSize);
            if (!id.rank || session_.read<uint8_t>(base + 0x20)) continue;
            if (session_.read<int32_t>(base + 0x08) == 12) rows.insert(session_.read<int32_t>(base + 0x14) + 1);
        }
        return rows;
    }

    void process_delete_queue() {
        CodeBuffer code;
        code.push(CodeBuffer::ESI);
        code.mov_imm(CodeBuffer::ESI, session_.board());
        code.call(kCallProcessDeleteQueue);
        code.pop(CodeBuffer::ESI);
        code.ret();
        session_.run(std::move(code), "process-delete-queue");
    }

    void clear_zombies() {
        const auto header = session_.board() + 0x90;
        const auto data = array_data(header);
        bool found = false;
        for (int index = 0; index < array_max(header); ++index) {
            const auto base = data + static_cast<uint32_t>(index) * kZombieSize;
            const auto id = object_id(base, kZombieSize);
            if (id.rank && !session_.read<uint8_t>(base + 0xEC)) {
                session_.write<int32_t>(base + 0x28, 3);
                found = true;
            }
        }
        if (!found) return;
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
        while (std::chrono::steady_clock::now() < deadline) {
            bool alive = false;
            for (int index = 0; index < array_max(header); ++index) {
                const auto base = data + static_cast<uint32_t>(index) * kZombieSize;
                const auto id = object_id(base, kZombieSize);
                if (id.rank && !session_.read<uint8_t>(base + 0xEC)) { alive = true; break; }
            }
            if (!alive) return;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        throw std::runtime_error("Timed out clearing existing zombies");
    }

    void clear_plants() {
        const auto header = session_.board() + 0xAC;
        const auto data = array_data(header);
        CodeBuffer code;
        bool any = false;
        for (int index = 0; index < array_max(header); ++index) {
            const auto base = data + static_cast<uint32_t>(index) * kPlantSize;
            const auto id = object_id(base, kPlantSize);
            if (!id.rank || session_.read<uint8_t>(base + 0x141) || session_.read<uint8_t>(base + 0x142)) continue;
            code.push_imm(base);
            code.call(kCallDeletePlant);
            any = true;
        }
        if (any) {
            code.ret();
            session_.run(std::move(code), "clear-plants");
        }
    }

    void clear_grid_items() {
        const auto header = session_.board() + 0x11C;
        const auto data = array_data(header);
        CodeBuffer code;
        bool any = false;
        code.push(CodeBuffer::ESI);
        for (int index = 0; index < array_max(header); ++index) {
            const auto base = data + static_cast<uint32_t>(index) * kGridItemSize;
            const auto id = object_id(base, kGridItemSize);
            if (!id.rank || session_.read<uint8_t>(base + 0x20)) continue;
            code.mov_imm(CodeBuffer::ESI, base);
            code.call(kCallDeleteGridItem);
            any = true;
        }
        if (any) {
            code.pop(CodeBuffer::ESI);
            code.ret();
            session_.run(std::move(code), "clear-grid-items");
        }
    }

    void retain_target_brains(const std::vector<int>& target_rows) {
        const std::set<int> targets(target_rows.begin(), target_rows.end());
        const auto header = session_.board() + 0x11C;
        const auto data = array_data(header);
        CodeBuffer code;
        bool any = false;
        code.push(CodeBuffer::ESI);
        for (int index = 0; index < array_max(header); ++index) {
            const auto base = data + static_cast<uint32_t>(index) * kGridItemSize;
            const auto id = object_id(base, kGridItemSize);
            if (!id.rank || session_.read<uint8_t>(base + 0x20)) continue;
            const int type = session_.read<int32_t>(base + 0x08);
            const int row = session_.read<int32_t>(base + 0x14) + 1;
            if (type == 12 && targets.count(row)) continue;
            code.mov_imm(CodeBuffer::ESI, base);
            code.call(kCallDeleteGridItem);
            any = true;
        }
        if (any) {
            code.pop(CodeBuffer::ESI);
            code.ret();
            session_.run(std::move(code), "retain-target-brains");
            process_delete_queue();
        }
    }

    void rebuild_current_field(const json& formation) {
        formation_ = formation;
        zombie_refs_.clear();
        clear_zombies();
        clear_plants();
        const auto target_rows = formation.at("targetRows").get<std::vector<int>>();
        const auto current_brains = brain_rows();
        const bool targets_exist = std::all_of(target_rows.begin(), target_rows.end(), [&](int row) { return current_brains.count(row) != 0; });
        if (!targets_exist) {
            clear_grid_items();
            process_delete_queue();
            initialize_level();
            clear_plants();
        }
        retain_target_brains(target_rows);
        place_formation(formation);
        session_.write<int32_t>(session_.board() + 0x5560, formation.at("initialSun").get<int>());
        verify_reset_formation(formation);
        start_game_time_ = game_time();
    }

    void reset_level() {
        CodeBuffer code;
        code.push(CodeBuffer::EDI);
        code.mov_imm(CodeBuffer::EDI, session_.challenge());
        code.dec_ptr(CodeBuffer::EDI, 0x6C);
        code.call(kCallPuzzleNextStageClear);
        code.mov_abs(CodeBuffer::EDI, kLawnAppGlobal);
        code.mov_ptr_add(CodeBuffer::EDI, 0x768);
        code.mov_ptr_add(CodeBuffer::EDI, 0x160);
        code.push(CodeBuffer::EDI);
        code.call(kCallIZombieInitLevel);
        code.pop(CodeBuffer::EDI);
        code.ret();
        session_.run(std::move(code), "reset-level");
        if (brain_rows().size() != 5) throw std::runtime_error("Level reset did not create five brains");
    }

    void initialize_level() {
        CodeBuffer code;
        code.push_imm(session_.challenge());
        code.call(kCallIZombieInitLevel);
        code.ret();
        session_.run(std::move(code), "initialize-level");
        if (brain_rows().size() != 5) throw std::runtime_error("IZombieInitLevel did not create five brains");
    }

    void place_formation(const json& formation) {
        const auto& rows = formation.at("plants");
        if (!rows.is_array() || rows.size() != 5) throw std::runtime_error("Formation must have five plant rows");
        CodeBuffer code;
        bool any = false;
        code.push(CodeBuffer::EBX);
        code.push(CodeBuffer::EDI);
        for (size_t row = 0; row < rows.size(); ++row) {
            if (!rows[row].is_array() || rows[row].size() != 5) throw std::runtime_error("Each formation row must have five cells");
            for (size_t col = 0; col < rows[row].size(); ++col) {
                const auto plant_code = lower_ascii(rows[row][col].get<std::string>());
                if (plant_code == "0" || plant_code == "." || plant_code == "-") continue;
                const auto found = kPlantCodes.find(plant_code);
                if (found == kPlantCodes.end()) throw std::runtime_error("Unsupported plant code: " + plant_code);
                code.mov_imm(CodeBuffer::EBX, static_cast<uint32_t>(row));
                code.push_imm(static_cast<uint32_t>(col));
                code.push_imm(static_cast<uint32_t>(found->second));
                code.mov_imm(CodeBuffer::EDI, session_.challenge());
                code.call(kCallPlacePlant);
                any = true;
            }
        }
        if (!any) return;
        code.pop(CodeBuffer::EDI);
        code.pop(CodeBuffer::EBX);
        code.ret();
        session_.run(std::move(code), "place-formation");
    }

    void place_plant(int row, int col, int type) {
        CodeBuffer code;
        code.push(CodeBuffer::EBX);
        code.push(CodeBuffer::EDI);
        code.mov_imm(CodeBuffer::EBX, static_cast<uint32_t>(row));
        code.push_imm(static_cast<uint32_t>(col));
        code.push_imm(static_cast<uint32_t>(type));
        code.mov_imm(CodeBuffer::EDI, session_.challenge());
        code.call(kCallPlacePlant);
        code.pop(CodeBuffer::EDI);
        code.pop(CodeBuffer::EBX);
        code.ret();
        session_.run(std::move(code), "place-plant");
    }

    void place_zombie(const std::string& id, int row, int col, int type) {
        const auto header = session_.board() + 0x90;
        const int expected_index = array_next(header);
        CodeBuffer code;
        code.mov_imm(CodeBuffer::EAX, static_cast<uint32_t>(row));
        code.push_imm(static_cast<uint32_t>(col));
        code.push_imm(static_cast<uint32_t>(type));
        code.mov_imm(CodeBuffer::ECX, session_.challenge());
        code.call(kCallPlaceZombie);
        code.ret();
        session_.run(std::move(code), "place-zombie");
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(250);
        while (std::chrono::steady_clock::now() < deadline) {
            if (expected_index >= 0 && expected_index < array_max(header)) {
                const auto base = array_data(header) + static_cast<uint32_t>(expected_index) * kZombieSize;
                const auto object = object_id(base, kZombieSize);
                if (object.rank && !session_.read<uint8_t>(base + 0xEC)
                    && session_.read<int32_t>(base + 0x24) == type
                    && session_.read<int32_t>(base + 0x1C) == row) {
                    zombie_refs_[id] = {object, game_time() - start_game_time_};
                    std::cerr << "toolkit pid=" << session_.pid() << " placed-zombie id=" << id
                              << " type=" << type << " row=" << (row + 1) << " col=" << (col + 1)
                              << " object=" << expected_index << ':' << object.rank
                              << " x=" << session_.read<float>(base + 0x2C) << '\n' << std::flush;
                    return;
                }
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(2));
        }
        throw std::runtime_error("Placed zombie was not created in the expected game DataArray slot");
    }

    void verify_formation(const json& formation) const {
        if (brain_rows().size() != 5) throw std::runtime_error("Formation verification failed: expected five brains");
        if (session_.read<int32_t>(session_.board() + 0x5560) != formation.at("initialSun").get<int>()) throw std::runtime_error("Formation verification failed: sun mismatch");
        verify_plants(formation);
    }

    void verify_reset_formation(const json& formation) const {
        const auto expected_rows = formation.at("targetRows").get<std::vector<int>>();
        const std::set<int> expected(expected_rows.begin(), expected_rows.end());
        if (brain_rows() != expected) throw std::runtime_error("Formation verification failed: target brains mismatch");
        if (session_.read<int32_t>(session_.board() + 0x5560) != formation.at("initialSun").get<int>()) throw std::runtime_error("Formation verification failed: sun mismatch");
        verify_plants(formation);
    }

    void verify_plants(const json& formation) const {
        std::map<std::pair<int, int>, std::string> expected;
        const auto& rows = formation.at("plants");
        for (size_t row = 0; row < rows.size(); ++row) {
            for (size_t col = 0; col < rows[row].size(); ++col) {
                const auto plant_code = lower_ascii(rows[row][col].get<std::string>());
                if (plant_code != "0" && plant_code != "." && plant_code != "-") expected[{static_cast<int>(row + 1), static_cast<int>(col + 1)}] = plant_code;
            }
        }
        std::map<std::pair<int, int>, std::string> actual;
        for (const auto& plant : read_plants()) {
            if (plant.row >= 1 && plant.row <= 5 && plant.col >= 1 && plant.col <= 5) actual[{plant.row, plant.col}] = plant.code;
        }
        if (actual != expected) throw std::runtime_error("Formation verification failed: submitted plants do not match the game board");
    }
};

json dispatch(ToolkitBackend& backend, const json& request) {
    const auto method = request.at("method").get<std::string>();
    const auto params = request.value("params", json::object());
    if (method == "ping") return {{"ok", true}, {"protocol", 1}, {"backend", "toolkit-native"}};
    if (method == "status") return backend.status();
    if (method == "start") return backend.start(params.at("formation"));
    if (method == "attach") return backend.attach(params.at("formation"));
    if (method == "placePlants") return backend.place_plants(params.at("formation"));
    if (method == "resetField") return backend.reset_field(params.at("formation"));
    if (method == "spawn") return backend.spawn(params.at("zombies"));
    if (method == "step") return backend.step(params.at("cs").get<int>());
    if (method == "stepSnapshot") {
        backend.step(params.at("cs").get<int>());
        return backend.snapshot();
    }
    if (method == "snapshot") return backend.snapshot();
    if (method == "setSun") return backend.set_sun(params.at("sun").get<int>());
    if (method == "advanceRound") return backend.advance_round();
    if (method == "extractFormation") return backend.extract_formation();
    if (method == "autoCollectStatus") return backend.auto_collect_status();
    if (method == "setAutoCollect") return backend.set_auto_collect(params.at("enabled").get<bool>());
    if (method == "gameSpeedStatus") return backend.game_speed_status();
    if (method == "setGameSpeed") return backend.set_game_speed(params.at("multiplier").get<int>());
    if (method == "close") return {{"ok", true}};
    throw std::runtime_error("Unknown RPC method: " + method);
}

} // namespace

int main() {
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleCP(CP_UTF8);
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    std::optional<ToolkitBackend> backend;
    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        json response;
        int request_id = 0;
        try {
            const auto request = json::parse(line);
            request_id = request.value("id", 0);
            const auto method = request.value("method", "");
            if (!backend && method != "ping") backend.emplace();
            const auto result = method == "ping" && !backend
                ? json{{"ok", true}, {"protocol", 1}, {"backend", "toolkit-native"}}
                : dispatch(*backend, request);
            response = {{"id", request_id}, {"result", result}};
        } catch (const std::exception& error) {
            response = {{"id", request_id}, {"error", {{"message", std::string(typeid(error).name()) + ": " + error.what()}}}};
        }
        std::cout << response.dump() << '\n' << std::flush;
    }
    return 0;
}
