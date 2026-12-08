// Routing uses OSM node connectivity. Crossing lines without a shared node stay separate.
const R = Math.PI / 180;
export function metres(a, b) {
  const lat = (b[1] - a[1]) * R,
    lng = (b[0] - a[0]) * R;
  return (
    12742000 *
    Math.asin(
      Math.min(
        1,
        Math.sqrt(
          Math.sin(lat / 2) ** 2 +
            Math.cos(a[1] * R) * Math.cos(b[1] * R) * Math.sin(lng / 2) ** 2,
        ),
      ),
    )
  );
}
export function project(p, a, b) {
  const k = Math.cos(p[1] * R),
    dx = (b[0] - a[0]) * k,
    dy = b[1] - a[1];
  const u = Math.max(
    0,
    Math.min(
      1,
      ((p[0] - a[0]) * k * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1),
    ),
  );
  const xy = [a[0] + u * (b[0] - a[0]), a[1] + u * dy];
  return { xy, u, d: metres(p, xy) };
}
class Heap {
  data = [];
  add(entry) {
    const a = this.data;
    let i = a.length;
    a.push(entry);
    while (i) {
      const j = (i - 1) >> 1;
      if (a[j].score <= entry.score) break;
      a[i] = a[j];
      i = j;
    }
    a[i] = entry;
  }
  pop() {
    const a = this.data,
      first = a[0],
      end = a.pop();
    if (a.length) {
      let i = 0;
      while (2 * i + 1 < a.length) {
        let j = 2 * i + 1;
        if (j + 1 < a.length && a[j + 1].score < a[j].score) j++;
        if (a[j].score >= end.score) break;
        a[i] = a[j];
        i = j;
      }
      a[i] = end;
    }
    return first;
  }
}
const normalize = (s) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const cell = (v) => Math.floor(v * 500);
const houseAtStart = (text) =>
  text.trim().match(/^(?:(?:numero|no|n)\s*)?(\d{1,6}[a-z]?)(?:\s|$)/)?.[1];
export class RoadNetwork {
  constructor(data) {
    this.points = data.nodes.map(([x, y]) => [x / 1e5, y / 1e5]);
    this.edges = this.points.map(() => []);
    this.grid = new Map();
    this.turns = new Map();
    this.via = [];
    this.names = new Map();
    this.addresses = new Map();
    for (const [name, n, x, y] of data.addresses) {
      this.addresses.set(normalize(name) + " " + normalize(n), [
        x / 1e5,
        y / 1e5,
      ]);
    }
    for (const [at, from, to, rule, via] of data.turns) {
      if (at === null) {
        this.via.push({ path: [from, ...via], to, rule });
        continue;
      }
      const key = at + "/" + from;
      if (!this.turns.has(key)) this.turns.set(key, []);
      this.turns.get(key).push({ to, rule });
    }
    this.depth = Math.max(1, ...this.via.map((q) => q.path.length));
    for (const [way, dir, speed, name, seq] of data.ways) {
      const label = data.names[name];
      if (label && !this.names.has(label))
        this.names.set(label, this.points[seq[seq.length >> 1]]);
      for (let i = 1; i < seq.length; i++) {
        const u = seq[i - 1],
          v = seq[i],
          a = this.points[u],
          b = this.points[v],
          m = metres(a, b);
        if (!m) continue;
        const edge = { u, v, way, dir, m, sec: m / (speed / 3.6) };
        if (dir >= 0) this.edges[u].push({ edge, node: v });
        if (dir <= 0) this.edges[v].push({ edge, node: u });
        for (
          let x = cell(Math.min(a[0], b[0]));
          x <= cell(Math.max(a[0], b[0]));
          x++
        )
          for (
            let y = cell(Math.min(a[1], b[1]));
            y <= cell(Math.max(a[1], b[1]));
            y++
          ) {
            const key = x + "," + y;
            if (!this.grid.has(key)) this.grid.set(key, []);
            this.grid.get(key).push(edge);
          }
      }
    }
  }
  search(address) {
    const [street, afterComma = ""] = address.split(/[,;]/, 2);
    const query = normalize(street),
      explicitNumber = houseAtStart(normalize(afterComma)),
      terms = query
        .split(" ")
        .filter(
          (w) =>
            w.length > 2 &&
            !/^\d/.test(w) &&
            ![
              "rua",
              "avenida",
              "campina",
              "grande",
              "paraiba",
              "brasil",
              "dos",
              "das",
            ].includes(w),
        );
    const matches = [];
    for (const [label, xy] of this.names) {
      const name = normalize(label),
        prefix = query === name || query.startsWith(name + " "),
        words = name.split(" "),
        score = terms.filter((w) => words.includes(w)).length;
      if (!prefix && (!score || score < Math.min(2, terms.length))) continue;
      const number =
          explicitNumber || (prefix && houseAtStart(query.slice(name.length))),
        house = number && this.addresses.get(name + " " + number);
      matches.push({
        label: house
          ? label + ", " + number
          : label + " · confirme o número no mapa",
        xy: house || xy,
        exactHouse: Boolean(house && prefix),
        score: score + (prefix ? 4 : 0) + (house ? 8 : 0),
      });
    }
    return matches
      .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
      .slice(0, 5);
  }
  snap(p) {
    let best = null;
    const x = cell(p[0]),
      y = cell(p[1]),
      seen = new Set();
    for (let i = x - 1; i <= x + 1; i++)
      for (let j = y - 1; j <= y + 1; j++)
        for (const e of this.grid.get(i + "," + j) || []) {
          if (seen.has(e)) continue;
          seen.add(e);
          const s = project(p, this.points[e.u], this.points[e.v]);
          if (s.d <= 110 && (!best || s.d < best.d)) best = { ...s, e };
        }
    if (!best)
      throw Error(
        "Ponto fora da malha local ou a mais de 110 m de uma via acessível. Confira o marcador.",
      );
    return best;
  }
  allowed(v, last, next, prev, dest, history) {
    const restrictions = this.turns.get(v + "/" + last) || [];
    let only = false,
      match = false;
    for (const r of restrictions) {
      const applies =
        r.to === next &&
        (r.rule.endsWith("u_turn") && last === next
          ? prev === dest
          : last === next
            ? prev !== dest
            : true);
      if (r.rule.startsWith("only_")) {
        only = true;
        match ||= applies;
      } else if (applies) return false;
    }
    if (only && !match) return false;
    if (last !== next)
      for (const r of this.via) {
        if (
          r.path.length > history.length ||
          !r.path.every(
            (w, i) => w === history[history.length - r.path.length + i],
          )
        )
          continue;
        if (r.rule.startsWith("only_") ? next !== r.to : next === r.to)
          return false;
      }
    return true;
  }
  route(start, end) {
    const src = this.snap(start),
      dst = this.snap(end),
      pts = this.points;
    const best = new Map(),
      open = new Heap();
    let finish = null,
      bestSec = Infinity;
    function result(item, tail, m, sec) {
      if (sec < bestSec) {
        bestSec = sec;
        finish = { item, tail, m, sec };
      }
    }
    if (src.e === dst.e) {
      const diff = dst.u - src.u;
      if (diff === 0 || (diff > 0 ? src.e.dir >= 0 : src.e.dir <= 0))
        result(null, [], src.e.m * Math.abs(diff), src.e.sec * Math.abs(diff));
    }
    const add = (node, prev, way, hist, parent, m, sec) => {
      const key = node + "/" + prev + "/" + hist.join(".");
      if (sec >= (best.get(key) ?? Infinity) || sec >= bestSec) return;
      best.set(key, sec);
      open.add({
        node,
        prev,
        way,
        hist,
        parent,
        m,
        sec,
        key,
        score: sec + metres(pts[node], dst.xy) / 30,
      });
    };
    if (src.e.dir >= 0)
      add(
        src.e.v,
        src.e.u,
        src.e.way,
        [src.e.way],
        null,
        src.e.m * (1 - src.u),
        src.e.sec * (1 - src.u),
      );
    if (src.e.dir <= 0)
      add(
        src.e.u,
        src.e.v,
        src.e.way,
        [src.e.way],
        null,
        src.e.m * src.u,
        src.e.sec * src.u,
      );
    while (open.data.length) {
      const cur = open.pop();
      if (cur.score >= bestSec) break;
      if (best.get(cur.key) !== cur.sec) continue;
      for (const { edge: e, node } of this.edges[cur.node]) {
        if (!this.allowed(cur.node, cur.way, e.way, cur.prev, node, cur.hist))
          continue;
        const turn = node === cur.prev ? 18 : e.way === cur.way ? 0 : 2;
        if (e === dst.e) {
          const f = cur.node === e.u ? dst.u : 1 - dst.u;
          result(cur, [], cur.m + e.m * f, cur.sec + turn + e.sec * f);
        }
        const hist =
          e.way === cur.way
            ? cur.hist
            : [...cur.hist, e.way].slice(-this.depth);
        add(
          node,
          cur.node,
          e.way,
          hist,
          cur,
          cur.m + e.m,
          cur.sec + turn + e.sec,
        );
      }
    }
    if (!finish)
      throw Error(
        "Nenhum trajeto pelas ruas conecta esses pontos. Confira o embarque.",
      );
    const middle = [];
    for (let c = finish.item; c; c = c.parent) middle.push(pts[c.node]);
    return {
      coordinates: [src.xy, ...middle.reverse(), dst.xy],
      distance: finish.m,
      duration: finish.sec,
    };
  }
}
export function along(line, p, from = 0) {
  let total = 0,
    best = null;
  for (let i = 1; i < line.length; i++) {
    const m = metres(line[i - 1], line[i]),
      s = project(p, line[i - 1], line[i]),
      position = total + m * s.u;
    if (position >= from - 35 && (!best || s.d < best.d))
      best = { d: s.d, position };
    total += m;
  }
  return best && { ...best, remaining: Math.max(0, total - best.position) };
}
