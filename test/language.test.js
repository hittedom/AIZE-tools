import test from "node:test";
import assert from "node:assert/strict";
import { parseScript, scriptTemplate } from "../src/domain/language.js";
import { compileNodeCondition, compileVisualCondition, defaultVisualCondition, hpToPeas, instantiateTemplateNodes, metalNodeCandidates, migrateConditionModel, nodeReferenceLabel, normalizeReferences, peasToHp, pixelToGridPosition, preciseDiggerCountdownCs, summarizeNode, templateNameExists, translateScriptToVisualNodes, visualAutomaticSunThreshold, visualBundledSunThreshold, visualConditionDefaultValue } from "../public/visual-editor.js";
import { PLANTS, ZOMBIES } from "../public/plant-data.js";
import { zombieCost } from "../src/domain/zombies.js";

test("??????????", () => {
  const script = parseScript(JSON.stringify(scriptTemplate()));
  assert.equal(script.version, 1);
});

test("??????", () => {
  const script = { version: 1, entry: "a", nodes: { a: { actions: [], transition: { type: "goto", target: "b" } }, b: { actions: [], transition: { type: "goto", target: "a" } } } };
  assert.throws(() => parseScript(script), (error) => error.code === "SCRIPT_UNBOUNDED_LOOP");
});

test("?????????????", () => {
  const script = { version: 1, entry: "a", nodes: { a: { maxVisits: 2, actions: [], transition: { type: "goto", target: "b" } }, b: { actions: [], transition: { type: "goto", target: "a" } } } };
  assert.doesNotThrow(() => parseScript(script));
});

test("visual editor trigger conditions are valid", () => {
  const script = {
    version: 1,
    entry: "wait",
    nodes: {
      wait: {
        actions: [{ op: "wait", until: { kind: "zombie.spawn.elapsed.gte", id: "z1", value: 100 }, timeoutCs: 500 }],
        transition: { type: "goto", target: "spawn" }
      },
      spawn: {
        actions: [{ op: "spawn", zombies: [{ id: "z1", type: "bucket", row: 5, col: 9 }] }],
        transition: { type: "finish", result: "failure" }
      }
    }
  };
  assert.doesNotThrow(() => parseScript(script));
});

test("row-not-completed conditions compile and validate", () => {
  assert.deepEqual(defaultVisualCondition([], "row_not_completed"), { kind: "row_not_completed", row: 1 });
  assert.deepEqual(compileVisualCondition({ kind: "row_not_completed", row: 4 }), { kind: "row.not_completed", row: 4 });
  const script = scriptTemplate();
  script.nodes.wait_goal.actions[0].until = { kind: "row.not_completed", row: 4 };
  assert.doesNotThrow(() => parseScript(script));
});

test("magnet countdown and zombie metal conditions are valid", () => {
  const script = {
    version: 1,
    entry: "spawn",
    nodes: {
      spawn: {
        actions: [{ op: "spawn", zombies: [{ id: "digger_z1", type: "digger", row: 1, col: 6 }] }],
        transition: { type: "goto", target: "wait" }
      },
      wait: {
        actions: [{ op: "wait", until: { kind: "all", conditions: [
          { kind: "plant.magnet.countdown.lte", row: 1, col: 1, value: 300 },
          { kind: "plant.ize.sun.remaining.lte", row: 1, col: 2, value: 100 },
          { kind: "plant.ize.sun.remaining.gte", row: 1, col: 2, value: 50 },
          { kind: "plant.attack.slowest", row: 1, col: 1 },
          { kind: "plant.memory.before", row: 1, col: 1, otherRow: 1, otherCol: 2 },
          { kind: "zombie.memory.before", id: "digger_z1", otherId: "digger_z1" },
          { kind: "zombie.metal.removed", id: "digger_z1" }
        ] } }],
        transition: { type: "finish", result: "success" }
      }
    }
  };
  assert.doesNotThrow(() => parseScript(script));
});

test("visual editor fixes an invalid first-node reference trigger", () => {
  const nodes = [{ id: "n1", trigger: "node_finished", reference: "" }, { id: "n2", trigger: "node_finished", reference: "n1" }];
  normalizeReferences(nodes);
  assert.equal(nodes[0].trigger, "immediate");
  assert.equal(nodes[0].reference, "");
  assert.equal(nodes[1].reference, "n1");
});

test("language rejects zombie conditions that reference no spawn", () => {
  const script = scriptTemplate();
  script.nodes.wait_goal.actions[0].until = { kind: "zombie.dead", id: "_z1" };
  assert.throws(() => parseScript(script), /unknown id: _z1/);
});

test("wait timeout is optional and global execution timeout is validated", () => {
  const script = scriptTemplate();
  delete script.nodes.wait_goal.actions[0].timeoutCs;
  script.meta = { executionTimeoutCs: 60000 };
  assert.doesNotThrow(() => parseScript(script));
  script.meta.executionTimeoutCs = 0;
  assert.throws(() => parseScript(script), (error) => error.code === "SCRIPT_TIMEOUT");
});

test("collapsed node summary includes position and the selected sun condition", () => {
  const summary = summarizeNode({ zombieType: "cone", row: 3, col: 6, trigger: "sun_gte", value: 75 });
  assert.match(summary, /3-6/);
  assert.match(summary, /75/);
});

test("legacy visual conditions migrate to condition rows", () => {
  const node = migrateConditionModel({ id: "n2", trigger: "node_finished", reference: "n1", value: 100 }, 1);
  assert.deepEqual(node.conditionRows, [[{ kind: "node_finished", reference: "n1", plantRow: undefined, plantCol: undefined, value: 100 }]]);
  assert.equal(node.sunThreshold, null);
  assert.equal("trigger" in node, false);
});

test("visual condition rows compile as OR of row-level AND expressions with global sun", () => {
  const condition = compileNodeCondition({
    conditionRows: [
      [{ kind: "plant_alive", plantRow: 1, plantCol: 1 }, { kind: "plant_dead", plantRow: 1, plantCol: 2 }],
      [{ kind: "node_finished", reference: "n1" }]
    ],
    sunThreshold: 150
  });
  assert.equal(condition.kind, "all");
  assert.equal(condition.conditions[0].kind, "any");
  assert.equal(condition.conditions[0].conditions[0].kind, "all");
  assert.deepEqual(condition.conditions[1], { kind: "sun.gte", value: 150 });
});

test("an unselected sun condition defaults to zombie cost", () => {
  assert.deepEqual(compileNodeCondition({ zombieType: "cone", conditionRows: [], sunThreshold: null }), { kind: "sun.gte", value: 75 });
  assert.equal(visualBundledSunThreshold([
    { zombieType: "cone", bundleWithPrevious: false },
    { zombieType: "imp", bundleWithPrevious: true }
  ], 0), 125);
  assert.match(summarizeNode({ zombieType: "bucket", row: 1, col: 6, conditionRows: [], sunThreshold: null }), /125/);
});

test("precise digger magnet countdown defaults to 587cs", () => {
  assert.equal(visualConditionDefaultValue("plant_magnet_countdown_lte"), 587);
});

test("precise digger defaults to emergence column one", () => {
  const node = migrateConditionModel({ id: "n2", nodeMode: "precise_digger", col: 8 }, 1);
  assert.equal(node.emergeCol, 1);
});

test("node references include id, zombie type, and position", () => {
  assert.equal(nodeReferenceLabel({ id: "n7", zombieType: "cone", row: 3, col: 6 }), "n7 · 路障僵尸 · 3-6");
});

test("precise digger timing table uses placement-to-emergence distance", () => {
  assert.equal(preciseDiggerCountdownCs(8, 3), 587);
  assert.equal(preciseDiggerCountdownCs(6, 5), 117);
  assert.equal(preciseDiggerCountdownCs(9, 2), 822);
  assert.equal(preciseDiggerCountdownCs(9, 1), 939);
});

test("precise digger previous-node candidates only include metal zombies", () => {
  const nodes = ["imp", "bucket", "football", "cone", "ladder", "digger", "pole", "bungee", "dancer"].map((zombieType, index) => ({ id: `n${index + 1}`, zombieType }));
  assert.deepEqual(metalNodeCandidates(nodes, nodes.length).map((node) => node.zombieType), ["bucket", "football", "ladder", "digger"]);
});

test("precise digger compiles removed-metal, any-magnet countdown, and sun", () => {
  assert.deepEqual(compileNodeCondition({
    nodeMode: "precise_digger",
    zombieType: "digger",
    col: 8,
    emergeCol: 3,
    precisePrevious: "n1",
    sunThreshold: null
  }), {
    kind: "all",
    conditions: [
      { kind: "zombie.metal.removed", id: "n1_z1" },
      { kind: "plant.magnet.any.countdown.lte", value: 587 },
      { kind: "sun.gte", value: 125 }
    ]
  });
});

test("plant slowest-attack and memory visual conditions compile", () => {
  assert.deepEqual(compileNodeCondition({ zombieType: "imp", conditionRows: [[
    { kind: "plant_attack_slowest", plantRow: 1, plantCol: 2 },
    { kind: "plant_memory_before", plantRow: 1, plantCol: 2, otherPlantRow: 3, otherPlantCol: 4 }
  ]], sunThreshold: 50 }), {
    kind: "all",
    conditions: [
      { kind: "all", conditions: [
        { kind: "plant.attack.slowest", row: 1, col: 2 },
        { kind: "plant.memory.before", row: 1, col: 2, otherRow: 3, otherCol: 4 }
      ] },
      { kind: "sun.gte", value: 50 }
    ]
  });
});

test("IZE sunflower remaining-sun visual conditions compile", () => {
  assert.deepEqual(compileVisualCondition({ kind: "plant_ize_sun_remaining_lte", plantRow: 2, plantCol: 4, value: 75 }), {
    kind: "plant.ize.sun.remaining.lte", row: 2, col: 4, value: 75
  });
  assert.deepEqual(compileVisualCondition({ kind: "plant_ize_sun_remaining_gte", plantRow: 3, plantCol: 1, value: 150 }), {
    kind: "plant.ize.sun.remaining.gte", row: 3, col: 1, value: 150
  });
});

test("zombie health UI converts peas while keeping raw HP in code", () => {
  assert.equal(hpToPeas(70), 3.5);
  assert.equal(hpToPeas(640), 32);
  assert.equal(hpToPeas(1000), 50);
  assert.equal(hpToPeas(1370), 68.5);
  assert.equal(peasToHp(3.5), 70);
  assert.deepEqual(compileVisualCondition({ kind: "node_hp_lte", reference: "n1", value: peasToHp(12.5) }), {
    kind: "zombie.hp.lte", id: "n1_z1", value: 250
  });
  assert.deepEqual(defaultVisualCondition([{ id: "n1", zombieType: "bucket" }], "node_hp_lte"), {
    kind: "node_hp_lte", reference: "n1", value: 1370
  });
  assert.deepEqual(Object.fromEntries(ZOMBIES.map((zombie) => [zombie.value, zombie.hp])), {
    imp: 70, cone: 640, pole: 500, bucket: 1370, bungee: 450, digger: 370, ladder: 1000, football: 1670, dancer: 500
  });
});

test("pole landing visual condition only references a pole node", () => {
  const references = [{ id: "n1", zombieType: "bucket" }, { id: "n2", zombieType: "pole" }];
  assert.deepEqual(defaultVisualCondition(references, "node_pole_landed"), { kind: "node_pole_landed", reference: "n2" });
  assert.deepEqual(compileVisualCondition({ kind: "node_pole_landed", reference: "n2" }), { kind: "zombie.pole.landed", id: "n2_z1" });
  assert.deepEqual(defaultVisualCondition(references, "node_x_lte"), { kind: "node_x_lte", reference: "n2", value: 5 });
  assert.deepEqual(compileVisualCondition({ kind: "node_x_lte", reference: "n2", value: 6.25 }), { kind: "zombie.grid.lte", id: "n2_z1", value: 6.25 });
  assert.equal(pixelToGridPosition(400), 5);
  assert.equal(pixelToGridPosition(420), 5.25);
});

test("plant and zombie stack visual conditions compile left-address-before-right", () => {
  assert.deepEqual(compileNodeCondition({ zombieType: "imp", conditionRows: [[
    { kind: "plant_stack", plantRow: 1, plantCol: 1, otherPlantRow: 2, otherPlantCol: 2 },
    { kind: "zombie_stack", leftReference: "n1", rightReference: "n2" }
  ]], sunThreshold: 50 }), {
    kind: "all",
    conditions: [
      { kind: "all", conditions: [
        { kind: "plant.memory.before", row: 1, col: 1, otherRow: 2, otherCol: 2 },
        { kind: "zombie.memory.before", id: "n1_z1", otherId: "n2_z1" }
      ] },
      { kind: "sun.gte", value: 50 }
    ]
  });
});

test("template insertion remaps internal node references", () => {
  const result = instantiateTemplateNodes([
    { id: "opening", zombieType: "bucket", conditionRows: [] },
    { id: "follow", zombieType: "digger", conditionRows: [[{ kind: "node_finished", reference: "opening" }]], precisePrevious: "opening", terminationCondition: { kind: "node_placed", reference: "opening" }, bundleWithPrevious: true }
  ], 4);
  assert.deepEqual(result.nodes.map((node) => node.id), ["n5", "n6"]);
  assert.equal(result.nodes[1].conditionRows[0][0].reference, "n5");
  assert.equal(result.nodes[1].precisePrevious, "n5");
  assert.equal(result.nodes[1].terminationCondition.reference, "n5");
  assert.equal(result.nodes[1].bundleWithPrevious, true);
  assert.equal(result.sequence, 6);
});

test("template insertion remaps arbitrary bundle targets", () => {
  const result = instantiateTemplateNodes([
    { id: "root", zombieType: "cone", row: 1, conditionRows: [] },
    { id: "middle", zombieType: "imp", row: 2, conditionRows: [] },
    { id: "follower", zombieType: "imp", row: 3, bundleTarget: "root", bundleWithPrevious: true, placementDelayCs: 10 }
  ], 4);
  assert.equal(result.nodes[2].bundleTarget, "n5");
  assert.equal(result.nodes[2].bundleWithPrevious, true);
});

test("legacy previous-node bundles migrate to an explicit target", () => {
  const nodes = [
    { id: "n1", zombieType: "cone" },
    { id: "n2", zombieType: "imp" },
    { id: "n3", zombieType: "imp", bundleWithPrevious: true }
  ];
  normalizeReferences(nodes);
  assert.equal(nodes[2].bundleTarget, "n2");
});

test("template insertion remaps both zombie-stack selectors", () => {
  const result = instantiateTemplateNodes([
    { id: "a", zombieType: "imp", conditionRows: [] },
    { id: "b", zombieType: "imp", conditionRows: [] },
    { id: "c", zombieType: "imp", conditionRows: [[{ kind: "zombie_stack", leftReference: "a", rightReference: "b" }]] }
  ], 0);
  assert.deepEqual(result.nodes[2].conditionRows[0][0], { kind: "zombie_stack", leftReference: "n1", rightReference: "n2" });
});

test("variable-row template insertion remaps placement and row-scoped conditions", () => {
  const result = instantiateTemplateNodes([
    {
      id: "opening",
      zombieType: "bucket",
      row: 2,
      conditionRows: [[
        { kind: "plant_hp_lte", plantRow: 2, plantCol: 4, value: 100 },
        { kind: "plant_stack", plantRow: 2, plantCol: 1, otherPlantRow: 3, otherPlantCol: 2 }
      ]],
      terminationCondition: { kind: "row_completed", row: 2 }
    }
  ], 0, 5);
  assert.equal(result.nodes[0].row, 5);
  assert.equal(result.nodes[0].conditionRows[0][0].plantRow, 5);
  assert.equal(result.nodes[0].conditionRows[0][1].plantRow, 5);
  assert.equal(result.nodes[0].conditionRows[0][1].otherPlantRow, 5);
  assert.equal(result.nodes[0].terminationCondition.row, 5);
});

test("fixed-row templates preserve rows and variable-row templates validate target rows", () => {
  const fixed = instantiateTemplateNodes([{ id: "a", zombieType: "imp", row: 3, conditionRows: [] }]);
  assert.equal(fixed.nodes[0].row, 3);
  assert.throws(() => instantiateTemplateNodes([{ id: "a", zombieType: "imp", row: 3, conditionRows: [] }], 0, 6), /between 1 and 5/);
});

test("template names are unique without case sensitivity and support excluding the renamed template", () => {
  const templates = [{ id: "a", name: "单小鬼" }, { id: "b", name: "矿工接小鬼" }];
  assert.equal(templateNameExists(templates, " 单小鬼 "), true);
  assert.equal(templateNameExists(templates, "矿工接小鬼", "b"), false);
  assert.equal(templateNameExists(templates, "新模板"), false);
});

test("normalization keeps precise and loop nodes unbundled and repairs metal references", () => {
  const nodes = [
    { id: "n1", zombieType: "imp" },
    { id: "n2", zombieType: "bucket" },
    { id: "n3", nodeMode: "precise_digger", zombieType: "digger", precisePrevious: "n1", bundleWithPrevious: true },
    { id: "n4", nodeMode: "loop", zombieType: "imp", bundleWithPrevious: true }
  ];
  normalizeReferences(nodes);
  assert.equal(nodes[2].precisePrevious, "n2");
  assert.equal(nodes[2].bundleWithPrevious, false);
  assert.equal(nodes[3].bundleWithPrevious, false);
});

test("every selectable plant uses a local original card image", () => {
  assert.equal(PLANTS[0].image, null);
  assert.equal(PLANTS.slice(1).every((plant) => plant.image?.startsWith("/assets/plants/cards/") && plant.image.endsWith(".png")), true);
});

test("I, Zombie visual options reject the unavailable normal zombie", () => {
  assert.equal(ZOMBIES.some((zombie) => zombie.value === "normal"), false);
  assert.throws(() => zombieCost("normal"), /Unsupported zombie type/);
});

test("pasted execution code translates waits, delays and spawn batches into visual nodes", () => {
  const script = {
    version: 1,
    entry: "spawn_first",
    nodes: {
      spawn_first: {
        actions: [{ op: "spawn", zombies: [{ id: "n1_z1", type: "cone", row: 1, col: 6 }] }],
        transition: { type: "goto", target: "wait_second" }
      },
      wait_second: {
        maxVisits: 100,
        actions: [{ op: "wait", until: { kind: "zombie.dead", id: "n1_z1" }, pollCs: 1 }, { op: "sleep", cs: 25 }],
        transition: { type: "branch", condition: { kind: "zombie.dead", id: "n1_z1" }, then: "spawn_batch", else: "wait_second" }
      },
      spawn_batch: {
        actions: [{ op: "spawn", zombies: [
          { id: "n2_z1", type: "imp", row: 2, col: 6 },
          { id: "n3_z1", type: "bucket", row: 3, col: 6 }
        ] }],
        transition: { type: "finish", result: "success" }
      }
    }
  };
  const nodes = translateScriptToVisualNodes(script);
  assert.equal(nodes.length, 3);
  assert.deepEqual(nodes[0].conditionRows, []);
  assert.deepEqual(nodes[1].conditionRows, [[{ kind: "node_finished", reference: "n1" }]]);
  assert.equal(nodes[1].placementDelayCs, 25);
  assert.equal(nodes[2].bundleWithPrevious, true);
});

test("compound conditions translate into visual rows and global sun", () => {
  const script = {
    version: 1,
    entry: "wait",
    nodes: {
      wait: {
        actions: [{ op: "wait", until: { kind: "all", conditions: [{ kind: "sun.gte", value: 100 }, { kind: "plant.alive", row: 1, col: 1 }] } }],
        transition: { type: "goto", target: "spawn" }
      },
      spawn: {
        actions: [{ op: "spawn", zombies: [{ id: "z1", type: "imp", row: 1, col: 6 }] }],
        transition: { type: "finish", result: "success" }
      }
    }
  };
  const nodes = translateScriptToVisualNodes(script);
  assert.deepEqual(nodes[0].conditionRows, [[{ kind: "plant_alive", plantRow: 1, plantCol: 1 }]]);
  assert.equal(nodes[0].sunThreshold, 100);
});

test("sun nested inside OR is not mistranslated as a global condition", () => {
  const script = {
    version: 1,
    entry: "wait",
    nodes: {
      wait: {
        actions: [{ op: "wait", until: { kind: "any", conditions: [{ kind: "sun.gte", value: 100 }, { kind: "plant.alive", row: 1, col: 1 }] } }],
        transition: { type: "goto", target: "spawn" }
      },
      spawn: {
        actions: [{ op: "spawn", zombies: [{ id: "z1", type: "imp", row: 1, col: 6 }] }],
        transition: { type: "finish", result: "success" }
      }
    }
  };
  assert.throws(() => translateScriptToVisualNodes(script), /sun\.gte inside OR/);
});

test("repair observer nodes do not add an automatic sun condition", () => {
  const node = { id: "repair-1", nodeMode: "repair_observe", row: 3, conditionRows: [], sunThreshold: null, purpose: { kind: "row_completed" } };
  assert.equal(compileNodeCondition(node), null);
  assert.equal(visualAutomaticSunThreshold(node), 0);
  assert.match(summarizeNode(node), /记录用户手动补僵尸/);
});

test("reference normalization skips repair observer nodes", () => {
  const nodes = [
    { id: "n1", zombieType: "imp" },
    { id: "repair-1", nodeMode: "repair_observe", row: 1 },
    { id: "n2", zombieType: "cone", conditionRows: [[{ kind: "node_finished", reference: "repair-1" }]] }
  ];
  normalizeReferences(nodes);
  assert.equal(nodes[2].conditionRows[0][0].reference, "n1");
});
