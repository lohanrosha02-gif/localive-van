import { test } from "node:test";
import assert from "node:assert/strict";
import { orderAtY } from "../app/roster-drag.js";
test("calcula a posição de soltura no início, meio e fim", () => {
  const rows=[{top:100,bottom:200},{top:200,bottom:300},{top:300,bottom:400}];
  assert.equal(orderAtY(rows,80),1);
  assert.equal(orderAtY(rows,200),2);
  assert.equal(orderAtY(rows,350),4);
  assert.equal(orderAtY(rows,450),4);
  assert.equal(orderAtY([],20),1);
});
