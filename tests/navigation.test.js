import assert from "node:assert/strict";
import test from "node:test";
import { RoadNetwork, metres } from "../app/roads.js";
import { averageBoarding, collectPace, mappedFix, nextManeuver, paceFactor, trackLeg } from "../app/navigation.js";
import { routeReadout } from "../app/routing.js";
import { suggestOrder } from "../app/stop-order.js";

const roadData = {
  nodes: [[0, 0], [0, 100], [100, 100], [200, 100]],
  names: ["Rua A", "Rua B"],
  ways: [[0, 0, 30, 0, [0, 1]], [1, 0, 24, 1, [1, 2, 3]]],
  turns: [],
  addresses: [],
};
const graph = new RoadNetwork(roadData);
const leg = graph.route([0, 0.0001], [0.0018, 0.001]);
const fix = (longitude, latitude, second, opts = {}) => ({
  longitude, latitude,
  speed: 6, accuracy: 8, heading: 0,
  at: new Date(Date.UTC(2026, 11, 9, 12, 0, second)).toISOString(),
  ...opts,
});

test("turn guidance follows the directed street geometry and advances after the corner", () => {
  assert.equal(leg.turns.length, 1);
  assert.equal(leg.turns[0].kind, "right");
  assert.equal(leg.turns[0].street, "Rua B");
  assert.equal(graph.route([0.0018, 0.001], [0, 0.0001]).turns[0].kind, "left");
  const plan = { first: leg };
  const before = trackLeg(plan, fix(0, 0.0008, 0));
  assert.equal(nextManeuver(plan, before).kind, "right");
  assert.ok(nextManeuver(plan, before).distance > 20);
  const after = trackLeg(plan, fix(0.0002, 0.001, 7, { heading: 90 }));
  assert.equal(nextManeuver(plan, after).kind, "arrive");
  assert.ok(Math.abs(leg.segmentSeconds.reduce((a, b) => a + b, 0) - leg.duration) < 1e-10);
  const circles = new RoadNetwork({ ...roadData, ways: [
    [0, 0, 30, 0, [0, 1]], [1, 1, 15, 1, [1, 2], true], [2, 1, 24, 1, [2, 3]],
  ] });
  assert.deepEqual(circles.route([0, 0.0001], [0.0018, 0.001]).turns.map((s) => s.kind), ["roundabout", "exit"]);
});

test("only a sufficiently accurate, aligned position is displayed on the route", () => {
  const raw = fix(0.00005, 0.0006, 0);
  const match = trackLeg({ first: leg }, raw);
  const visual = mappedFix(raw, match);
  assert.ok(visual.longitude === 0 && raw.longitude !== 0);
  assert.deepEqual(visual.raw, [raw.longitude, raw.latitude]);
  for (const point of [
    { ...raw, accuracy: 28 },
    { ...raw, heading: 175 },
    { ...raw, longitude: 0.004 },
  ]) {
    assert.equal(mappedFix(point, trackLeg({ first: leg }, point)), point);
  }
});

test("ETA adapts to sustained measured speed and uses waits only for earlier pickups", () => {
  const plan = { first: leg, target: "A", legs: [leg, leg] };
  const p = fix(0, 0.0005, 20, { speed: 3 });
  const match = trackLeg(plan, p);
  let pace;
  for (let i = 0; i <= 20; i += 2)
    pace = collectPace(pace, fix(0, 0.0005, i, { speed: 3 }), match);
  const ratio = paceFactor(pace, Date.parse(p.at));
  assert.ok(ratio > 1.6);
  assert.equal(paceFactor(pace, Date.parse(p.at) + 90000), 1);
  const before = { id: "A", arrived_at: p.at, wait_s: 15 };
  const stops = [before, { id: "B" }];
  const nominal = routeReadout(plan, p, stops).stops;
  const current = routeReadout(plan, p, stops, { pace: ratio }).stops;
  const withBoarding = routeReadout(plan, p, stops, { pace: ratio, boarding: 45 }).stops;
  assert.ok(current.A.s > nominal.A.s);
  assert.equal(withBoarding.A.s, current.A.s);
  assert.equal(withBoarding.B.s - current.B.s, 30);
  assert.equal(withBoarding.B.m, nominal.B.m);
});

test("boarding average uses completed measured stops and ignores absences and implausible waits", () => {
  const arrived_at = fix(0, 0, 0).at, finished_at = fix(0, 0, 50).at;
  const completed = { arrived_at, finished_at, state: "boarded" };
  assert.equal(averageBoarding([]), null);
  assert.equal(averageBoarding([
    { ...completed, wait_s: 30 }, completed,
    { ...completed, wait_s: 180, state: "absent" },
    { ...completed, wait_s: 900 },
    { ...completed, finished_at: null },
  ]), 40);
});

test("the suggested order improves street travel time with a fixed destination", () => {
  const start = [0, 0], stops = [[0.0018, 0.001], [0, 0.0006], [0.0008, 0.001]];
  const destination = [0.002, 0.001];
  const result = suggestOrder(graph, start, stops, destination);
  assert.deepEqual(result.order, [1, 2, 0]);
  assert.ok(result.seconds < result.originalSeconds);
  assert.equal(stops.length, result.order.length);
  assert.ok(metres(start, destination) > 200);
  assert.throws(() => suggestOrder(graph, start, [[1, 1], stops[0]]), /conectar/);
});
