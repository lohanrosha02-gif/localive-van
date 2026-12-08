import { RoadNetwork } from "./roads.js?v=20261208";
let network;
const legs = new Map();
async function load() {
  const response = await fetch(
    new URL("../data/campina.json.gz", import.meta.url),
  );
  if (!response.ok) throw Error("Não foi possível carregar a malha de ruas.");
  const bytes = await response.arrayBuffer(),
    first = new Uint8Array(bytes, 0, 2);
  const zipped = first[0] === 31 && first[1] === 139;
  const data = zipped
    ? await new Response(
        new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
      ).json()
    : JSON.parse(new TextDecoder().decode(bytes));
  return new RoadNetwork(data);
}
self.onmessage = async ({ data: { id, type, points, address } }) => {
  try {
    const graph = await (network ||= load().catch((e) => {
      network = null;
      throw e;
    }));
    if (type === "search") {
      self.postMessage({ id, value: graph.search(address) });
      return;
    }
    const result = [];
    for (let i = 1; i < points.length; i++) {
      const key = points[i - 1].join(",") + ";" + points[i].join(",");
      try {
        let leg = i > 1 && legs.get(key);
        if (!leg) {
          leg = graph.route(points[i - 1], points[i]);
          if (i > 1) {
            if (legs.size > 150) legs.clear();
            legs.set(key, leg);
          }
        }
        result.push(
          i === 1 ? leg : { distance: leg.distance, duration: leg.duration },
        );
      } catch (e) {
        if (i === 1) throw e;
        break;
      }
    }
    self.postMessage({ id, value: result });
  } catch (e) {
    self.postMessage({ id, error: e.message });
  }
};
