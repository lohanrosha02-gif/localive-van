import { headingDifference, navigationHeading } from "./orientation.js";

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
  overview = [],
  selectPoint;
let navigation = false,
  following = false,
  compass = null,
  accuracyCircle = null,
  vanArrow = null;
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
    b.textContent = p.isDestination ? "◆" : p.pickup_order || "";
    if (p.isDestination) el.classList.add("destination-pin");
    el.append(b, document.createTextNode(p.name));
    el.title = p.name;
  }
  if (type === "mapvan") {
    vanArrow = document.createElement("i");
    vanArrow.className = "van-direction";
    vanArrow.setAttribute("aria-hidden", "true");
    vanArrow.hidden = true;
    el.append(sym("van"), vanArrow);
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
  if (!map || !loaded) {
    updateFollowButton();
    return;
  }
  if (!p) {
    van?.remove();
    van = null;
    vanArrow = null;
    drawAccuracy();
    updateFollowButton();
    return;
  }
  if (!van) van = marker(pin(p, "mapvan"), xy(p));
  else if (mode === "gl") van.setLngLat(xy(p));
  else van.setLatLng(ll(xy(p)));
  drawAccuracy();
  updateNavigation(true);
}
function drawAccuracy() {
  const p = navigation && fix && Number.isFinite(fix.accuracy) ? fix : null;
  const center = p ? p.raw || xy(p) : null;
  if (mode === "raster") {
    if (!p) {
      accuracyCircle?.remove();
      accuracyCircle = null;
    } else if (accuracyCircle) {
      accuracyCircle.setLatLng(ll(center)).setRadius(p.accuracy);
    } else {
      accuracyCircle = L.circle(ll(center), {
        radius: p.accuracy,
        color: "#5b00a8",
        weight: 1,
        fillColor: "#c000ff",
        fillOpacity: 0.23,
        interactive: false,
      }).addTo(map);
      accuracyCircle.bringToBack();
    }
    return;
  }
  const radius = p ? p.accuracy / 111195 : 0;
  const ring = p
    ? Array.from({ length: 33 }, (_, index) => {
        const angle = ((index % 32) * Math.PI) / 16;
        return [
          center[0] +
            (radius * Math.cos(angle)) / Math.cos((center[1] * Math.PI) / 180),
          center[1] + radius * Math.sin(angle),
        ];
      })
    : null;
  map.getSource("gps-accuracy")?.setData(
    ring
      ? {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [ring] },
        }
      : empty,
  );
}
function updateFollowButton() {
  const button = document.getElementById("follow-van");
  button.hidden = !navigation;
  button.disabled = !fix;
  button.textContent = following ? "Seguindo van" : "Seguir van";
  button.setAttribute("aria-pressed", String(following));
}
function updateNavigation(recenter = false) {
  updateFollowButton();
  if (!loaded) return;
  const heading = navigation ? navigationHeading(fix, compass) : null;
  if (following && fix) {
    if (mode === "gl") {
      const bearing = heading ?? map.getBearing();
      if (recenter || headingDifference(bearing, map.getBearing()) >= 3) {
        map.jumpTo({ center: xy(fix), bearing, zoom: 17 });
      }
    } else if (recenter) map.setView(ll(xy(fix)), 17, { animate: false });
  }
  updateArrow(heading);
}
function updateArrow(
  heading = navigation ? navigationHeading(fix, compass) : null,
) {
  if (!vanArrow) return;
  vanArrow.hidden = heading === null;
  if (heading !== null) {
    vanArrow.style.rotate =
      heading - (mode === "gl" ? map.getBearing() : 0) + "deg";
  }
}
function pauseFollowing() {
  if (!following) return;
  following = false;
  updateFollowButton();
}
export function setDriverNavigation(active) {
  if (navigation === active) return;
  navigation = active;
  following = active;
  if (!active) compass = null;
  if (loaded) {
    if (!active && mode === "gl") map.jumpTo({ bearing: 0 });
    drawAccuracy();
  }
  updateNavigation(true);
}
export function setCompassHeading(heading) {
  compass = heading;
  updateNavigation();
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
  if (mode === "gl") map.jumpTo({ center: coord, zoom, bearing: 0 });
  else map.setView(ll(coord), zoom, { animate: false });
}
export function fit(line) {
  if (!loaded) return;
  const points = line?.length
    ? line
    : [
        ...(overview.length ? overview.flat() : geometry || []),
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
    map.fitBounds(bounds, {
      padding: 45,
      maxZoom: 17,
      duration: 0,
      bearing: 0,
    });
  } else
    map.fitBounds(L.latLngBounds(points.map(ll)), {
      padding: [38, 38],
      maxZoom: 17,
      animate: false,
    });
}
const empty = { type: "FeatureCollection", features: [] };
const routeStyle = {
  overview: [
    { color: "#f4eaff", width: 8 },
    { color: "#090909", width: 5, dash: [1.4, 1.15] },
  ],
  pickup: [
    { color: "#310047", width: 9 },
    { color: "#c000ff", width: 6 },
  ],
};
let fallbackLine = [];
export function setLine(line, frame = false, fullRoute = []) {
  const frameNow = frame || fitWhenReady;
  geometry = line;
  overview = fullRoute;
  fitWhenReady = Boolean(frameNow && (line || fullRoute.length));
  document.getElementById("map-overview").hidden = !fullRoute.length;
  if (!loaded) return;
  const groups = { overview: fullRoute, pickup: line ? [line] : [] };
  if (mode === "gl") {
    for (const [key, lines] of Object.entries(groups))
      map.getSource(key + "-route")?.setData(
        lines.length
          ? {
              type: "Feature",
              properties: {},
              geometry: { type: "MultiLineString", coordinates: lines },
            }
          : empty,
      );
  } else {
    fallbackLine.forEach((l) => l.remove());
    fallbackLine = [];
    for (const [key, lines] of Object.entries(groups)) {
      if (!lines.length) continue;
      const points = lines.map((segment) => segment.map(ll));
      for (const { color, width, dash } of routeStyle[key])
        fallbackLine.push(
          L.polyline(points, {
            color,
            weight: width,
            dashArray: dash?.map((n) => n * width).join(" "),
            opacity: 1,
            interactive: false,
            lineCap: dash ? "butt" : "round",
          }).addTo(map),
        );
    }
  }
  if (fitWhenReady && !following) {
    fit(fullRoute.length ? fullRoute.flat() : line);
  }
  fitWhenReady = false;
}
let fitWhenReady = false;
function ready() {
  loaded = true;
  setPins(stops);
  setFix(fix);
  setDraft(proposal, selectPoint);
  setLine(geometry, false, overview);
  if (stops.length && !following) fit();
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
  vanArrow = null;
  accuracyCircle = null;
  draft = null;
  markers = [];
  fallbackLine = [];
  container().replaceChildren();
  mode = "raster";
  if (!window.L) {
    notice("Não foi possível carregar o mapa.");
    return;
  }
  map = L.map(container(), { zoomControl: true }).setView(ll(CENTER), 13);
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
  map.on("dragstart", pauseFollowing);
  ready();
}
export function resize() {
  if (map && loaded) mode === "gl" ? map.resize() : map.invalidateSize();
}
export function initMap() {
  document.getElementById("center").onclick = () => {
    pauseFollowing();
    fit();
  };
  document.getElementById("follow-van").onclick = () => {
    if (!fix) return;
    following = true;
    updateNavigation(true);
  };
  const mapElement = container();
  mapElement.addEventListener("wheel", pauseFollowing, { passive: true });
  mapElement.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length > 1) pauseFollowing();
    },
    { passive: true },
  );
  mapElement.addEventListener(
    "click",
    (e) => {
      if (
        e.target.closest(
          ".leaflet-control-zoom, .maplibregl-ctrl-zoom-in, .maplibregl-ctrl-zoom-out",
        )
      )
        pauseFollowing();
    },
    { capture: true },
  );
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
      map.on("dragstart", pauseFollowing);
      map.on("rotatestart", (event) => {
        if (event.originalEvent) pauseFollowing();
      });
      map.on("rotate", () => updateArrow());
      map.on("click", (e) => selectPoint?.([e.lngLat.lng, e.lngLat.lat]));
      map.on("style.load", () => {
        if (mode !== "gl") return;
        clearTimeout(deadline);
        if (!map.getSource("gps-accuracy")) {
          map.addSource("gps-accuracy", { type: "geojson", data: empty });
          map.addLayer({
            id: "gps-accuracy-area",
            type: "fill",
            source: "gps-accuracy",
            paint: {
              "fill-color": "#c000ff",
              "fill-opacity": 0.23,
              "fill-outline-color": "#5b00a8",
            },
          });
        }
        for (const [key, styles] of Object.entries(routeStyle)) {
          const source = key + "-route";
          if (map.getSource(source)) continue;
          map.addSource(source, { type: "geojson", data: empty });
          for (const [index, { color, width, dash }] of styles.entries())
            map.addLayer({
              id: source + "-" + index,
              type: "line",
              source,
              layout: {
                "line-cap": dash ? "butt" : "round",
                "line-join": "round",
              },
              paint: {
                "line-color": color,
                "line-width": width,
                ...(dash ? { "line-dasharray": dash } : {}),
              },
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
