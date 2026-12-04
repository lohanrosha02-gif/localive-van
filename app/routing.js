import { along } from "./roads.js";
let worker,
  seq = 0;
const jobs = new Map();
function disconnect(error) {
  worker?.terminate();
  worker = null;
  for (const job of jobs.values()) job.reject(error);
  jobs.clear();
}
export function roads(type, params) {
  if (!worker) {
    worker = new Worker(new URL("./roads-worker.js", import.meta.url), {
      type: "module",
    });
    worker.onmessage = ({ data }) => {
      const job = jobs.get(data.id);
      if (!job) return;
      jobs.delete(data.id);
      data.error ? job.reject(Error(data.error)) : job.resolve(data.value);
    };
    worker.onerror = () =>
      disconnect(Error("Não foi possível iniciar o cálculo pelas ruas."));
  }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    jobs.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...params });
  });
}
export function routeReadout(plan, p, stops) {
  if (!plan || !p || plan.target !== stops[0]?.id) return null;
  const at = along(
    plan.first.coordinates,
    [p.longitude, p.latitude],
    plan.progress,
  );
  if (!at || at.d > 65) return null;
  plan.progress = Math.max(plan.progress, at.position);
  const distance = Math.min(plan.first.distance, at.remaining),
    duration = plan.first.distance
      ? (plan.first.duration * distance) / plan.first.distance
      : 0;
  let m = distance,
    s = duration;
  const all = {};
  for (let i = 0; i < Math.min(stops.length, plan.legs.length); i++) {
    if (i) {
      m += plan.legs[i].distance;
      s += plan.legs[i].duration;
    }
    all[stops[i].id] = { m: Math.round(m), s: Math.round(s) };
  }
  return { next: stops[0].id, stops: all };
}
export async function searchAddress(address) {
  const local = roads("search", { address }).catch(() => []);
  let online = [];
  try {
    const q = new URLSearchParams({
      q: address + ", Campina Grande, Paraíba, Brasil",
      lat: "-7.2306",
      lon: "-35.8811",
      bbox: "-36.08,-7.38,-35.70,-7.10",
      limit: "5",
    });
    const r = await fetch("https://photon.komoot.io/api/?" + q, {
      signal: AbortSignal.timeout(5500),
    });
    if (r.ok) {
      const data = await r.json();
      online = (data.features || [])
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
            label:
              [p.street || p.name, p.housenumber, p.district, p.city]
                .filter(Boolean)
                .join(", ") + (p.housenumber ? "" : " · confira o número"),
          };
        });
    }
  } catch {}
  const list = [...online, ...(await local)],
    keys = new Set();
  return list
    .filter((c) => {
      const key = c.xy.map((v) => v.toFixed(4)).join();
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    })
    .slice(0, 6);
}
