#include <array>
#include <iostream>
#include <map>
#include <stdexcept>
#include <string>

#include <nlohmann/json.hpp>

#include "puzzleSolver.h"

using json = nlohmann::json;

namespace {

const std::map<std::string, int> kPlantCodes = {
    {"0", -1}, {".", -1}, {"-", -1},
    {"1", WDSS_0}, {"h", XRK_1}, {"o", JG_3}, {"t", TDDL_4},
    {"b", HBSS_5}, {"z", DZH_6}, {"2", SCSS_7}, {"p", XPG_8},
    {"d", DPG_10}, {"x", DXG_13}, {"w", WG_17}, {"3", SFSS_18},
    {"_", DC_21}, {"j", HJSZ_22}, {"l", LJSS_28}, {"5", YT_29},
    {"c", CLG_31}, {"y", YMTS_34}, {"s", YZBHS_37}
};

int count_plant(const std::array<std::array<int, 5>, 5>& plants, int type) {
    int count = 0;
    for (const auto& row : plants) {
        for (int plant : row) count += plant == type ? 1 : 0;
    }
    return count;
}

bool is_cross_star_formation(const std::array<std::array<int, 5>, 5>& plants) {
    const int puff = count_plant(plants, XPG_8);
    return count_plant(plants, YT_29) == 8 && count_plant(plants, DC_21) == 9 &&
        count_plant(plants, XRK_1) + puff == 8 && puff >= 1;
}

}  // namespace

int main(int argc, char** argv) {
    try {
        if (argc != 26) throw std::runtime_error("Expected exactly 25 plant codes");
        std::array<std::array<int, 5>, 5> plants{};
        std::array<int*, 5> rows{};
        for (int index = 0; index < 25; ++index) {
            const auto found = kPlantCodes.find(argv[index + 1]);
            if (found == kPlantCodes.end()) throw std::runtime_error("Unsupported plant code: " + std::string(argv[index + 1]));
            plants[index / 5][index % 5] = found->second;
        }
        for (int row = 0; row < 5; ++row) rows[row] = plants[row].data();

        const bool cross_star = is_cross_star_formation(plants);
        Puzzle puzzle(rows.data(), cross_star);
        json result = {
            {"mode", cross_star ? "cross-star" : "standard"},
            {"columns", cross_star
                ? json::array({"", "slow", "independent", "", ""})
                : json::array({"pole", "slow", "ladder", "football", "pole-ladder"})},
            {"rows", json::array()}
        };
        for (int row = 0; row < 5; ++row) {
            json values = json::array();
            for (int column = 0; column < 5; ++column) {
                values.push_back({{"text", puzzle.result[row][column]}, {"rating", puzzle.highlight[row][column]}});
            }
            result["rows"].push_back({{"row", row + 1}, {"values", values}});
        }
        std::cout << result.dump();
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what();
        return 1;
    }
}
