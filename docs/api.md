# REST API

所有接口使用 UTF-8 JSON。

- `GET /health`、`GET /ready`：健康检查。
- `GET /api/language/template`：执行语言模板。
- `POST /api/formations/parse`：解析阵型。
- `POST /api/language/validate`：校验语言。
- `POST /api/solutions/query`：查询最优阵解。
- `PUT /api/solutions/verify`：执行 1-1000 次，达标后择优入库。
- `POST /api/executions`：执行一次。
- `GET /api/game/formation`：读取当前游戏阵型。
- `POST /api/auto-run`：AI 自动冲关保留接口。

主要请求字段：`formationText`、`language`、`simulator`、`mode`；`POST /api/executions` 在冲关模式可传 `autoAdvance`，默认 `true`；批量验证增加 `trials` 和 `store`。当 `mode="single-lane"` 且 `store=false` 时，验证始终跑满 `trials`，并且不写入正式解表或候选表。错误统一返回 `{ error: { code, message, details } }`。
