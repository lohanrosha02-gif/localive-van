import { metres } from "./roads.js?v=20261209-nav";

export const MAX_OPTIMIZED_STOPS = 20;

export function suggestOrder(graph, origin, stops, destination, budgetMs = 9000) {
  if (stops.length < 2 || stops.length > MAX_OPTIMIZED_STOPS)
    throw Error("A otimização aceita de 2 a " + MAX_OPTIMIZED_STOPS + " passageiros.");
  const points = [origin, ...stops, ...(destination ? [destination] : [])];
  const end = destination ? points.length - 1 : null;
  const cache = new Map();
  const started = performance.now();
  const cost = (a, b) => {
    const key = a * points.length + b;
    if (cache.has(key)) return cache.get(key);
    if (performance.now() - started >= budgetMs) return Infinity;
    let seconds;
    try {
      seconds = graph.route(points[a], points[b]).duration;
    } catch {
      seconds = Infinity;
    }
    cache.set(key, seconds);
    return seconds;
  };
  const score = (order) => {
    let last = 0, total = 0;
    for (const next of order) {
      total += cost(last, next);
      if (!Number.isFinite(total)) return Infinity;
      last = next;
    }
    return end == null ? total : total + cost(last, end);
  };
  const initial = stops.map((_, i) => i + 1);
  const originalSeconds = score(initial);
  const remaining = initial.slice(), greedy = [];
  let last = 0;
  while (remaining.length) {
    const nearest = remaining
      .map((next) => ({ next, d: metres(points[last], points[next]) }))
      .sort((a, b) => a.d - b.d || a.next - b.next)
      .slice(0, 4);
    const best = nearest
      .map(({ next }) => ({ next, s: cost(last, next) }))
      .filter(({ next, s }) => Number.isFinite(s) &&
        (remaining.length > 1 || end == null || Number.isFinite(cost(next, end))))
      .sort((a, b) => a.s - b.s || a.next - b.next)[0];
    if (!best) break;
    greedy.push(best.next);
    remaining.splice(remaining.indexOf(best.next), 1);
    last = best.next;
  }
  let order = initial, seconds = originalSeconds;
  const greedySeconds = greedy.length === stops.length ? score(greedy) : Infinity;
  if (greedySeconds < seconds) {
    order = greedy;
    seconds = greedySeconds;
  }
  if (!Number.isFinite(seconds)) throw Error("Não foi possível conectar todos os pontos pelas ruas na base local.");
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < order.length; i++) {
      const next = order.slice();
      [next[i - 1], next[i]] = [next[i], next[i - 1]];
      const total = score(next);
      if (total < seconds) {
        order = next;
        seconds = total;
      }
    }
  }
  return { order: order.map((index) => index - 1), originalSeconds, seconds };
}
