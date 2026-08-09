const baseUrl = process.env.AIZE_URL ?? "http://127.0.0.1:1437";
const rounds = Number(process.env.AIZE_ROUNDS ?? 10);
const delayMs = Number(process.env.AIZE_ROUND_DELAY_MS ?? 1200);
let carriedSun = Number(process.env.AIZE_INITIAL_SUN ?? 250);

const allSunflowers = Array.from({ length: 5 }, () => "h h h h h");
const language = {
  version: 1,
  entry: "spawn_all",
  meta: { test: "continuous-rush-v1" },
  nodes: {
    spawn_all: {
      actions: [{
        op: "spawn",
        zombies: Array.from({ length: 5 }, (_, index) => ({ id: `imp_r${index + 1}`, type: "imp", row: index + 1, col: 6 }))
      }],
      transition: { type: "goto", target: "wait_goal" }
    },
    wait_goal: {
      actions: [{ op: "wait", until: { kind: "goal.reached" }, timeoutCs: 30000, pollCs: 5 }],
      transition: { type: "branch", condition: { kind: "goal.reached" }, then: "success", else: "failure" }
    },
    success: { actions: [], transition: { type: "finish", result: "success" } },
    failure: { actions: [], transition: { type: "finish", result: "failure", reason: "连续冲关未完成全部五路" } }
  }
};

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, { headers: { "content-type": "application/json" }, ...options });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error?.message ?? `HTTP ${response.status}`);
  return body;
}

await request("/api/game/auto-collect", { method: "PUT", body: JSON.stringify({ enabled: true }) });
const results = [];
let previousEndlessRound = null;

for (let round = 1; round <= rounds; round += 1) {
  const initialSun = carriedSun;
  const formationText = ["1 2 3 4 5", String(initialSun), ...allSunflowers].join("\n");
  const result = await request("/api/executions", {
    method: "POST",
    body: JSON.stringify({ formationText, language, simulator: false, mode: "continuous-test" })
  });
  const record = {
    round,
    initialSun,
    success: result.success,
    sunRemaining: result.sunRemaining,
    sunSpent: result.sunSpent,
    durationCs: result.durationCs,
    endlessRound: result.endlessRound,
    advancedToRound: result.advancedToRound,
    advancedBoardBrains: result.advancedBoardBrains,
    giftDue: result.giftDue,
    giftClaimed: result.giftClaimed,
    targetRowsCompleted: result.targetRowsCompleted,
    failureReason: result.failureReason
  };
  results.push(record);
  console.log(JSON.stringify(record));
  if (!result.success) throw new Error(`Round ${round} failed: ${result.failureReason}`);
  if (result.advancedToRound <= result.endlessRound) {
    throw new Error(`Round ${round} did not automatically advance: ${result.endlessRound} -> ${result.advancedToRound}`);
  }
  if (result.advancedBoardBrains !== 5) {
    throw new Error(`Round ${round} advanced to an uninitialized board: expected 5 brains, found ${result.advancedBoardBrains ?? 0}`);
  }
  if (result.giftDue && !result.giftClaimed) {
    throw new Error(`Round ${round} gift was not claimed`);
  }
  if (previousEndlessRound !== null && result.endlessRound <= previousEndlessRound) {
    throw new Error(`Round ${round} did not advance: ${previousEndlessRound} -> ${result.endlessRound}`);
  }
  previousEndlessRound = result.endlessRound;
  carriedSun = result.sunRemaining;
  if (round < rounds) await new Promise((resolve) => setTimeout(resolve, delayMs));
}

console.log(JSON.stringify({ success: true, rounds, initialSun: results[0].initialSun, finalSun: carriedSun, results }, null, 2));
