import assert from "node:assert/strict";
import test from "node:test";
import { add, expression, netChange, type RewriteRule } from "../src/index.js";

test("resource addition is commutative and canonical", () => {
  const ritualInHand = expression([{ resource: "RIT@H", coefficient: 1 }]);
  const ritualMove = expression([
    { resource: "RIT@H", coefficient: -1 },
    { resource: "RIT@G", coefficient: 1 },
  ]);

  assert.deepEqual(add(ritualInHand, ritualMove), add(ritualMove, ritualInHand));
  assert.deepEqual(add(ritualInHand, ritualMove).terms, [{ resource: "RIT@G", coefficient: 1 }]);
});

test("a rewrite rule has a pure net resource expression", () => {
  const prayers: RewriteRule = {
    id: "mitsurugi/prayers",
    consumes: expression([
      { resource: "PRY@H", coefficient: 1 },
      { resource: "HAB@H", coefficient: 1 },
      { resource: "ARA@D", coefficient: 1 },
    ]),
    produces: expression([
      { resource: "PRY@G", coefficient: 1 },
      { resource: "HAB@G", coefficient: 1 },
      { resource: "ARA@F", coefficient: 1 },
      { resource: "TRIBUTED(HAB)", coefficient: 1 },
    ]),
  };

  assert.deepEqual(netChange(prayers).terms, [
    { resource: "ARA@D", coefficient: -1 },
    { resource: "ARA@F", coefficient: 1 },
    { resource: "HAB@G", coefficient: 1 },
    { resource: "HAB@H", coefficient: -1 },
    { resource: "PRY@G", coefficient: 1 },
    { resource: "PRY@H", coefficient: -1 },
    { resource: "TRIBUTED(HAB)", coefficient: 1 },
  ]);
});
