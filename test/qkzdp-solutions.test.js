import test from "node:test";
import assert from "node:assert/strict";
import { expandSolutionExpression, parseKnownSolution, parseQkzdpFormation } from "../src/application/qkzdp-solutions.js";

test("qkzdp underscore means an empty plant cell", () => {
  assert.deepEqual(parseQkzdpFormation("23___"), ["2", "3", "0", "0", "0"]);
});

test("qkzdp accepts every IZE plant code used by the source workbooks", () => {
  for (const shape of ["zhhhh", "1tw5d", "ocxyp", "b3jls"]) {
    assert.equal(parseQkzdpFormation(shape).length, 5);
  }
  assert.throws(() => parseQkzdpFormation("qhhhh"), /Invalid qkzdp formation/);
});

test("known solution expands bracket alternatives", () => {
  assert.deepEqual(expandSolutionExpression("\u969c\u3010\u53cc\u969c / \u6876\u3011"), ["\u969c\u53cc\u969c", "\u969c\u6876"]);
});

test("known solution expands optional zombies", () => {
  assert.deepEqual(new Set(expandSolutionExpression("\u6a44\uff08\u969c\uff09")), new Set(["\u6a44", "\u6a44\u969c"]));
});

test("known solution maps repeats and delay notes", () => {
  const candidates = parseKnownSolution("\u6746\u53cc\u969c", "\u6746delay600\u653e\u969c", ["2", "3", "0", "0", "0"]);
  assert.ok(candidates.some((candidate) => candidate.mode === "timed-sequential" && candidate.cost === 225 && candidate.delaysCs[0] === 600));
});

test("bungee candidates target occupied plant columns", () => {
  const candidates = parseKnownSolution("\u5077\u6746", "", ["2", "0", "0", "b", "0"]);
  assert.deepEqual(new Set(candidates.map((candidate) => candidate.zombies[0].col)), new Set([1, 4]));
});
