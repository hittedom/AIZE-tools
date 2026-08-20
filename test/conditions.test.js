import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCondition, zombieGridToPixel, zombiePixelToGrid } from "../src/domain/conditions.js";

const snapshot = {
  timeCs: 100,
  sun: 500,
  plants: [
    { code: "h", row: 1, col: 1, hp: 239, alive: true, memoryAddress: 0x1000 },
    { code: "c", row: 2, col: 3, alive: true, magnetState: "sucking", stateCountdownCs: 240, attackSlowest: true, memoryAddress: 0x2000 },
    { row: 4, col: 5, alive: true, magnetState: "charging", stateCountdownCs: 800, generateCountdownCs: 120, launchCountdownCs: 0, memoryAddress: 0x3000 },
    { row: 5, col: 5, alive: true, magnetState: "ready", stateCountdownCs: 0 }
  ],
  zombies: [
    { id: "digger_z1", alive: true, hasMetal: false, memoryAddress: 0x5000 },
    { id: "bucket_z1", alive: true, hasMetal: true, memoryAddress: 0x6000 },
    { id: "dead_z1", alive: false, hasMetal: false },
    { id: "pole_z1", alive: true, poleLanded: true, x: 420 }
  ]
};

test("IZE sunflower remaining sun follows its current health stage", () => {
  assert.equal(evaluateCondition({ kind: "plant.ize.sun.remaining.lte", row: 1, col: 1, value: 150 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "plant.ize.sun.remaining.gte", row: 1, col: 1, value: 150 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "plant.ize.sun.remaining.gte", row: 1, col: 1, value: 175 }, snapshot), false);
  assert.equal(evaluateCondition({ kind: "plant.ize.sun.remaining.lte", row: 4, col: 5, value: 200 }, snapshot), false);
});

test("magnet-shroom state and remaining countdown conditions", () => {
  assert.equal(evaluateCondition({ kind: "plant.magnet.sucking", row: 2, col: 3 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "plant.magnet.countdown.lte", row: 2, col: 3, value: 250 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "plant.magnet.countdown.lte", row: 4, col: 5, value: 250 }, snapshot), false);
  assert.equal(evaluateCondition({ kind: "plant.magnet.countdown.lte", row: 5, col: 5, value: 587 }, snapshot), false);
  assert.equal(evaluateCondition({ kind: "plant.magnet.any.countdown.lte", value: 250 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "plant.magnet.any.countdown.lte", value: 200 }, snapshot), false);
});

test("row completion condition reads completed target rows", () => {
  assert.equal(evaluateCondition({ kind: "row.completed", row: 3 }, { ...snapshot, targetRowsCompleted: [1, 3] }), true);
  assert.equal(evaluateCondition({ kind: "row.completed", row: 5 }, { ...snapshot, targetRowsCompleted: [1, 3] }), false);
  assert.equal(evaluateCondition({ kind: "row.not_completed", row: 3 }, { ...snapshot, targetRowsCompleted: [1, 3] }), false);
  assert.equal(evaluateCondition({ kind: "row.not_completed", row: 5 }, { ...snapshot, targetRowsCompleted: [1, 3] }), true);
});

test("plant slowest-attack timing and memory-order conditions", () => {
  assert.equal(evaluateCondition({ kind: "plant.attack.slowest", row: 2, col: 3 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "plant.attack.slowest", row: 4, col: 5 }, snapshot), false);
  assert.equal(evaluateCondition({ kind: "plant.memory.before", row: 2, col: 3, otherRow: 4, otherCol: 5 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "plant.memory.after", row: 4, col: 5, otherRow: 2, otherCol: 3 }, snapshot), true);
});

test("zombie metal conditions distinguish equipped and removed states", () => {
  assert.equal(evaluateCondition({ kind: "zombie.metal.present", id: "bucket_z1" }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "zombie.metal.removed", id: "digger_z1" }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "zombie.metal.removed", id: "dead_z1" }, snapshot), false);
});

test("zombie stack condition compares live zombie memory addresses", () => {
  assert.equal(evaluateCondition({ kind: "zombie.memory.before", id: "digger_z1", otherId: "bucket_z1" }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "zombie.memory.before", id: "bucket_z1", otherId: "digger_z1" }, snapshot), false);
});

test("pole landing condition reads the post-vault walking phase", () => {
  assert.equal(evaluateCondition({ kind: "zombie.pole.landed", id: "pole_z1" }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "zombie.pole.landed", id: "bucket_z1" }, snapshot), false);
});

test("zombie grid condition converts decimal cells to native pixels", () => {
  assert.equal(zombieGridToPixel(5), 400);
  assert.equal(zombieGridToPixel(9), 720);
  assert.equal(zombieGridToPixel(5.25), 420);
  assert.equal(zombiePixelToGrid(420), 5.25);
  assert.equal(evaluateCondition({ kind: "zombie.grid.lte", id: "pole_z1", value: 5.25 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "zombie.grid.lte", id: "pole_z1", value: 5.24 }, snapshot), false);
});

test("legacy zombie X condition remains compatible", () => {
  assert.equal(evaluateCondition({ kind: "zombie.x.lte", id: "pole_z1", value: 420 }, snapshot), true);
  assert.equal(evaluateCondition({ kind: "zombie.x.lte", id: "pole_z1", value: 419 }, snapshot), false);
});
