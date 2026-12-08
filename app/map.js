const CENTER = [-35.8811, -7.2306];
let map,
  mode,
  loaded = false,
  markers = [],
  van,
  draft,
  stops = [],
  fix,
  proposal,
  geometry,
  selectPoint;
const xy = (p) => [p.longitude, p.latitude],
  ll = (c) => [c[1], c[0]];
const container = () => document.getElementById("map");
const notice = (t) => {
  const a = document.getElementById("map-status");
  a.textContent = t;
  a.hidden = !t;
};
function sym(id) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", "icon");
  const u = document.createElementNS(s.namespaceURI, "use");
  u.setAttribute("href", "#i-" + id);
  s.append(u);
  return s;
}
function pin(p, type) {
  const el = document.createElement("span");
  el.className = type;
  if (type === "pin") {
    const b = document.createElement("b");
    b.textContent = p.pickup_order || "";
    el.append(b, document.createTextNode(p.name));
    el.title = p.name;
  }
  if (type === "mapvan") {
    el.append(sym("van"));
    el.title = "Posição da van";
  }
  if (type === "draftpin") el.title = "Ponto a confirmar";
  return el;
}
function marker(el, coord, drag = false) {
  if (mode === "gl") {
    const m = new maplibregl.Marker({ element: el, draggable: drag })
      .setLngLat(coord)
      .addTo(map);
    if (drag)
      m.on("dragend", () => {
        const p = m.getLngLat();
        selectPoint?.([p.lng, p.lat]);
      });
    return m;
  }
  const icon = L.divIcon({
    html: el,
    className: "lf-pin",
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
  const m = L.marker(ll(coord), {
    icon,
    draggable: drag,
    keyboard: false,
  }).addTo(map);
  if (drag)
    m.on("dragend", () => {
      const p = m.getLatLng();
      selectPoint?.([p.lng, p.lat]);
    });
  return m;
}
export function setPins(people) {
  stops = people;
  markers.forEach((m) => m.remove());
  markers = [];
  if (map && loaded)
    markers = people
      .filter(
        (p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude),
      )
      .map((p) => marker(pin(p, "pin"), xy(p)));
}
export function setFix(p) {
  fix = p;
  if (!map || !loaded) return;
  if (!p) {
    van?.remove();
    van = null;
    return;
  }
  if (!van) van = marker(pin(p, "mapvan"), xy(p));
  else if (mode === "gl") van.setLngLat(xy(p));
  else van.setLatLng(ll(xy(p)));
}
export function setDraft(coord, handler) {
  proposal = coord;
  selectPoint = handler;
  draft?.remove();
  draft = null;
  if (loaded && coord) draft = marker(pin({}, "draftpin"), coord, true);
}
export function focus(coord, zoom = 16) {
  if (!loaded) return;
  if (mode === "gl") map.jumpTo({ center: coord, zoom });
  else map.setView(ll(coord), zoom, { animate: false });
}
export function fit(line) {
  if (!loaded) return;
  const points = line?.length
    ? line
    : [
        ...(geometry || []),
        ...stops.map(xy),
        ...(fix ? [xy(fix)] : []),
        ...(proposal ? [proposal] : []),
      ];
  if (!points.length) {
    focus(CENTER, 13);
    return;
  }
  if (points.length === 1) {
    focus(points[0]);
    return;
  }
  if (mode === "gl") {
    const bounds = new maplibregl.LngLatBounds();
    points.forEach((c) => bounds.extend(c));
    map.fitBounds(bounds, { padding: 45, maxZoom: 17, duration: 0 });
  } else
    map.fitBounds(L.latLngBounds(points.map(ll)), {
      padding: [38, 38],
      maxZoom: 17,
      animate: false,
    });
}
const empty = { type: "FeatureCollection", features: [] };
let fallbackLine = [];
export function setLine(line, frame = false) {
  geometry = line;
  if (!loaded) return;
  if (mode === "gl") {
    const source = map.getSource("pickup-route");
    if (!source) return;
    source.setData(
      line
        ? {
            type: "Feature",
            properties: {},
            geometry: { type: "LineString", coordinates: line },
          }
        : empty,
    );
  } else {
    fallbackLine.forEach((l) => l.remove());
    fallbackLine = [];
    if (line)
      for (const [color, weight] of [
        ["#292100", 8],
        ["#ffd21c", 5],
      ])
        fallbackLine.push(
          L.polyline(line.map(ll), {
            color,
            weight,
            opacity: 1,
            interactive: false,
          }).addTo(map),
        );
  }
  if (line && frame) fit(line);
}
function ready() {
  loaded = true;
  setPins(stops);
  setFix(fix);
  setDraft(proposal, selectPoint);
  setLine(geometry);
  if (geometry) fit(geometry);
  else if (stops.length) fit();
}
function raster() {
  if (mode === "raster") return;
  if (map) {
    try {
      map.remove();
    } catch {}
  }
  map = null;
  loaded = false;
  van = null;
  draft = null;
  markers = [];
  fallbackLine = [];
  container().replaceChildren();
  mode = "raster";
  if (!window.L) {
    notice("Não foi possível carregar o mapa.");
    return;
  }
  map = L.map(container(), { zoomControl: true, preferCanvas: true }).setView(
    ll(CENTER),
    13,
  );
  const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution:
      '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
  }).addTo(map);
  tiles.on("tileerror", () =>
    notice("Algumas ruas do mapa de fundo não carregaram."),
  );
  tiles.on("tileload", () => notice(""));
  map.on("click", (e) => selectPoint?.([e.latlng.lng, e.latlng.lat]));
  ready();
}
export function resize() {
  if (map && loaded) mode === "gl" ? map.resize() : map.invalidateSize();
}
export function initMap() {
  document.getElementById("center").onclick = () => fit();
  let gl = false;
  try {
    const c = document.createElement("canvas"),
      ctx = c.getContext("webgl2");
    gl = Boolean(ctx);
    ctx?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {}
  if (!gl) {
    raster();
    return;
  }
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "https://unpkg.com/maplibre-gl@5.6.2/dist/maplibre-gl.css";
  document.head.append(css);
  let deadline = setTimeout(raster, 8000);
  const script = document.createElement("script");
  script.src = "https://unpkg.com/maplibre-gl@5.6.2/dist/maplibre-gl.js";
  script.onerror = raster;
  script.onload = () => {
    if (mode === "raster") return;
    try {
      mode = "gl";
      map = new maplibregl.Map({
        container: container(),
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: CENTER,
        zoom: 13,
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
      map.on("click", (e) => selectPoint?.([e.lngLat.lng, e.lngLat.lat]));
      map.on("style.load", () => {
        if (mode !== "gl") return;
        clearTimeout(deadline);
        if (!map.getSource("pickup-route")) {
          map.addSource("pickup-route", { type: "geojson", data: empty });
          for (const [id, color, width] of [
            ["casing", "#292100", 9],
            ["line", "#ffd21c", 6],
          ])
            map.addLayer({
              id: "pickup-route-" + id,
              type: "line",
              source: "pickup-route",
              layout: { "line-cap": "round", "line-join": "round" },
              paint: { "line-color": color, "line-width": width },
            });
        }
        ready();
      });
      map.on("webglcontextlost", raster);
    } catch {
      raster();
    }
  };
  document.head.append(script);
}
