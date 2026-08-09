# 单破自动入库任务

`scripts/single-lane-ingest.mjs` 实现 `peomptv2.md` 中的自动流程：

1. 启动一个独立、持久的 RPZE 测试进程作为阵型生成器；跳过不具普适性的第一关后读取随机五行阵型。
2. 将每一行移动到第一行，目标设置为第一路，初始阳光设置为 2000。
3. 若数据库已有当前单破，只生成阳光成本严格低于当前解的候选；算血器明确否定的对应候选不会进入测试。
4. 所有剩余候选先在同一个持久 PVZ 进程中各执行 1 次真实预筛，再将通过者按阳光档位二分查找；正式验证仍需执行 200 次且成功不少于 196 次。
5. 五行完成后在同一个生成器 PVZ 进程内直接跳到下一关，不重复启动游戏，也不操作玩家当前打开的 PVZ。
6. 无法自动解决的阵型写入 `data/single-lane-unresolved.xlsx`。

同一植物阵型与目标行只保留一条正式解；若再次验证出更低的平均阳光消耗，则覆盖旧解，否则保留原记录。

阵型生成进程和 200 次正式验证进程相互独立。生成器只负责连续跳关和提取阵型；服务端批量 RPZE 后端负责真实验证。
每次真实批量验证前都会在独立 RPZE 进程中强制开启自动收集，确保向日葵吐出的阳光全部计入结尾阳光；因此平均阳光消耗等于真实僵尸净消耗，而不是未拾取阳光造成的虚高值。

## 启动

服务使用 Toolkit 执行普通操作，使用 RPZE 官方跳帧进行批量验证：

```powershell
$env:IZE_ADAPTER='toolkit'
$env:IZE_BATCH_COMMAND='D:\Code\aize\.python311\python.exe'
$env:IZE_BATCH_ARGS='["native/rpze_bridge.py"]'
npm start
```

另开终端启动两万轮任务：

```powershell
$env:AIZE_ROUNDS='20000'
$env:AIZE_TRIALS='200'
$env:AIZE_MIN_SUCCESSES='196'
$env:AIZE_PILOT_TRIALS='1'
$env:AIZE_INITIAL_SUN='2000'
$env:AIZE_POLL_CS='100'
$env:AIZE_GENERATOR_COMMAND='D:\Code\aize\.python311\python.exe'
$env:AIZE_GENERATOR_ARGS='["native/rpze_bridge.py"]'
npm run ingest:single-lane
```

## 断点与输出

- `data/single-lane-ingest-progress.json`：断点进度；任务重启后自动续跑。
- `data/single-lane-ingest.jsonl`：候选筛选、正式验证、入库和跳关日志。
- `data/single-lane-unresolved.jsonl`：无法自动解决的原始记录。
- `data/single-lane-unresolved.xlsx`：供人工或 LLM 复核的 Excel 表。
- `AIZE_LLM_COMMAND`：可选外部 LLM 命令；从标准输入读取上下文 JSON，输出 `{ "candidateIds": [...] }`。

## 可调参数

| 环境变量 | 默认值 | 说明 |
|---|---:|---|
| `AIZE_ROUNDS` | 20000 | 总轮数 |
| `AIZE_TRIALS` | 200 | 正式验证次数 |
| `AIZE_MIN_SUCCESSES` | 196 | 最少成功次数 |
| `AIZE_PILOT_TRIALS` | 1 | 候选单次预筛次数 |
| `AIZE_MAX_SINGLE_LANE_COST` | 250 | 自动候选最高阳光 |
| `AIZE_EXECUTION_TIMEOUT_CS` | 12000 | 单次解阵最长 120 秒游戏时间，单位 cs |
| `AIZE_POLL_CS` | 500 | 持续条件跳帧轮询间隔 |
| `AIZE_ROW_TIMEOUT_MS` | 120000 | 一个单行阵型从计算到验证的墙钟时间上限 |
| `AIZE_MAX_ROWS_THIS_RUN` | 0 | 单次最多处理行数；0 表示不限 |
| `AIZE_GENERATOR_COMMAND` | `D:\Code\aize\.python311\python.exe` | 独立阵型生成器的 Python 3.11 解释器 |
| `AIZE_GENERATOR_ARGS` | `["native/rpze_bridge.py"]` | 独立阵型生成器参数，JSON 字符串数组 |

候选仅使用过关、僵尸死亡、植物死亡等持续状态判断，因此 500cs 跳帧轮询不会跳过瞬时触发条件。
