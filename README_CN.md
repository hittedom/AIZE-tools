# AIZE Suite

[English](README.md) | [简体中文](README_CN.md)

AIZE Suite 是一个面向开发者的《植物大战僵尸》**我是僵尸无尽**工具集，包含浏览器阵型编辑器、图形化/JSON 执行语言、原生游戏桥接、跳帧批量验证流程以及 SQLite 阵解数据库。

本项目**不包含**《植物大战僵尸》游戏程序，也不提供自动求解 AI。用户必须自行拥有兼容版本的正版游戏。

## 项目状态

- 主要目标版本：《植物大战僵尸》英文原版 `1.0.0.1051`，程序名为 `PlantsVsZombies.exe`。
- 宿主系统：64 位 Windows 10 或 Windows 11。
- 游戏进程：32 位；原生桥必须编译为 `Win32`/x86。
- 默认网页地址：`http://127.0.0.1:1437`。
- 默认后端：Toolkit Native。
- 可选兼容后端：RPZE。
- 模拟器后端：用于开发和确定性回归测试，不是游戏的逐帧精确替代品。

## 环境依赖

### Web 开发与测试必需环境

| 组件 | 版本要求 | 说明 |
| --- | --- | --- |
| Windows | Windows 10/11 x64 | 原生集成依赖 Win32 进程 API。 |
| Node.js | `>= 24` | 当前开发环境使用 Node.js `24.16.0`，并依赖内置的 `node:sqlite`。 |
| npm | 随 Node.js 提供 | 当前没有第三方 npm 运行时依赖。 |
| Git | 较新版本 | 仅用于源码管理。 |

### 编译 Toolkit Native 所需环境

| 组件 | 版本要求 | 说明 |
| --- | --- | --- |
| Visual Studio | Visual Studio 2022 | 安装“使用 C++ 的桌面开发”工作负载。 |
| MSVC 工具集 | v143 | 原生桥使用 C++17。 |
| Windows SDK | Windows 10 或 11 SDK | Win32 进程 API 所需。 |
| CMake | `>= 3.15` | 当前开发机使用 `3.31.0-rc1`。 |

### 可选 RPZE 后端

| 组件 | 已测试版本 | 说明 |
| --- | --- | --- |
| CPython | `3.11.9` x64 | RPZE 集成按 Python 3.11 维护。 |
| rpze | `0.2.3` | 供 `native/rpze_bridge.py` 使用。 |
| keystone-engine | `0.9.2` | RPZE 使用的汇编依赖。 |

创建 Python 3.11 虚拟环境并安装可选后端：

    py -3.11 -m venv .venv
    .venv\Scripts\python.exe -m pip install --upgrade pip
    .venv\Scripts\python.exe -m pip install rpze==0.2.3 keystone-engine==0.9.2

如果下载依赖需要本地代理：

    .venv\Scripts\python.exe -m pip install --proxy http://127.0.0.1:7900 rpze==0.2.3 keystone-engine==0.9.2

## 快速开始

克隆仓库并在不连接游戏的情况下验证 JavaScript 代码：

    git clone <repository-url>
    cd aize
    npm test
    npm run check

使用模拟器后端启动 Web 应用：

    $env:IZE_ADAPTER = "simulator"
    npm start

使用 Microsoft Edge 或 Google Chrome 打开 `http://127.0.0.1:1437`。

## 编译原生组件

将 Toolkit Native 桥编译为 32 位程序：

    npm run build:native

编译原生 IZE 算血器：

    npm run build:ize-calculator

生成的程序位于 `native/bin/`，该目录不会提交到 Git。

对应的 CMake 命令为：

    cmake -S native/toolkit_bridge -B native/toolkit_bridge/build -G "Visual Studio 17 2022" -A Win32
    cmake --build native/toolkit_bridge/build --config Release
    cmake -S native/ize_calculator -B native/ize_calculator/build -G "Visual Studio 17 2022" -A Win32
    cmake --build native/ize_calculator/build --config Release

## 连接真实游戏

1. 编译 `native/bin/aize_toolkit_bridge.exe`。
2. 启动兼容的 `PlantsVsZombies.exe`，进入“我是僵尸无尽”。
3. 启动 AIZE：

       $env:IZE_ADAPTER = "toolkit"
       npm start

4. 打开网页，并在页面要求时选择游戏程序。

原生后端与游戏版本强相关。当前内存地址和远程调用约定仅针对英文原版 `1.0.0.1051`；使用其他版本可能导致读取错误或游戏崩溃。

## RPZE 后端

使用 RPZE 连接当前游戏：

    $env:IZE_ADAPTER = "rpze"
    $env:IZE_RPZE_COMMAND = "$PWD\.venv\Scripts\python.exe"
    $env:IZE_RPZE_ARGS = '["native/rpze_bridge.py"]'
    npm start

当前游戏桥、维护桥和批量验证桥可以通过环境变量分别配置。

## 配置项

| 环境变量 | 用途 | 默认值 |
| --- | --- | --- |
| `PORT` | 本地 HTTP 端口 | `1437` |
| `IZE_ADAPTER` | `toolkit`、`rpze` 或 `simulator` | `toolkit` |
| `PVZ_PATH` | `PlantsVsZombies.exe` 的绝对路径 | 配置后从 `config/runtime.json` 读取 |
| `PVZ_PID` | 明确指定游戏进程 PID | 自动选择唯一可见窗口进程 |
| `AIZE_DATABASE_FILE` | SQLite 数据库路径 | `data/aize.db` |
| `AIZE_CONFIG_FILE` | 运行时配置文件 | `config/runtime.json` |
| `IZE_TOOLKIT_COMMAND` | Toolkit Native 程序路径 | `native\bin\aize_toolkit_bridge.exe` |
| `IZE_RPZE_COMMAND` | RPZE 使用的 Python 解释器 | 配置的项目本地 Python 路径 |
| `IZE_RPZE_ARGS` | RPZE 桥参数 JSON 数组 | `["native/rpze_bridge.py"]` |
| `IZE_BATCH_COMMAND` | 批量验证桥命令 | 默认使用 RPZE Python 进行跳帧验证 |
| `IZE_BATCH_ARGS` | 批量验证桥参数 JSON 数组 | `["native/rpze_bridge.py"]` |
| `IZE_MAINTENANCE_COMMAND` | 重置场地等维护操作使用的桥 | 由后端决定 |

`config/runtime.json` 中的本机路径、SQLite 数据库、日志、原生编译产物、便携运行环境和测试数据均不会提交到 Git。

## 数据库导出

网页可以导出一致的单文件 SQLite 快照。导出过程使用 SQLite 在线备份 API，会包含已经提交但仍位于 WAL 中的数据和阵解候选表 `solution_candidates`，并默认移除本地执行历史。单次测试成功或多轮测试达标后会自动记录候选；仅当阵型、阵解、需求阳光和最低初始阳光四项完全一致时才去重。

命令行导出方式：

    node src/cli.js export-db build/aize-solutions.db

只有维护者备份需要使用 `--include-runs`：

    node src/cli.js export-db build/aize-full.db --include-runs

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm start` | 启动本地 Web 服务。 |
| `npm test` | 运行完整 Node.js 测试套件。 |
| `npm run check` | 执行 JavaScript 语法检查。 |
| `npm run build:native` | 编译 x86 Toolkit Native 桥。 |
| `npm run build:ize-calculator` | 编译 x86 IZE 算血器。 |
| `npm run demo` | 运行示例阵型和执行脚本。 |
| `node src/cli.js validate <script.json>` | 验证执行语言 JSON。 |
| `node src/cli.js formation <formation.txt>` | 解析并规范化阵型。 |
| `node src/cli.js export-db <output.db>` | 导出已验证阵解。 |

## 仓库结构

- `src/domain/`：阵型解析、执行语言、条件和执行器规则。
- `src/application/`：应用服务和流程编排。
- `src/adapters/`：模拟器和 JSON-line RPC 适配器。
- `src/infrastructure/`：SQLite、运行时配置和算血器集成。
- `public/`：浏览器 UI 和可视化节点编辑器。
- `native/toolkit_bridge/`：x86 C++ Toolkit Native 桥。
- `native/ize_calculator/`：原生 IZE 算血器。
- `native/rpze_bridge.py`：可选 RPZE JSON-line 桥。
- `test/`：单元测试和 HTTP 集成测试。
- `docs/`：架构、API、计时和后端设计文档。
- `scripts/`：研究、入库、打包和验证工具。

## 安全与法律说明

- 原生后端会使用 `OpenProcess`、`ReadProcessMemory`、`WriteProcessMemory` 和远程游戏调用。安全软件可能将编译后的桥识别为游戏修改器或进程注入工具。
- 不要建议用户全局关闭杀毒软件。建议从源码编译，并对发布的二进制文件核对哈希。
- 仓库中不得包含《植物大战僵尸》游戏程序、用户游戏文件、私人数据库或便携 Python/Node 环境。
- `public/assets/plants/` 下的植物卡片图片来源记录在 `public/assets/plants/SOURCE.md`。公开发布前应确认美术资源的再分发权利。
- AIZE Suite 使用 GNU General Public License v3.0 开源，完整条款见 `LICENSE`。

## 文档

建议从以下文档开始：

- `docs/design.md`
- `docs/api.md`
- `docs/toolkit-native-backend.md`
- `docs/timing-config.md`
