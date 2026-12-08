import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the driver overview includes street geometry for every reachable pickup", async () => {
  const data = await readFile(
    new URL("../data/campina.json.gz", import.meta.url),
  );
  const messages = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(data);
  globalThis.self = { postMessage: (message) => messages.push(message) };
  try {
    await import("../app/roads-worker.js");
    const points = [
      [-35.883, -7.217],
      [-35.893, -7.22],
      [-35.882, -7.229],
    ];
    await self.onmessage({ data: { id: 1, type: "route", points } });
    assert.equal(messages[0].error, undefined);
    assert.equal(messages[0].value.length, 2);
    assert.ok(messages[0].value.every((leg) => leg.coordinates.length > 8));
    await self.onmessage({
      data: { id: 2, type: "route", points: [...points, [0, 0]] },
    });
    assert.deepEqual(messages[1].value, messages[0].value);
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.self;
  }
});
