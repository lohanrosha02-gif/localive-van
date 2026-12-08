import test from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { RoadNetwork, metres, along } from "../app/roads.js";
import { routeReadout } from "../app/routing.js";
const data = JSON.parse(
  gunzipSync(readFileSync(new URL("../data/campina.json.gz", import.meta.url))),
);
const g = new RoadNetwork(data);
test("local route follows the public Campina Grande street network", () => {
  const a = [-35.883, -7.217],
    b = [-35.893, -7.22],
    r = g.route(a, b);
  assert.ok(r.coordinates.length > 8);
  assert.ok(r.distance > metres(a, b));
  assert.ok(r.duration > 0);
  assert.ok(metres(a, r.coordinates[0]) < 110);
  assert.ok(metres(b, r.coordinates.at(-1)) < 110);
  const snap = along(r.coordinates, r.coordinates[4]);
  assert.ok(snap.position > 0);
  const plan = { target: "A", first: r, legs: [r, r], progress: 0 };
  const pos = { longitude: r.coordinates[4][0], latitude: r.coordinates[4][1] };
  const metrics = routeReadout(plan, pos, [{ id: "A" }, { id: "B" }]);
  assert.ok(metrics.stops.B.m > metrics.stops.A.m);
  assert.equal(
    routeReadout(plan, { latitude: 0, longitude: 0 }, [{ id: "A" }]),
    null,
  );
});
test("one way links, turn restrictions and disconnected endpoints", () => {
  const map = new RoadNetwork({
    nodes: [
      [0, 0],
      [100, 0],
      [200, 0],
      [100, 100],
      [200, 100],
    ],
    names: ["Rua A"],
    addresses: [],
    ways: [
      [0, 1, 20, 0, [0, 1]],
      [1, 1, 20, 0, [1, 2]],
      [2, 1, 20, 0, [1, 3, 4, 2]],
    ],
    turns: [[1, 0, 1, "no_straight_on"]],
  });
  assert.ok(
    map
      .route([0.0001, 0], [0.002, 0.0001])
      .coordinates.some((p) => p[1] > 0.0005),
  );
  assert.throws(() => map.route([0.001, 0], [0.0001, 0]));
  assert.throws(() => g.route([0, 0], [-35.881, -7.22]));
  assert.ok(g.search("Rua Vigário Calixto, 100").length > 0);
});

test("local address search separates street names, house numbers and neighborhoods", () => {
  assert.match(
    g.search("Rua Sergipe, 100, Campina Grande")[0].label,
    /^Rua Sergipe\b/,
  );
  assert.match(g.search("Rua Chile 100, Centro")[0].label, /^Rua Chile\b/);
  const street = "Rua 7 de Setembro";
  const network = new RoadNetwork({
    nodes: [
      [0, 0],
      [100, 0],
    ],
    names: [street],
    ways: [[0, 0, 20, 0, [0, 1]]],
    turns: [],
    addresses: [
      [street, "7", 10, 0],
      [street, "100A", 20, 0],
    ],
  });
  for (const address of [street + ", nº 100A, Centro", street + " 100A"]) {
    const [result] = network.search(address);
    assert.deepEqual(result.xy, [0.0002, 0]);
    assert.ok(result.exactHouse);
  }
  for (const address of [street, street + ", 21"]) {
    const [result] = network.search(address);
    assert.equal(result.exactHouse, false);
    assert.match(result.label, /confirme o número/);
  }
});
