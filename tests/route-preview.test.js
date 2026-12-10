import { test } from "node:test";
import assert from "node:assert/strict";
import { previewPoints, previewTotals } from "../app/route-preview.js";
const leg = (distance, duration) => ({distance, duration, coordinates: [[0,0],[0.01,0.01]]});
test("preview preserves the selected order and starts at passenger 1, not GPS", () => {
  const p = [{id:"1"},{id:"2"}], d = {id:"destination"};
  assert.deepEqual(previewPoints(p,d), [...p,d]);
  assert.deepEqual(previewPoints([],d), []);
  assert.deepEqual(previewPoints(p,null), p);
});
test("complete route includes average waits at every boarding before final destination", () => {
  assert.deepEqual(previewTotals([leg(1000,100),leg(2000,200)],3,30,true),
    {distance:3000,driving:300,waiting:60,duration:360});
});
test("without destination, last pickup is the end; unknown waits are not fabricated", () => {
  assert.equal(previewTotals([leg(100,20)],2,15,false).duration,35);
  assert.equal(previewTotals([leg(100,20)],2,null,false).waiting,null);
});
test("partial or invalid routes never show an incorrect total", () => {
  assert.equal(previewTotals([leg(100,20)],3,30,true),null);
  assert.equal(previewTotals([leg(100,-1)],2,30,true),null);
  assert.equal(previewTotals([],1,30,false),null);
});
