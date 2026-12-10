import { RoadNetwork } from "./roads.js?v=20261209-nav";
import { suggestOrder } from "./stop-order.js?v=1";
let network;
const legs = new Map();
const updated = "https://raw.githubusercontent.com/lohanrosha02-gif/localive-van/road-data/data/campina.json.gz";
const bundled = new URL("../data/campina.json.gz", import.meta.url);
async function loadGraph(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw Error("Não foi possível carregar a malha de ruas.");
  const bytes = await response.arrayBuffer(),
    first = new Uint8Array(bytes, 0, 2);
  const zipped = first[0] === 31 && first[1] === 139;
  const data = zipped
    ? await new Response(
        new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
      ).json()
    : JSON.parse(new TextDecoder().decode(bytes));
  if (data.nodes?.length < 5000 || data.ways?.length < 1000 ||
      !Array.isArray(data.names) || !Array.isArray(data.addresses) || !Array.isArray(data.turns) ||
      !Number.isFinite(Date.parse(data.timestamp)))
    throw Error("Base de ruas inválida.");
  return new RoadNetwork(data);
}
async function load() {
  try {
    return await loadGraph(updated, { signal: AbortSignal.timeout(5000), credentials: "omit" });
  } catch {
    return await loadGraph(bundled);
  }
}

self.onmessage = async ({ data: { id, type, points, address, origin, stops, destination } }) => {
  try {
    const graph = await (network ||= load().catch((e) => {
      network = null;
      throw e;
    }));
    if (type === "search") {
      self.postMessage({ id, value: graph.search(address) });
      return;
    }
    if (type === "optimize") {
      self.postMessage({ id, value: suggestOrder(graph, origin, stops, destination) });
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
        result.push(leg);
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
