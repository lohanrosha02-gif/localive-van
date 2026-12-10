import { locateOnLeg, prepareLeg } from "./navigation.js?v=1";
let worker,
  seq = 0;
const jobs = new Map();
function disconnect(error, instance = worker) {
  if (!instance || worker !== instance) return;
  worker = null;
  instance.terminate();
  for (const job of jobs.values()) {
    clearTimeout(job.timer);
    job.reject(error);
  }
  jobs.clear();
}
export async function roads(type, params) {
  if (!worker) {
    const instance = new Worker(
      new URL("./roads-worker.js?v=20261209-nav", import.meta.url),
      {
        type: "module",
      },
    );
    worker = instance;
    instance.onmessage = ({ data }) => {
      if (worker !== instance) return;
      const job = jobs.get(data.id);
      if (!job) return;
      jobs.delete(data.id);
      clearTimeout(job.timer);
      data.error ? job.reject(Error(data.error)) : job.resolve(data.value);
    };
    instance.onerror = () =>
      disconnect(
        Error("Não foi possível iniciar o cálculo pelas ruas."),
        instance,
      );
    instance.onmessageerror = () =>
      disconnect(
        Error("Falha ao ler a malha de ruas. Tente novamente."),
        instance,
      );
  }
  const instance = worker;
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      disconnect(
        Error("O cálculo pelas ruas demorou demais. Tentando novamente."),
        instance,
      );
    }, 25000);
    jobs.set(id, { resolve, reject, timer });
    try {
      instance.postMessage({ id, type, ...params });
    } catch (e) {
      disconnect(Error("Não foi possível enviar o pedido de rota."), instance);
    }
  });
}
export function routeReadout(plan, fix, stops, { pace = 1, boarding = 0 } = {}) {
  if (!plan || !fix || plan.target !== stops[0]?.id) return null;
  const time = Date.parse(fix.at || fix.updated_at);
  const match = plan.observedAt === time && Number.isFinite(time)
    ? plan.match : locateOnLeg(plan.first, fix, null, plan.prepared ??= prepareLeg(plan.first));
  if (!match) return null;
  let m = match.remaining,
    s = match.seconds * pace;
  const all = {};
  for (let i = 0; i < Math.min(stops.length, plan.legs.length); i++) {
    if (i) {
      const prior = stops[i - 1];
      const wait = prior.arrived_at ? Number(prior.wait_s ?? 0) : 0;
      m += plan.legs[i].distance;
      s += plan.legs[i].duration * pace + Math.max(0, boarding - (Number.isFinite(wait) ? wait : 0));
    }
    all[stops[i].id] = { m: Math.round(m), s: Math.round(s) };
  }
  return { next: stops[0].id, stops: all };
}
async function photon(address, nearby) {
  const q = new URLSearchParams({
    q: nearby ? address + ", Campina Grande, Paraíba, Brasil" : address,
    lat: "-7.2306",
    lon: "-35.8811",
    limit: "5",
  });
  if (nearby) q.set("bbox", "-36.08,-7.38,-35.70,-7.10");
  try {
    const r = await fetch("https://photon.komoot.io/api/?" + q, {
      signal: AbortSignal.timeout(4500),
    });
    if (!r.ok) return [];
    const data = await r.json();
    return (data.features || [])
      .filter(
        (f) =>
          f.geometry?.type === "Point" &&
          f.properties?.countrycode?.toLowerCase() === "br" &&
          (f.properties.street || f.properties.name) &&
          !["city", "state", "county", "district", "country"].includes(
            f.properties.type,
          ),
      )
      .map((f) => {
        const p = f.properties;
        return {
          xy: f.geometry.coordinates,
          broader: !nearby,
          label:
            [p.street || p.name, p.housenumber, p.district, p.city, p.state]
              .filter(Boolean)
              .join(", ") + (p.housenumber ? "" : " · confira o número"),
        };
      });
  } catch {
    return [];
  }
}
export async function searchAddress(address) {
  const [nearby, local] = await Promise.all([
    photon(address, true),
    roads("search", { address }).catch(() => []),
  ]);
  const list = [
      ...local.filter((item) => item.exactHouse),
      ...nearby,
      ...local.filter((item) => !item.exactHouse),
    ],
    keys = new Set();
  if (!list.length && address.includes(","))
    list.push(...(await photon(address, false)));
  return list
    .filter((c) => {
      const key = c.xy.map((v) => v.toFixed(4)).join();
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    })
    .slice(0, 6);
}
