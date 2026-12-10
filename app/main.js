import {
  driver,
  passenger,
  push,
  login,
  logout,
  signed,
  oldRecords,
  closeOlderTrip,
  readDestination,
  saveDestination,
  passengerWithCode,
  passengerCodes,
  passengerWaiting,
  notification,
  testNotification,
} from "./api.js?v=push-test-1";
import {
  $,
  el,
  button,
  run,
  msg,
  showPage,
  modal,
  copy,
  delaySeconds,
  waitTime,
  stateName,
  formatDist,
  stamp,
} from "./ui.js?v=driver-clean-1";
import {
  initMap,
  setPins,
  setFix,
  setDraft,
  setLine,
  fit,
  focus,
  resize,
  setDriverNavigation,
  setCompassHeading,
} from "./map.js?v=nav-1";
import { roads, routeReadout, searchAddress } from "./routing.js?v=nav-1";
import { metres } from "./roads.js?v=20261209-nav";
import { reports } from "./reports.js?v=destino-2";
import { inviteURL, parseInvite, passengerAccess } from "./invites.js?v=guia-1";
import { compassHeading } from "./orientation.js";
import { normalizeDestination, navigationStops } from "./destination.js";
import { bindRosterDrag } from "./roster-drag.js?v=1";
import { averageBoarding, collectPace, maneuverText, mappedFix, nextManeuver, paceFactor, trackLeg } from "./navigation.js?v=1";
import { MAX_OPTIMIZED_STOPS } from "./stop-order.js?v=1";
import { previewPoints, previewTotals } from "./route-preview.js?v=1";


const liveText = "Sua van está chegando! Prepare-se para embarcar.";
const pendingStops = () => trip?.stops.filter((s) => !s.finished_at) || [];
const isGoing = (passenger) => passenger.next_trip_going !== false;
const plannedPassengers = () => people.filter(isGoing);
let destination = null, destinationReady = false, destinationPoint = null, destinationSeq = 0, destinationTimer, destinationSaving = false;
const routeStops = () => navigationStops(pendingStops(), destination);
const driverPins = () => navigationStops(
  trip ? trip.stops : plannedPassengers().map((p, i) => ({ ...p, pickup_order: i + 1 })),
  destination,
);
const coords = (p) => [p.longitude, p.latitude];
const appURL = location.origin + location.pathname;
const invite = (van, id, code) => inviteURL(appURL, van, id, code);
let page = "home",
  people = [],
  version,
  trip,
  legacy = null,
  sessionEpoch = 0,
  authMode = false;
let gps = null,
  gpsTime = 0,
  lastTimestamp = null,
  gpsNote = "",
  gpsWatch = null,
  open = false,
  ending = false,
  wake,
  trackEpoch = 0,
  pendingFix,
  sending = null,
  pushFlight = null;
let compassListening = false,
  lastCompassEvent = 0,
  compassAt = 0;
let driverSyncedAt = 0;
let rosterSaving = false, disposeRosterDrag = null;
let historicalStops = [], pace = null;
let shortCodes = null, codeCheck;
let pretripCodes = false, waitingTicket = null;
const riderSession = "lobidrive.pickup.access";
const waitingSession = "lobidrive.pickup.waiting";
const sender = crypto.randomUUID();
let lastReading = 0,
  requestingFix = false;
let preview = null;
let plan = null,
  routeEpoch = 0,
  routeTask = null,
  routeRetry = 0,
  lastPlanTarget = "",
  roadHint = "";
let editId,
  selected,
  lookup = 0,
  addressTimer;
let access = null,
  own = null,
  viewEpoch = 0,
  viewerTimer = null,
  viewerData = null,
  audio,
  pushOn = false,
  lastAlert = "";
let riderRoute = null, riderRouteTask = null, riderRouteEpoch = 0, riderRouteRetry = 0, riderRouteFramed = false;
let regPromise;
const sw = () =>
  (regPromise ||= navigator.serviceWorker
    .register("./sw.js?v=push-test-1", { scope: "./" })
    .then(() => navigator.serviceWorker.ready)
    .catch((e) => {
      regPromise = null;
      throw e;
    }));
function resetLine() {
  preview = null;
  routeEpoch++;
  routeTask = null;
  plan = null;
  routeRetry = 0;
  lastPlanTarget = "";
  roadHint = "";
  setLine(null);
}
function clearGPS(note) {
  if (page === "rider") clearRiderRoute(note);
  gps = null;
  gpsTime = 0;
  gpsNote = note;
  setFix(null);
  if (page === "route" || page === "rider") telemetry();
}
function change(pageName) {
  if (rosterSaving) { msg("Aguarde a ordem dos passageiros ser salva."); return; }
  if (pageName !== "people") { disposeRosterDrag?.(); disposeRosterDrag = null; }
  preview = null;
  page = pageName;
  showPage(page, authMode);
  $("map-legend").parentElement.hidden = false;
  if (page !== "route") setDriverNavigation(false);
  const legend = $("map-legend");
  if (legend) legend.textContent = page === "rider"
    ? "Trajeto estimado ao seu embarque"
    : page === "route" ? "Até o próximo embarque" : "Trajeto pelas ruas";
  if (page !== "people") cancelForm();
  if (page !== "route") cancelDestination();
  if (page === "people") {
    setLine(null);
    setPins(people);
    renderRoster();
    if (people.length) fit();
  }
  if (page === "route") {
    setPins(driverPins());
    setLine(plan?.first.coordinates || null, false, plan?.overview);
    telemetry();
    setFix(mappedFix(gps, plan?.match));
    renderRoute();
  }
  if (page === "reports")
    run(null, () =>
      reports(legacy, async () => {
        if (!legacy) {
          adopt(await driver("snapshot"));
          await loadBoardingHistory(sessionEpoch);
        }
      }),
    );
  if (page === "rider") {
    setPins(own ? [own] : []);
    if (own) fit();
  }
  if (["home", "login", "join"].includes(page)) {
    setPins([]);
    setLine(null);
    setFix(null);
  }
  requestAnimationFrame(resize);
}
function adopt(snapshot) {
  people = snapshot.people || [];
  version = snapshot.version;
  trip = snapshot.trip || null;
}
async function loadBoardingHistory(epoch) {
  try {
    const history = await driver("history");
    if (epoch === sessionEpoch) historicalStops = history
      .filter((row) => row.ended_at && Array.isArray(row.stops))
      .flatMap((row) => row.stops);
  } catch {
    // Live measurements still work while the history endpoint is unavailable.
  }
  if (epoch === sessionEpoch && page === "route") renderRoute();
}
async function enter() {
  const id = ++sessionEpoch;
  let snap;
  try {
    snap = await driver("snapshot");
    if (id !== sessionEpoch) return;
    legacy = null;
    adopt(snap);
  } catch (e) {
    if (e.code !== "PGRST202") throw e;
    const old = await oldRecords();
    if (id !== sessionEpoch) return;
    legacy = old.history;
    people = old.people;
    trip = old.history.find((t) => !t.ended_at) || null;
  }
  destination = null;
  destinationReady = false;
  let destinationError = "";
  try { destination = normalizeDestination(await readDestination()); destinationReady = true; }
  catch { destinationError = "Não foi possível consultar o destino. Atualize a página para tentar novamente."; }
  if (id !== sessionEpoch) return;
  authMode = true;
  change("route");
  $("destination-status").textContent = destinationError;
  if (!legacy) void loadBoardingHistory(id);
  if (legacy)
    msg(
      "O banco ainda usa a versão anterior. Seus passageiros e histórico estão disponíveis para consulta. O administrador precisa ativar a atualização para iniciar o rastreamento com acesso individual.",
    );
}
$("as-driver").onclick = () =>
  run(null, () => (signed() ? enter() : change("login")));
$("as-rider").onclick = () => run(null, async () => {
  resetViewer();
  change("join");
  const epoch = viewEpoch;
  await detectPickupCodes();
  if (page === "join" && epoch === viewEpoch)
    $(shortCodes ? "pickup-code" : "invite").focus();
});
for (const b of document.querySelectorAll("[data-home]"))
  b.onclick = () => {
    resetViewer();
    history.replaceState(null, "", appURL);
    change("home");
  };
$("login-form").onsubmit = (e) => {
  e.preventDefault();
  run(e.submitter, async () => {
    await login($("email").value.trim(), $("password").value);
    $("password").value = "";
    await enter();
  });
};
for (const b of $("nav").querySelectorAll("button"))
  b.onclick = () => change(b.dataset.page);
$("exit").onclick = () =>
  run($("exit"), async () => {
    if (rosterSaving) throw Error("Aguarde a ordem dos passageiros ser salva.");
    if (open || ending)
      throw Error("Finalize a viagem antes de sair deste aparelho.");
    if (authMode) await logout();
    else {
      forgetPickupAccess();
    }
    ++sessionEpoch;
    resetViewer();
    authMode = false;
    trip = null;
    destination = null;
    destinationReady = false;
    people = [];
    historicalStops = [];
    pace = null;
    legacy = null;
    resetLine();
    clearGPS("");
    history.replaceState(null, "", appURL);
    change("home");
  });
function telemetry() {
  const now = Date.now(),
    age = gps ? (now - gpsTime) / 1000 : Infinity;
  if (gps && age > 15) {
    gpsNote = "Sinal perdido. Aguardando GPS recente.";
    gps = null;
    setFix(null);
    if (page === "route") {
      resetLine();
      renderRoute();
    }
    if (page === "rider") { clearRiderRoute(gpsNote); renderRider(); }
  }
  if (page !== "route") return;
  const status = !navigator.onLine
    ? "Sem internet"
    : !gps
      ? gpsNote || "Aguardando posição válida"
      : age > 5
        ? "GPS atrasado"
        : "GPS atualizado";
  $("navigation-gps").textContent = gps && age <= 5
    ? "Precisão do GPS ±" + Math.round(gps.accuracy) + " m" +
      (plan?.match?.snapped ? " · ajustado à rota" : "")
    : status;
  $("navigation-sync").textContent = !open || !gps ? "" : !navigator.onLine
    ? "GPS do motorista ativo · passageiros sem atualização"
    : now - driverSyncedAt > 8000
      ? "Atualização dos passageiros em atraso"
      : "";
  if (compassAt && now - compassAt > 8000) {
    compassAt = 0;
    setCompassHeading(null);
    $("enable-compass").textContent = "Ativar bússola";
  }

}
function boardingEstimate() {
  return averageBoarding([...historicalStops, ...(trip?.stops || [])]);
}
function routeMetrics(fix, stops, boarding = boardingEstimate()) {
  return routeReadout(plan, fix, stops, { pace: paceFactor(pace, Date.now()), boarding: boarding ?? 0 });
}
function ensurePreview(planned) {
  if (page !== "route" || trip || open || ending) { preview = null; return; }
  const points = previewPoints(planned, destination);
  const key = JSON.stringify([sessionEpoch, points.map(p => [p.id, ...coords(p)])]);
  if (preview?.key === key) return;
  setLine(null);
  preview = { key, state: "empty", legs: null };
  if (points.length < 2) return;
  const request = preview;
  request.state = "loading";
  roads("route", { points: points.map(coords) }).then(legs => {
    if (preview !== request || page !== "route" || trip || open || ending) return;
    if (!previewTotals(legs, points.length, null, Boolean(destination))) {
      request.state = "error";
      request.message = "Não foi possível calcular todos os trechos. Confira os pontos no mapa.";
    } else {
      request.state = "ready";
      request.legs = legs;
      setLine(null, $("destination-form").hidden, legs.map(leg => leg.coordinates));
    }
    renderRoute();
  }).catch(() => {
    if (preview !== request || page !== "route" || trip || open || ending) return;
    request.state = "error";
    request.message = "Trajeto indisponível. Confira a conexão e os pontos de embarque.";
    renderRoute();
  });
}
$("retry-preview").onclick = () => { preview = null; renderRoute(); };
function renderRoute() {
  const list = pendingStops(),
    next = list[0],
    navList = routeStops(),
    target = navList[0],
    planned = trip ? [] : plannedPassengers(),
    p = trip ? target : planned[0];
  $("destination-value").textContent = destination?.address || "Nenhum destino cadastrado";
  const nearDestination = Boolean(trip && !list.length && destination && gps && metres(coords(gps), coords(destination)) <= 50);
  if (nearDestination) $("destination-status").textContent = "Van próxima do destino. Confirme o encerramento quando estiver estacionado.";
  else if ($("destination-status").textContent.startsWith("Van próxima")) $("destination-status").textContent = "";
  $("edit-destination").textContent = destination ? "Editar" : "Cadastrar";
  $("edit-destination").disabled = Boolean(trip || legacy || destinationSaving || !destinationReady);
  $("next-label").textContent = trip ? target?.isDestination ? "Destino final" : "Próximo embarque" : "Primeiro embarque";
  $("remaining-label").textContent = trip ? "Pelas ruas" : "Distância total";
  $("eta-label").textContent = trip ? "Chegada estimada" : "Duração estimada";
  $("map-legend").parentElement.hidden = !trip;
  ensurePreview(planned);
  const navigating = page === "route" && open && !ending;
  $("shell").classList.toggle("is-navigating", navigating);
  $("driver-guidance").hidden = !navigating;
  $("navigation-tools").hidden = !navigating;
  setDriverNavigation(navigating);
  if (navigating && typeof window.DeviceOrientationEvent === "function" &&
      typeof window.DeviceOrientationEvent.requestPermission !== "function")
    listenCompass();
  $("route-summary").textContent = ending
    ? "Encerramento pendente de confirmação no servidor"
    : legacy
      ? "Aguardando atualização do banco"
      : trip
        ? open
          ? "Viagem em andamento"
          : "Viagem aberta neste cadastro"
        : "Viagem ainda não iniciada";
  $("next-name").textContent =
    p?.name ||
    (trip ? "Paradas concluídas" : people.length
      ? "Nenhum passageiro marcado como Vai"
      : "Nenhum passageiro cadastrado");
  $("next-address").textContent = p?.address || "";
  $("left").textContent = String(trip ? list.length : planned.length);
  const boarding = boardingEstimate();
  const metrics = target && gps && routeMetrics(gps, navList, boarding),
    m = metrics?.stops[target?.id];
  const totals = !trip && preview?.state === "ready"
    ? previewTotals(preview.legs, previewPoints(planned, destination).length, boarding, Boolean(destination))
    : null;
  $("remaining").textContent = formatDist(trip ? m?.m : totals?.distance);
  $("eta").textContent = trip ? (m ? eta(m.s) : "—") : totals ? eta(totals.duration) : "—";
  $("retry-preview").hidden = Boolean(trip || preview?.state !== "error");
  $("guide-label").textContent = target?.isDestination ? "Destino final" : next ? "Próximo embarque" : "Viagem";
  $("guide-name").textContent = $("next-name").textContent;
  $("guide-distance").textContent = $("remaining").textContent;
  $("guide-eta").textContent = $("eta").textContent;
  const fresh = gps && Date.now() - gpsTime <= 5000;
  const step = fresh && m && plan?.match?.guidable ? nextManeuver(plan, plan.match) : null;
  const guide = step ? maneuverText(step) : gps && !fresh ? "Aguardando GPS recente"
    : target ? (plan?.match && !plan.match.guidable ? "Confirmando a posição na rota" : "Aguardando trajeto pelas ruas") : "Paradas concluídas";
  if ($("maneuver-label").textContent !== guide) $("maneuver-label").textContent = guide;
  $("maneuver-distance").textContent = step ? formatDist(step.distance) : "";
  $("boarding-average").hidden = boarding == null;
  if (boarding != null)
    $("boarding-average").textContent = "Embarque médio · " + waitTime(boarding);

  $("road-status").textContent = trip
    ? roadHint || (next ? "Aguardando GPS para traçar." : destination ? "Embarques concluídos. Siga até o destino final e confirme o encerramento." : "Todos os embarques foram visitados.")
    : !planned.length ? (people.length ? "Marque quem vai na aba Passageiros." : "Cadastre os passageiros para planejar a viagem.")
    : preview?.state === "loading" ? "Calculando a rota planejada…"
    : preview?.state === "error" ? preview.message
    : totals ? (destination ? "Do primeiro embarque ao destino final." : "Do primeiro ao último embarque. Cadastre o destino final para completar a rota.") +
      (totals.waiting === null ? " Tempo de direção, sem espera de embarque." : " Inclui espera média de embarque.") + " Sem trânsito ao vivo."
    : "Cadastre o destino final para calcular a rota.";
  $("start").hidden = open || ending || Boolean(legacy);
  $("start").textContent = trip
    ? "Retomar GPS neste aparelho"
    : "Iniciar viagem";
  $("start").disabled = (!planned.length && !trip) || destinationSaving || !$("destination-form").hidden;
  $("end").textContent = destination && !list.length ? "Finalizar no destino" : "Finalizar viagem";
  $("end").hidden = !trip;
  $("wait-card").hidden = !next || !trip || Boolean(legacy);
  if (next && trip) {
    $("wait-title").textContent = next.arrived_at
      ? "Espera de " + next.name
      : "Parada de " + next.name;
    const seconds = delaySeconds(next) ?? 0;
    $("wait-clock").textContent = waitTime(seconds);
    $("wait-info").textContent = [
      stateName(next),
      gps
        ? formatDist(metres(coords(gps), coords(next))) + " até o ponto"
        : null,
      Number.isFinite(gps?.speed)
        ? Math.round(gps.speed * 3.6) + " km/h"
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
}
const eta = (seconds) => Math.max(0, Math.ceil(seconds / 60)) + " min";
function readCompass(event) {
  if (page !== "route" || !open || document.hidden) return;
  const now = Date.now();
  if (now - lastCompassEvent < 200) return;
  const heading = compassHeading(
    event,
    window.screen.orientation?.angle ?? window.orientation ?? 0,
  );
  if (heading === null) return;
  lastCompassEvent = now;
  compassAt = now;
  setCompassHeading(heading);
  $("enable-compass").textContent = "Bússola ativa";
}
function listenCompass() {
  if (compassListening) return;
  compassListening = true;
  window.addEventListener("deviceorientationabsolute", readCompass);
  window.addEventListener("deviceorientation", readCompass);
}
$("enable-compass").onclick = () => run($("enable-compass"), async () => {
  const sensor = window.DeviceOrientationEvent;
  if (typeof sensor !== "function") {
    msg("Bússola indisponível neste navegador. O mapa usa a direção do GPS em movimento.");
    return;
  }
  if (typeof sensor.requestPermission === "function") {
    const granted = await sensor.requestPermission(true).catch(() => "denied");
    if (granted !== "granted") {
      msg("Permita o acesso à bússola para orientar o mapa com a van parada.");
      return;
    }
  }
  listenCompass();
  msg(compassAt ? "Bússola ativa." : "Aguardando a direção da bússola. Abra a página no celular e mova o aparelho.");
});
async function ensureRoute(p) {
  const stops = routeStops(),
    next = stops[0];
  if (!open || !next || !p) return;
  if (lastPlanTarget !== next.id) {
    resetLine();
    lastPlanTarget = next.id;
  }
  const existing = routeReadout(plan, p, stops);
  if (existing) return;
  if (plan) {
    plan = null;
    if (page === "route") setFix(gps);
    setLine(null);
    roadHint = "Recalculando o trajeto…";
  }
  if (routeTask || Date.now() < routeRetry) return;
  const epoch = routeEpoch,
    origin = coords(p);
  roadHint = "Calculando o trajeto pelas ruas…";
  if (page === "route") renderRoute();
  routeRetry = Date.now() + 4500;
  const task = roads("route", { points: [origin, ...stops.map(coords)] }).catch(
    async (localError) => {
      if (epoch !== routeEpoch || !open) throw localError;
      if (next.isDestination || !navigator.onLine) throw localError;
      const remote = await push("route", { trip: trip.id }, true);
      if (remote.next !== next.id)
        throw Error("A ordem da viagem mudou. Recalculando.");
      return remote.legs;
    },
  );
  routeTask = task;
  try {
    const legs = await task;
    if (epoch !== routeEpoch || !open || !gps || Date.now() - gpsTime > 15000)
      return;
    const first = legs[0];
    if (!first?.coordinates || first.coordinates.length < 2)
      throw Error("Não foi possível calcular o trajeto.");
    const overview = legs.flatMap(({ coordinates }) =>
      coordinates?.length >= 2 ? [coordinates] : [],
    );
    const complete = overview.length === stops.length;
    plan = { target: next.id, first, legs, overview };
    const match = trackLeg(plan, gps);
    if (!match) {
      plan = null;
      roadHint = "A van mudou de posição. Recalculando o trajeto…";
      return;
    }
    pace = collectPace(pace, gps, match);
    roadHint = complete
      ? "Trajeto pelas ruas · estimativa sem trânsito ao vivo."
      : "Trecho até o próximo embarque disponível. Parte da rota completa está indisponível.";
    if (page === "route") {
      setLine(first.coordinates, false, overview);
      setFix(mappedFix(gps, match));
      telemetry();
    }
  } catch (e) {
    if (epoch === routeEpoch) {
      roadHint = e.message;
      routeRetry = Date.now() + 30000;
      if (page === "route") setLine(null);
    }
  } finally {
    if (routeTask === task) routeTask = null;
    if (page === "route") renderRoute();
  }
}
function sample(pos) {
  const c = pos.coords,
    age = Date.now() - pos.timestamp;
  if (
    !Number.isFinite(pos.timestamp) ||
    age > 8000 ||
    age < -3000 ||
    !Number.isFinite(c.accuracy) ||
    c.accuracy <= 0 ||
    c.accuracy > 35 ||
    !Number.isFinite(c.latitude) ||
    !Number.isFinite(c.longitude)
  )
    return null;
  return {
    latitude: c.latitude,
    longitude: c.longitude,
    accuracy: c.accuracy,
    speed: Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null,
    heading: Number.isFinite(c.heading) && c.heading >= 0 ? c.heading : null,
    at: new Date(pos.timestamp).toISOString(),
  };
}
function motionFromFix(previous, p) {
  const next = { ...p, updated_at: p.at };
  if (!previous) return next;
  const dt = (Date.parse(p.at) - Date.parse(previous.updated_at)) / 1000;
  if (dt <= 0 || dt > 8) return next;
  const distance = metres(coords(previous), coords(p));
  if (distance < Math.max(5, p.accuracy, previous.accuracy)) return next;
  if (next.speed == null && distance / dt <= 55) next.speed = distance / dt;
  if (next.heading == null) {
    const rad = Math.PI / 180,
      delta = (p.longitude - previous.longitude) * rad,
      a = previous.latitude * rad,
      b = p.latitude * rad;
    next.heading =
      (Math.atan2(
        Math.sin(delta) * Math.cos(b),
        Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(delta),
      ) /
        rad +
        360) %
      360;
  }
  return next;
}
const geoOpts = { enableHighAccuracy: true, maximumAge: 0, timeout: 16000 };
function firstAccurateFix() {
  return new Promise((resolve, reject) => {
    let id = null,
      done = false;
    const finish = (error, position) => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      if (id !== null) navigator.geolocation.clearWatch(id);
      error ? reject(error) : resolve(position);
    };
    const deadline = setTimeout(
      () =>
        finish(
          Error(
            "GPS ainda impreciso ou indisponível. Ative a localização precisa e teste em local aberto.",
          ),
        ),
      25000,
    );
    try {
      id = navigator.geolocation.watchPosition(
        (p) => {
          if (sample(p)) finish(null, p);
          else
            msg(
              "Aguardando GPS de alta precisão: ±" +
                Math.round(p.coords.accuracy) +
                " m.",
            );
        },
        (e) => {
          if (e.code === 1)
            finish(
              Error(
                "Permita o acesso à localização precisa para iniciar a viagem.",
              ),
            );
          else msg("Aguardando uma posição GPS válida…");
        },
        geoOpts,
      );
      if (done) navigator.geolocation.clearWatch(id);
    } catch (e) {
      finish(e);
    }
  });
}
function acceptPosition(pos) {
  if (!open) return;
  lastReading = Date.now();
  const p = sample(pos);
  if (!p) {
    gpsNote = "GPS impreciso ou atrasado. Aguardando nova leitura.";
    if (!gps) telemetry();
    return;
  }
  const timestamp = Date.parse(p.at);
  if (gps && timestamp <= gpsTime) return;
  const gap = gps ? (timestamp - gpsTime) / 1000 : Infinity;
  if (gap <= 20 && metres(coords(gps), coords(p)) > 55 * gap + Math.max(gps.accuracy, p.accuracy))
    return;
  gps = motionFromFix(gps, p);
  const match = trackLeg(plan, gps);
  pace = collectPace(pace, gps, match);
  gpsTime = timestamp;
  lastTimestamp = p.at;
  gpsNote = "";
  if (page === "route") {
    setFix(mappedFix(gps, match));
    telemetry();
    renderRoute();
  }
  if (routeStops().length) ensureRoute(gps);
  if (!navigator.onLine) return;
  pendingFix = p;
  pump();
}
function pump() {
  if (sending || !pendingFix || !open) return;
  if (!navigator.onLine || Date.now() - Date.parse(pendingFix.at) > 8000) {
    pendingFix = null;
    return;
  }
  const p = pendingFix,
    epoch = trackEpoch,
    t = trip;
  pendingFix = null;
  const estimates = routeMetrics(gps?.at === p.at ? gps : p, pendingStops());
  const work = (async () => {
    try {
      const data = await driver("gps", { ...p, trip: t.id, sender, estimates });
      if (!open || epoch !== trackEpoch || !data.accepted) return;
      driverSyncedAt = Date.now();
      trip = data.trip;
      if (!routeStops().length) resetLine();
      else ensureRoute(gps);
      if (page === "route") {
        telemetry();
        renderRoute();
      }
      if (data.dispatch && !pushFlight) {
        pushFlight = push("dispatch", { trip: t.id }, true)
          .catch(() => {
            if (open)
              msg(
                "Aviso push pendente. O envio será tentado novamente com o próximo GPS.",
              );
          })
          .finally(() => (pushFlight = null));
      }
    } catch (e) {
      if (epoch === trackEpoch) {
        if (
          e.message.includes("outro aparelho") ||
          e.message.includes("Viagem encerrada")
        ) {
          open = false;
          trackEpoch++;
          pendingFix = null;
          if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
          gpsWatch = null;
          wake?.release().catch(() => {});
          try {
            adopt(await driver("snapshot"));
          } catch {}
          clearGPS(e.message);
          resetLine();
          if (page === "route") renderRoute();
        }
      }
    }
  })();
  sending = work;
  work.finally(() => {
    if (sending === work) sending = null;
    if (open && pendingFix) pump();
  });
}
async function requestWake() {
  try {
    if (open && document.visibilityState === "visible")
      wake = await navigator.wakeLock?.request("screen");
  } catch {}
}
$("start").onclick = () =>
  run($("start"), async () => {
    if (destinationSaving || !$("destination-form").hidden) throw Error("Salve ou cancele a edição do destino.");
    const startVersion = trip ? undefined : version;
    const currentDestination = await readDestination();
    destination = normalizeDestination(currentDestination);
    destinationReady = true;
    if (!navigator.geolocation || !window.isSecureContext)
      throw Error("Abra o link HTTPS em um aparelho com GPS.");
    const epoch = sessionEpoch;
    msg("Buscando a primeira posição de GPS…");
    const first = await firstAccurateFix();
    if (!sample(first))
      throw Error(
        "A primeira leitura está imprecisa ou atrasada. Aguarde o GPS e tente iniciar novamente.",
      );
    if (epoch !== sessionEpoch || !authMode || page !== "route") return;
    let opened;
    try {
      opened = await driver("open", { sender, version: startVersion });
    } catch (e) {
      if (e.message.startsWith("A lista mudou")) {
        adopt(await driver("snapshot"));
        setPins(driverPins());
        renderRoute();
        throw e;
      }
      if (!e.message.includes("outro aparelho")) throw e;
      if (
        !(await modal(
          "Transferir o GPS para este aparelho?",
          (b) =>
            el("p", "O outro aparelho deixará de transmitir nesta viagem.", b),
          "Transferir GPS",
        ))
      )
        return;
      opened = await driver("open", { sender, takeover: true });
    }
    adopt(opened);
    open = true;
    driverSyncedAt = Date.now();
    pace = null;
    ending = false;
    trackEpoch++;
    resetLine();
    setPins(driverPins());
    msg("");
    renderRoute();
    // The server starts the trip after the initial fix. Do not submit an
    // initial position that became stale while opening the trip.
    if (Date.now() - first.timestamp <= 2000) acceptPosition(first);
    lastReading = 0;
    gpsWatch = navigator.geolocation.watchPosition(
      acceptPosition,
      (e) => {
        if (!open) return;
        clearGPS(
          e.code === 1
            ? "Permissão de GPS retirada."
            : "Sinal de GPS indisponível.",
        );
        resetLine();
        renderRoute();
      },
      geoOpts,
    );
    requestWake();
  });
$("end").onclick = () =>
  run($("end"), async () => {
    if (
      !(await modal(
        "Finalizar esta viagem?",
        (b) =>
          el(
            "p",
            destination ? (pendingStops().length ? "Ainda existem embarques pendentes. " : "") + "Confirme que os passageiros chegaram ao destino: " + destination.address + ". O compartilhamento será encerrado." : "O compartilhamento termina e os registros ficam no relatório.",
            b,
          ),
        "Finalizar viagem",
      ))
    )
      return;
    open = false;
    ending = true;
    trackEpoch++;
    pendingFix = null;
    try {
      if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
    } catch {}
    gpsWatch = null;
    try {
      wake?.release().catch(() => {});
    } catch {}
    clearGPS("Transmissão interrompida.");
    resetLine();
    renderRoute();
    await sending;
    try {
      if (legacy) {
        await closeOlderTrip(trip.id);
        legacy = (await oldRecords()).history;
      } else await driver("close", { trip: trip.id });
      trip = null;
      void loadBoardingHistory(sessionEpoch);
      ending = false;
      msg("Viagem finalizada e salva.");
      setPins(driverPins());
      if (page === "reports") change("reports");
    } catch {
      msg(
        "GPS interrompido. O encerramento no servidor está pendente. Toque em Finalizar viagem ao reconectar.",
      );
    }
    renderRoute();
  });
$("share").onclick = () =>
  run($("share"), () => copy(invite(trip.share_id), "Convite da viagem"));
for (const [id, state] of [
  ["board", "boarded"],
  ["absent", "absent"],
])
  $(id).onclick = () =>
    run($(id), async () => {
      const stop = pendingStops()[0];
      if (!stop) return;
      if (
        !(await modal(
          "Registrar " + (state === "boarded" ? "embarque" : "ausência") + "?",
          (b) => el("p", stop.name, b),
        ))
      )
        return;
      await sending;
      trip = await driver("finish", {
        trip: trip.id,
        passenger: stop.id,
        state,
      });
      resetLine();
      renderRoute();
      if (gps && open) ensureRoute(gps);
    });
function cancelDestination() {
  const wasEditing = !$("destination-form").hidden;
  destinationSeq++;
  clearTimeout(destinationTimer);
  destinationPoint = null;
  $("destination-form").hidden = true;
  $("destination-candidates").replaceChildren();
  if (wasEditing || page !== "people") setDraft(null, null);
}
function chooseDestination(xy, pan = true) {
  destinationPoint = xy;
  setDraft(xy, (c) => chooseDestination(c, false));
  if (pan) focus(xy, 17);
  $("destination-hint").textContent = "Confira o marcador no mapa. Ajuste se necessário e salve.";
}
$("edit-destination").onclick = () => {
  if (trip || legacy || destinationSaving) return;
  $("destination-form").hidden = false;
  $("destination-address").value = destination?.address || "";
  $("destination-hint").textContent = "Busque o endereço ou toque no mapa.";
  $("remove-destination").hidden = !destination;
  if (destination) chooseDestination(coords(destination));
  else setDraft(null, (c) => chooseDestination(c, false));
  renderRoute();
  $("destination-address").focus();
};
$("cancel-destination").onclick = () => { cancelDestination(); renderRoute(); };
$("destination-address").oninput = () => {
  const seq = ++destinationSeq;
  clearTimeout(destinationTimer);
  destinationPoint = null;
  setDraft(null, (c) => chooseDestination(c, false));
  const addr = $("destination-address").value.trim();
  $("destination-candidates").replaceChildren();
  $("destination-hint").textContent = addr.length >= 5 ? "Buscando endereço…" : "Complete o endereço ou toque no mapa.";
  if (addr.length < 5) return;
  destinationTimer = setTimeout(async () => {
    const results = await searchAddress(addr).catch(() => []);
    if (seq !== destinationSeq || $("destination-form").hidden || destinationPoint) return;
    const out = $("destination-candidates");
    for (const item of results) button(item.label, out, () => { chooseDestination(item.xy); out.replaceChildren(); });
    if (!results.length) $("destination-hint").textContent = "Endereço não encontrado. Marque o destino no mapa.";
    else if (!results[0].broader) chooseDestination(results[0].xy);
    else $("destination-hint").textContent = "Escolha o endereço e confira o marcador.";
  }, 850);
};
async function persistDestination(value) {
  if (trip || legacy || destinationSaving) throw Error("O destino só pode ser editado antes da viagem.");
  const epoch = sessionEpoch;
  destinationSaving = true;
  renderRoute();
  try {
    const snapshot = await driver("snapshot");
    if (epoch !== sessionEpoch) return;
    if (snapshot.trip) { adopt(snapshot); cancelDestination(); renderRoute(); throw Error("Já existe uma viagem aberta."); }
    const saved = normalizeDestination(await saveDestination(value));
    if (epoch !== sessionEpoch) return;
    if (value && !saved) throw Error("O servidor não confirmou o destino.");
    destination = saved;
    destinationReady = true;
    cancelDestination();
    resetLine();
    setPins(driverPins());
    fit();
    $("destination-status").textContent = saved ? "Destino salvo na conta do motorista." : "Destino removido.";
  } finally {
    destinationSaving = false;
    if (page === "route") renderRoute();
  }
}
$("destination-form").onsubmit = (e) => {
  e.preventDefault();
  run(e.submitter, async () => {
    const value = normalizeDestination({address:$("destination-address").value,longitude:destinationPoint?.[0],latitude:destinationPoint?.[1]});
    if (!value) throw Error("Informe o endereço e confirme o ponto no mapa.");
    await persistDestination(value);
  });
};
$("remove-destination").onclick = () => run($("remove-destination"), () => persistDestination(null));
function cancelForm() {
  lookup++;
  clearTimeout(addressTimer);
  editId = null;
  selected = null;
  $("person-form").hidden = true;
  setDraft(null, null);
}
function choose(xy, pan = true) {
  selected = xy;
  setDraft(xy, (c) => choose(c, false));
  if (pan) focus(xy, 17);
  $("point-hint").textContent =
    "Ponto selecionado. Arraste o marcador ou toque no mapa para ajustar e confirme ao salvar.";
}
function edit(p) {
  cancelForm();
  editId = p?.id || crypto.randomUUID();
  $("person-title").textContent = p ? "Editar passageiro" : "Novo passageiro";
  $("p-name").value = p?.name || "";
  $("p-address").value = p?.address || "";
  $("p-order").value = p
    ? String(people.indexOf(p) + 1)
    : String(people.length + 1);
  $("p-order").max = p ? people.length : people.length + 1;
  $("candidates").replaceChildren();
  $("person-form").hidden = false;
  $("point-hint").textContent =
    "Digite o endereço completo para localizar ou toque no mapa.";
  if (p) choose(coords(p));
  else setDraft(null, (c) => choose(c, false));
  $("p-name").focus();
}
$("cancel-person").onclick = cancelForm;
$("add-person").onclick = () => { if (!rosterSaving) edit(); };
$("p-address").oninput = () => {
  const seq = ++lookup,
    addr = $("p-address").value.trim();
  clearTimeout(addressTimer);
  selected = null;
  setDraft(null, (c) => choose(c, false));
  $("candidates").replaceChildren();
  $("point-hint").textContent =
    addr.length < 5
      ? "Complete o endereço ou marque o ponto no mapa."
      : "Buscando o endereço em Campina Grande…";
  if (addr.length < 5) return;
  addressTimer = setTimeout(async () => {
    const items = await searchAddress(addr);
    if (seq !== lookup || $("person-form").hidden || selected) return;
    const out = $("candidates");
    out.replaceChildren();
    if (!items.length) {
      $("point-hint").textContent =
        "Endereço não encontrado. Toque no mapa para marcar o embarque.";
      return;
    }
    for (const item of items)
      button(item.label, out, () => {
        choose(item.xy);
        out.replaceChildren();
      });
    if (items[0].broader) {
      $("point-hint").textContent =
        "Busca ampliada para outras cidades. Escolha o resultado e confira o ponto no mapa.";
      return;
    }
    choose(items[0].xy);
    $("point-hint").textContent =
      "Confira o primeiro resultado no mapa. Você pode escolher outro ou arrastar o marcador.";
  }, 850);
};
async function writeRoster(opts) {
  if (rosterSaving) throw Error("Uma alteração ainda está sendo salva.");
  rosterSaving = true;
  $("roster").classList.add("is-saving-order");
  $("add-person").disabled = true;
  $("refresh-list").disabled = true;
  try {
    for (const change of [].concat(opts)) {
      const result = await driver("roster", { ...change, version });
      version = result.version;
      people = result.people;
    }
    cancelForm();
    setPins(people);
    renderRoster();
    msg("Lista de passageiros salva no Supabase.");
  } catch (e) {
    if (Array.isArray(opts) || opts.op === "presence" || e.message.includes("outro aparelho")) {
      const snapshot = await driver("snapshot").catch(() => null);
      if (snapshot) adopt(snapshot);
      renderRoster();
      setPins(people);
      if (Array.isArray(opts)) {
        throw Error(snapshot
          ? "A atualização foi interrompida. Confira a ordem salva e otimize novamente se necessário."
          : "A conexão caiu ao salvar. Atualize a lista antes de tentar novamente.");
      }
    }
    throw e;
  } finally {
    rosterSaving = false;
    $("roster").classList.remove("is-saving-order");
    $("add-person").disabled = false;
    $("refresh-list").disabled = false;
  }
}
$("person-form").onsubmit = (e) => {
  e.preventDefault();
  run(e.submitter, async () => {
    if (!selected)
      throw Error("Selecione ou marque o ponto de embarque no mapa.");
    await writeRoster({
      op: "save",
      id: editId,
      name: $("p-name").value.trim(),
      address: $("p-address").value.trim(),
      order: Number($("p-order").value),
      longitude: selected[0],
      latitude: selected[1],
    });
  });
};
$("refresh-list").onclick = () =>
  run($("refresh-list"), async () => {
    if (rosterSaving) return;
    if (legacy) {
      await enter();
      change("people");
      return;
    }
    adopt(await driver("snapshot"));
    cancelForm();
    setPins(people);
    renderRoster();
  });
$("optimize-order").onclick = () =>
  run($("optimize-order"), async () => {
    if (legacy || trip || rosterSaving || editId)
      throw Error("Conclua a edição ou a viagem antes de otimizar os embarques.");
    const snapshot = plannedPassengers(), initialVersion = version, epoch = sessionEpoch;
    if (snapshot.length < 2) throw Error("Marque pelo menos dois passageiros como Vai para otimizar.");
    if (snapshot.length > MAX_OPTIMIZED_STOPS)
      throw Error("A otimização automática aceita até " + MAX_OPTIMIZED_STOPS + " passageiros que vão nesta viagem.");
    if (!navigator.geolocation) throw Error("Ative a localização para calcular a ordem a partir da van.");
    const current = () => (
      epoch === sessionEpoch && page === "people" && !trip && !editId &&
      !rosterSaving && version === initialVersion
    );
    msg("Buscando a posição da van para sugerir uma ordem…");
    const fix = sample(await firstAccurateFix());
    if (!current()) return;
    if (!fix) throw Error("A posição do GPS venceu. Tente otimizar novamente.");
    msg("Comparando a ordem dos embarques pelas ruas…");
    const { order, seconds, originalSeconds } = await roads("optimize", {
      origin: coords(fix),
      stops: snapshot.map(coords),
      destination: destination ? coords(destination) : null,
    });
    if (!current()) return;
    if (order.every((index, i) => index === i)) {
      msg("A busca não encontrou uma ordem mais rápida. A lista atual foi mantida.");
      return;
    }
    msg("");
    const proposed = order.map((i) => snapshot[i]);
    const confirmed = await modal("Ordem sugerida", (body) => {
      el("p", Number.isFinite(originalSeconds)
        ? "Tempo de direção estimado: " + eta(originalSeconds) + " → " + eta(seconds) + "."
        : "Trajeto estimado de " + eta(seconds) + ".", body);
      const list = el("ol", "", body);
      list.className = "order-preview";
      proposed.forEach((stop) => el("li", stop.name, list));
      if (destination) el("p", "Destino final após os embarques: " + destination.address, body);
    }, "Salvar ordem");
    if (!confirmed || !current()) return;
    const working = people.slice(), moves = [];
    let next = 0;
    const reordered = working.map((passenger) => isGoing(passenger) ? proposed[next++] : passenger);
    reordered.forEach((stop, order) => {
      const index = working.indexOf(stop);
      if (index === order) return;
      working.splice(index, 1);
      working.splice(order, 0, stop);
      moves.push({ op: "move", id: stop.id, order: order + 1 });
    });
    await writeRoster(moves);
    msg("Ordem de embarque otimizada e salva.");
  });
function renderPresence(row, passenger, going) {
  const id = "presence-" + passenger.id;
  const control = button("", row, async () => {
    if (trip || rosterSaving) return;
    if (editId) throw Error("Salve ou cancele a edição do passageiro primeiro.");
    try {
      await writeRoster({ op: "presence", id: passenger.id, going: !going });
      msg(going ? "Passageiro fora da próxima rota." : "Passageiro incluído na próxima rota.");
    } finally {
      $(id)?.focus();
    }
  });
  control.id = id;
  control.className = "roster-presence";
  control.setAttribute("role", "switch");
  control.setAttribute("aria-checked", String(going));
  control.setAttribute("aria-label", "Presença nesta viagem de " + passenger.name);
  control.disabled = Boolean(trip);
  if (trip) control.title = "A presença é definida antes de iniciar a viagem.";
  el("span", "Presença nesta viagem", control);
  el("span", going ? "Vai" : "Não vai", control).className = "roster-presence-status";
  el("span", "", control).className = "roster-presence-track";
}
function renderRoster() {
  disposeRosterDrag?.();
  disposeRosterDrag = null;
  const out = $("roster");
  out.replaceChildren();
  $("add-person").hidden = Boolean(legacy || trip);
  const plannedCount = plannedPassengers().length;
  $("optimize-order").hidden = Boolean(legacy || trip) || plannedCount < 2;
  $("share").hidden = ending || !trip?.share_id || shortCodes !== false;
  if (legacy)
    el(
      "p",
      "Cadastro disponível para consulta até a atualização do banco.",
      out,
    );
  const canPrepare = pretripCodes && !trip && !legacy && plannedCount > 0;
  const onTrip = new Set(trip?.stops.map((stop) => stop.id));
  if (trip && !legacy)
    el(
      "p",
      shortCodes
        ? "Cada passageiro usa seu código fixo de 6 números."
        : "Acessos desta viagem",
      out,
    );
  const codeRows = new Map();
  if (!people.length) el("p", "Nenhum passageiro cadastrado.", out);
  const sortable = !legacy && !trip && people.length > 1;
  if (sortable) {
    const hint = el("p", "Segure e arraste os seis pontos para mudar a ordem de embarque.", out);
    hint.className = "roster-sort-hint detail";
    hint.id = "roster-sort-hint";
  }
  people.forEach((p, i) => {
    const row = el("article", "", out);
    row.className = "row";
    row.dataset.passengerId = p.id;
    const top = el("div", "", row);
    top.className = "roster-row-head";
    if (sortable) {
      const grip = el("button", "", top);
      grip.type = "button";
      grip.className = "roster-grip";
      grip.setAttribute("aria-label", "Reordenar " + p.name);
      grip.setAttribute("aria-describedby", "roster-sort-hint");
      grip.title = "Arraste para mudar a ordem; teclado: setas, Home e End";
      grip.innerHTML = '<svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true" fill="currentColor"><circle cx="9" cy="5" r="1.8"/><circle cx="15" cy="5" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="19" r="1.8"/><circle cx="15" cy="19" r="1.8"/></svg>';
    }
    const heading = el("h2", "", top);
    const index = el("span", String(i + 1), heading);
    index.className = "roster-index";
    heading.append(document.createTextNode(" · " + p.name));
    if (!legacy && !trip) {
      const tools = el("div", "", top);
      tools.className = "roster-card-tools";
      const pencil = button("", tools, () => {
        if (rosterSaving || trip || legacy) return;
        edit(p);
      });
      pencil.className = "roster-card-tool roster-edit";
      pencil.title = "Editar passageiro";
      pencil.setAttribute("aria-label", "Editar " + p.name);
      pencil.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 4 4 4M4 20l4.5-1L20 7.5a2.8 2.8 0 0 0-4-4L4.5 15z"/></svg>';
      const remove = button("", tools, async () => {
        if (rosterSaving || trip || legacy) return;
        if (
          await modal(
            "Excluir " + p.name + " da lista?",
            (b) => el("p", "As viagens já registradas continuam no histórico.", b),
            "Excluir passageiro",
          )
        ) await writeRoster({ op: "remove", id: p.id });
      });
      remove.className = "roster-card-tool roster-remove";
      remove.title = "Excluir passageiro";
      remove.setAttribute("aria-label", "Excluir " + p.name);
      remove.innerHTML = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
    }
    el("p", p.address || "Endereço ainda não informado", row);
    const going = trip ? onTrip.has(p.id) : isGoing(p);
    if (!legacy && typeof p.next_trip_going === "boolean") renderPresence(row, p, going);
    if (legacy) return;
    const activePickup = Boolean(trip?.share_id && going);
    const shortCode = activePickup ? shortCodes === true : !trip && canPrepare && going;
    if (!shortCode && !(activePickup && shortCodes === false)) return;
    const codePair = el("div", "", row);
    codePair.className = "roster-code-pair";
    codePair.hidden = shortCode;
    if (shortCode) {
      codeRows.set(p.id, codePair);
    } else {
      codePair.classList.add("roster-code-pair-single");
      button("Copiar código", codePair, () => copy(p.pickup_token, "Código individual"));
    }
  });
  if (sortable) disposeRosterDrag = bindRosterDrag(out,
    () => page === "people" && !trip && !legacy && !rosterSaving && !editId,
    (id, order, keyboard) => run(null, async () => {
      try {
        await writeRoster({ op: "move", id, order });
        msg("Ordem de embarque salva.");
      } catch (error) {
        renderRoster();
        throw error;
      } finally {
        if (keyboard) Array.from(out.querySelectorAll("[data-passenger-id]")).find(row => row.dataset.passengerId === id)?.querySelector(".roster-grip")?.focus();
      }
    }));
  if (codeRows.size) {
    const tripId = trip?.id ?? null;
    const status = el("p", "Carregando códigos…", out);
    status.setAttribute("role", "status");
    passengerCodes(tripId).then((codes) => {
      if (page !== "people" || (trip?.id ?? null) !== tripId || !status.isConnected) return;
      status.remove();
      for (const [id, section] of codeRows) {
        if (!codes[id]) continue;
        const display = el("strong", codes[id], section);
        display.className = "pickup-number roster-code-box";
        display.setAttribute("aria-label", "Código de embarque: " + codes[id]);
        const copyButton = button("Copiar código", section, () => copy(codes[id], "Código de embarque"));
        copyButton.className = "roster-copy-button";
        section.hidden = false;
      }
    }).catch(() => {
      if (status.isConnected) status.textContent = "Não foi possível carregar os códigos. Toque em Atualizar lista.";
    });
  }
}
function showJoinMode() {
  $("pickup-form").hidden = shortCodes !== true;
  $("invite-form").hidden = shortCodes !== false;
  $("identity-form").hidden = true;
  $("join-lead").textContent = shortCodes === true
    ? "Digite seu código fixo de 6 números."
    : shortCodes === false
      ? "Use o acesso enviado pelo motorista."
      : "Conectando ao LobiDrive…";
}
async function detectPickupCodes() {
  if (codeCheck) return codeCheck;
  if (shortCodes !== null) return shortCodes;
  codeCheck = passengerWithCode("").then(async () => {
    shortCodes = true;
    try {
      const probe = await passengerWaiting(null);
      pretripCodes = probe?.status === "invalid";
    } catch {}
  }).catch((error) => {
    if (error.code !== "PGRST202") {
      if (page === "join") msg("Sem conexão com o acesso de passageiros. Volte e tente novamente.");
      return;
    }
    shortCodes = false;
  }).finally(() => {
    codeCheck = null;
    if (page === "join") showJoinMode();
    if (page === "route") renderRoute();
    if (page === "people") renderRoster();
  }).then(() => shortCodes);
  return codeCheck;
}
function forgetPickupAccess() {
  try {
    sessionStorage.removeItem(riderSession);
    sessionStorage.removeItem(waitingSession);
  } catch {}
}
function restoredPickupAccess() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(riderSession));
    if (saved) return passengerAccess(saved.van, saved.passenger, saved.code);
  } catch {
    forgetPickupAccess();
  }
  return null;
}
function restoredWaitingTicket() {
  try {
    return sessionStorage.getItem(waitingSession);
  } catch {
    return null;
  }
}
function resetViewer() {
  clearRiderRoute("Aguardando localização para calcular o trajeto.");
  riderRouteFramed = false;
  viewEpoch++;
  lastTimestamp = null;
  clearTimeout(viewerTimer);
  access = null;
  waitingTicket = null;
  own = null;
  viewerData = null;
  lastAlert = "";
  pushOn = false;
  $("approach").hidden = true;
  $("push-status").textContent = "";
  $("enable-push").hidden = true;
  $("disable-push").hidden = true;
  $("test-push").hidden = true;
  $("test-push-status").textContent = "";
  $("pickup-code").value = "";
  showJoinMode();
}
async function loadInvite(value) {
  resetViewer();
  change("join");
  const epoch = viewEpoch;
  const codeEntryAvailable = await detectPickupCodes();
  if (epoch !== viewEpoch) return;
  if (codeEntryAvailable !== false) {
    history.replaceState(null, "", appURL);
    return;
  }
  $("invite").value = value;
  const invitation = parseInvite(value, appURL);
  const { van, passenger: person } = invitation;
  if (person) {
    msg("Abrindo seu acompanhamento…");
    try {
      await openPassenger(invitation, epoch);
    } catch (error) {
      if (epoch !== viewEpoch) return;
      if (error.message.includes("corresponde"))
        throw Error("Este link individual perdeu a validade. Peça um novo ao motorista.");
      throw error;
    }
    return;
  }
  msg("Consultando a viagem…");
  const rows = await passenger("choices", { van });
  if (epoch !== viewEpoch) return;
  if (!rows.length) throw Error("Esta viagem não tem embarques disponíveis.");
  const sel = $("identity");
  sel.replaceChildren();
  const blank = el("option", "Escolha seu nome", sel);
  blank.value = "";
  for (const row of rows) {
    const o = el("option", row.name + " · " + row.order, sel);
    o.value = row.id;
  }
  $("invite").value = van;
  $("code").value = "";
  $("invite-form").hidden = true;
  $("identity-form").hidden = false;
  msg("");
  history.replaceState(null, "", invite(van));
}
$("invite-form").onsubmit = (e) => {
  e.preventDefault();
  run(e.submitter, () => loadInvite($("invite").value));
};
$("identity-form").onsubmit = (e) => {
  e.preventDefault();
  run(e.submitter, async () => {
    const a = passengerAccess($("invite").value, $("identity").value, $("code").value);
    await openPassenger(a, viewEpoch);
  });
};
$("change-invite").onclick = () => {
  resetViewer();
  $("invite").value = "";
  history.replaceState(null, "", appURL);
  msg("");
  $("invite").focus();
};
const sixDigits = (value) => value.replace(/[^0-9]/g, "").slice(0, 6);
$("pickup-code").oninput = (event) => {
  event.target.value = sixDigits(event.target.value);
};
$("pickup-form").onsubmit = (event) => {
  event.preventDefault();
  run(event.submitter, async () => {
    const code = sixDigits($("pickup-code").value);
    if (code.length !== 6) throw Error("Digite os 6 números do código de embarque.");
    const epoch = viewEpoch;
    const start = performance.now();
    msg("Abrindo seu acompanhamento…");
    const result = await passengerWithCode(code);
    if (epoch !== viewEpoch) return;
    if (result.status === "limited")
      throw Error("Muitas tentativas recentes. Aguarde 15 minutos e tente novamente.");
    if (result.status === "waiting") {
      showWaitingPassenger(result);
      schedulePoll(1700);
      return;
    }
    if (result.status !== "ok") {
      $("pickup-code").select();
      throw Error("Código inválido ou embarque indisponível. Confira com o motorista.");
    }
    await openPassenger(result.access, epoch, result.view, start);
  });
};
function showWaitingPassenger(result) {
  const entering = page !== "rider";
  const stop = result.view.stop;
  const changedPoint = own?.latitude !== stop.latitude || own?.longitude !== stop.longitude
    || own?.pickup_order !== stop.pickup_order || own?.name !== stop.name;
  waitingTicket = result.ticket;
  access = null;
  if (page !== "rider") {
    try {
      sessionStorage.removeItem(riderSession);
      sessionStorage.setItem(waitingSession, waitingTicket);
    } catch {}
    history.replaceState(null, "", appURL);
    own = stop;
    change("rider");
  } else if (changedPoint) setPins([stop]);
  applyView(result.view);
  if (entering) void checkPushEnrollment();
}
async function openPassenger(a, epoch, data = null, start = performance.now()) {
  const v = data || await passenger("view", a);
  if (epoch !== viewEpoch) return;
  access = a;
  waitingTicket = null;
  own = v.stop;
  viewerData = v;
  if (shortCodes) {
    try {
      sessionStorage.removeItem(waitingSession);
      sessionStorage.setItem(riderSession, JSON.stringify(a));
    } catch {}
    history.replaceState(null, "", appURL);
  } else history.replaceState(null, "", invite(a.van, a.passenger, a.code));
  change("rider");
  applyView(v, performance.now() - start);
  schedulePoll(1200);
  void checkPushEnrollment();
}
const pushSupported = () => "Notification" in window &&
  "serviceWorker" in navigator && "PushManager" in window;
const pushCredentials = () => waitingTicket ? { ticket: waitingTicket } : { access };
const pushPrompt = "Ative uma única vez para receber avisos de chegada nas próximas viagens, mesmo com o site fechado.";
const pushActive = "Avisos ativos neste aparelho para as próximas viagens. Não precisa ativar novamente.";
function setPushStatus(t) {
  $("push-status").textContent = t;
  $("enable-push").hidden = pushOn;
  $("disable-push").hidden = !pushOn;
  $("test-push").hidden = !pushOn;
  if (!pushOn) $("test-push-status").textContent = "";
}
async function bind(reg, passId, requireTest = false) {
  // A newly installed service worker may still be activating.
  const next = reg.installing || reg.waiting;
  if (next && next.state !== "activated") {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 4000);
      next.addEventListener("statechange", function changed() {
        if (next.state === "activated" || next.state === "redundant") {
          clearTimeout(timer);
          next.removeEventListener("statechange", changed);
          resolve();
        }
      });
    });
  }
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const timeout = setTimeout(() => { ch.port1.close(); reject(Error("Não foi possível atualizar os avisos. Recarregue a página.")); }, 3500);
    ch.port1.onmessage = ({ data }) => {
      clearTimeout(timeout);
      ch.port1.close();
      if (data?.persistent === true && (!requireTest || data?.test === true)) resolve();
      else reject(Error("Atualize a página para concluir a ativação dos avisos."));
    };
    if (!reg.active) { clearTimeout(timeout); ch.port1.close(); reject(Error("Serviço de avisos indisponível.")); return; }
    reg.active.postMessage({ type: "bind", persistent: true, passenger: passId }, [ch.port2]);
  });
}
let pushCheckSerial = 0;
async function checkPushEnrollment() {
  const epoch = viewEpoch, id = own?.id, credentials = pushCredentials(), serial = ++pushCheckSerial;
  if (!id) return;
  const current = () => serial === pushCheckSerial && epoch === viewEpoch && page === "rider" && own?.id === id;
  pushOn = false;
  setPushStatus(pushPrompt);
  if (!pushSupported()) {
    setPushStatus("No iPhone compatível, adicione o LobiDrive à Tela de Início para ativar os avisos. Em outros aparelhos, use um navegador compatível.");
    return;
  }
  if (Notification.permission === "denied") {
    setPushStatus("Notificações bloqueadas. Permita nos ajustes do navegador ou do aparelho.");
    return;
  }
  if (Notification.permission !== "granted") return;
  try {
    const reg = await sw();
    const sub = await reg.pushManager.getSubscription();
    if (!sub || !current()) return;
    const result = await notification("status", { ...credentials, endpoint: sub.endpoint });
    if (!current()) return;
    if (!result?.active) return;
    await bind(reg, id);
    if (!current()) return;
    pushOn = true;
    setPushStatus(pushActive);
  } catch {
    if (current()) setPushStatus("Não foi possível verificar os avisos. Toque em ativar para tentar novamente.");
  }
}
function tone() {
  if (!audio || audio.state !== "running") return;
  const osc = audio.createOscillator(),
    gain = audio.createGain();
  osc.connect(gain);
  gain.connect(audio.destination);
  osc.type = "sine";
  osc.frequency.value = 760;
  gain.gain.setValueAtTime(0.11, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.45);
  osc.start();
  osc.stop(audio.currentTime + 0.46);
}
function notifyVisual(at, allowSound) {
  if (own?.finished_at || own?.arrived_at) return;
  $("approach").hidden = false;
  const k = viewerData?.trip + "/" + own?.id;
  if (lastAlert === k) return;
  lastAlert = k;
  let seen = false;
  try {
    seen = sessionStorage.getItem("localive.alert") === k;
    sessionStorage.setItem("localive.alert", k);
  } catch {}
  if (!seen && allowSound && Math.abs(Date.now() - Date.parse(at)) < 90000) {
    tone();
    if (!pushOn) navigator.vibrate?.([200, 100, 200]);
  }
}
$("enable-push").onclick = () =>
  run($("enable-push"), async () => {
    const epoch = viewEpoch, id = own?.id;
    if (!id || (!access && !waitingTicket)) throw Error("Entre com seu código individual.");
    ++pushCheckSerial;
    const current = () => epoch === viewEpoch && page === "rider" && own?.id === id;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (Audio) { audio ||= new Audio(); void audio.resume().catch(() => {}); }
    } catch {}
    if (!pushSupported()) {
      setPushStatus("No iPhone compatível, adicione o site à Tela de Início. Use um navegador compatível para receber avisos.");
      return;
    }
    const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    if (!current()) return;
    if (permission !== "granted") {
      setPushStatus("Permita notificações nos ajustes do navegador para receber avisos com o site fechado.");
      return;
    }
    const registration = await sw();
    const { key } = await notification("key", pushCredentials());
    if (!current()) return;
    const bytes = Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
    let sub = await registration.pushManager.getSubscription();
    if (sub) {
      const existing = new Uint8Array(sub.options.applicationServerKey || []);
      if (existing.length !== bytes.length || existing.some((x, i) => x !== bytes[i])) {
        await sub.unsubscribe();
        sub = null;
      }
    }
    sub ||= await registration.pushManager.subscribe({ applicationServerKey: bytes, userVisibleOnly: true });
    if (!current()) return;
    await bind(registration, id);
    if (!current()) return;
    const result = await notification("subscribe", { ...pushCredentials(), subscription: sub.toJSON() });
    if (!current()) return;
    if (!result?.active) throw Error("O servidor não confirmou a ativação dos avisos.");
    pushOn = true;
    setPushStatus(pushActive);
  });
$("test-push").onclick = () =>
  run($("test-push"), async () => {
    const epoch = viewEpoch, id = own?.id;
    const label = $("test-push-status");
    if (!id || !pushOn || Notification.permission !== "granted") {
      label.textContent = "Ative as notificações primeiro.";
      return;
    }
    label.textContent = "Solicitando teste ao servidor…";
    try {
      const reg = await sw(), sub = await reg.pushManager.getSubscription();
      if (!sub) throw Error("Ative as notificações novamente neste aparelho.");
      await bind(reg, id, true);
      if (epoch !== viewEpoch || own?.id !== id) return;
      const result = await testNotification({ ...pushCredentials(), endpoint: sub.endpoint });
      if (epoch !== viewEpoch || own?.id !== id) return;
      if (!result?.scheduled) throw Error("O servidor não confirmou o teste.");
      label.textContent = "Teste agendado! Bloqueie a tela ou feche o site agora. O envio ocorre em cerca de 5 segundos.";
    } catch (error) {
      if (epoch === viewEpoch && own?.id === id) label.textContent = error.message;
    }
  });
$("disable-push").onclick = () =>
  run($("disable-push"), async () => {
    const epoch = viewEpoch, id = own?.id;
    if (!id) return;
    if (!await modal("Desativar avisos neste aparelho?", b => el("p", "Você deixará de receber avisos de chegada nas próximas viagens.", b), "Desativar")) return;
    if (epoch !== viewEpoch || own?.id !== id) return;
    ++pushCheckSerial;
    const reg = await sw(), sub = await reg.pushManager.getSubscription();
    if (sub) {
      await notification("disable", { ...pushCredentials(), endpoint: sub.endpoint });
      await sub.unsubscribe().catch(() => {});
    }
    reg.active?.postMessage({ type: "unbind" });
    if (epoch !== viewEpoch || own?.id !== id) return;
    pushOn = false;
    setPushStatus("Avisos desativados neste aparelho. Você pode ativá-los novamente quando quiser.");
  });
navigator.serviceWorker?.addEventListener("message", (e) => {
  if (
    e.data?.type === "approach" &&
    e.data.trip === viewerData?.trip &&
    e.data.passenger === own?.id
  )
    notifyVisual(new Date().toISOString(), true);
});
function applyView(data, networkMs = 0) {
  viewerData = data;
  own = data.stop;
  const p = data.location;
  const age = p
    ? Math.max(0, Date.parse(data.server_now) - Date.parse(p.updated_at)) +
      networkMs
    : Infinity;
  if (!p || age > 15000) clearGPS("Sem posição recente da van.");
  else {
    gps = p;
    gpsTime = Date.now() - age;
    lastTimestamp = p.updated_at;
    gpsNote = "";
    setFix(p);
  }
  renderRider();
  telemetry();
  if (gps) ensureRiderRoute();
}
function setRiderRoadStatus(note) {
  const label = $("rider-road-status");
  if (label) label.textContent = note;
}
function clearRiderRoute(note = "") {
  riderRouteEpoch++;
  riderRoute = null;
  riderRouteTask = null;
  riderRouteRetry = 0;
  if (page === "rider") setLine(null);
  setRiderRoadStatus(note);
}
async function ensureRiderRoute() {
  if (page !== "rider" || !gps || !own || !access || !navigator.onLine) return;
  if (own.finished_at) {
    clearRiderRoute("Seu ponto de embarque já foi visitado.");
    return;
  }
  if (![...coords(gps), ...coords(own)].every(Number.isFinite)) {
    clearRiderRoute("Coordenadas do embarque indisponíveis.");
    return;
  }
  const now = Date.now();
  const current = routeReadout(riderRoute, gps, [own]);
  if (current && now - riderRoute.created < 25000) return;
  if (riderRouteTask || now < riderRouteRetry) return;
  if (!current && riderRoute) {
    riderRoute = null;
    setLine(null);
  }
  const epoch = riderRouteEpoch, origin = coords(gps), target = own.id;
  const task = roads("route", { points: [origin, coords(own)] });
  riderRouteTask = task;
  riderRouteRetry = now + 10000;
  if (!riderRoute) setRiderRoadStatus("Calculando o trajeto pelas ruas…");
  try {
    const legs = await task;
    if (epoch !== riderRouteEpoch || page !== "rider" || own?.id !== target || own.finished_at || !gps || Date.now() - gpsTime > 15000) return;
    const first = legs[0];
    if (!first?.coordinates || first.coordinates.length < 2) throw Error("Trajeto indisponível.");
    const candidate = { target, first, legs, progress: 0, created: Date.now() };
    if (!routeReadout(candidate, gps, [own])) {
      riderRouteRetry = Date.now() + 3000;
      return;
    }
    riderRoute = candidate;
    setLine(first.coordinates, !riderRouteFramed);
    riderRouteFramed = true;
    renderRider();
  } catch {
    if (epoch === riderRouteEpoch) {
      riderRoute = null;
      setLine(null);
      riderRouteRetry = Date.now() + 30000;
      setRiderRoadStatus("Trajeto pelas ruas indisponível. A posição da van continua no mapa.");
    }
  } finally {
    if (riderRouteTask === task) riderRouteTask = null;
  }
}
function renderRider() {
  if (!own || !viewerData) return;
  $("rider-name").textContent = own.name;
  const tripState = viewerData.started_at ? "Rota iniciada" : "Aguardando o início da rota";
  if ($("rider-trip-state").textContent !== tripState)
    $("rider-trip-state").textContent = tripState;
  const order = Number(own.pickup_order);
  $("rider-order").textContent = Number.isInteger(order) && order > 0 ? order + "º" : "—";
  $("rider-trip-details").hidden = !viewerData.started_at;
  if (!viewerData.started_at) {
    $("rider-eta").textContent = "Após o início";
    return;
  }
  $("rider-before").textContent = own.finished_at
    ? "0"
    : String(viewerData.before);
  $("rider-state").textContent = own.finished_at
    ? stateName(own)
    : own.arrived_at
      ? "A van está no seu ponto"
      : viewerData.before
        ? "A van está buscando outros passageiros"
        : "Você é o próximo embarque";
  const preview = gps && !own.finished_at && riderRoute ? routeReadout(riderRoute, gps, [own])?.stops[own.id] : null;
  const actual = gps && !own.finished_at ? viewerData.metric : null;
  const m = actual || (!viewerData.before ? preview : null);
  if (own.finished_at) clearRiderRoute("Seu ponto de embarque já foi visitado.");
  else if (preview) setRiderRoadStatus(viewerData.before
    ? "Linha roxa: caminho direto estimado até você. A van ainda fará outras paradas."
    : "Linha roxa: trajeto estimado pelas ruas, sem trânsito ao vivo.");
  $("rider-distance-label").textContent = m ? "Pelas ruas" : "Distância direta";
  $("rider-distance").textContent = formatDist(
    m?.m ??
      (gps && !own.finished_at ? metres(coords(gps), coords(own)) : undefined),
  );
  $("rider-eta").textContent = own.finished_at
    ? stateName(own)
    : own.arrived_at
      ? "No seu ponto"
      : m && Number.isFinite(m.s)
        ? eta(m.s)
        : !navigator.onLine
          ? "Sem conexão"
          : gps ? "Calculando…" : "Aguardando localização";
  if (own.notified_at && !own.finished_at && !own.arrived_at) notifyVisual(own.notified_at, true);
  else $("approach").hidden = true;
}
function schedulePoll(ms) {
  clearTimeout(viewerTimer);
  viewerTimer = setTimeout(poll, ms);
}
async function poll() {
  const epoch = viewEpoch,
    a = access,
    ticket = waitingTicket;
  if ((!a && !ticket) || page !== "rider") return;
  try {
    const start = performance.now(),
      data = ticket ? await passengerWaiting(ticket) : await passenger("view", a);
    if (viewEpoch !== epoch) return;
    if (ticket) {
      if (data.status === "waiting") showWaitingPassenger(data);
      else if (data.status === "ok") return await openPassenger(data.access, epoch, data.view, start);
      else throw Error("Viagem encerrada ou acesso expirado.");
    } else applyView(data, performance.now() - start);
    msg("");
  } catch (e) {
    if (epoch !== viewEpoch) return;
    clearGPS("Sincronização interrompida.");
    renderRider();
    msg(e.message);
    if (e.message.includes("encerrada") || e.message.includes("corresponde")) {
      resetViewer();
      forgetPickupAccess();
      setPins([]);
      clearGPS("");
      change("join");
      $("invite").value = "";
      history.replaceState(null, "", appURL);
      msg(
        shortCodes
          ? "Viagem encerrada ou acesso expirado. Use o mesmo código para entrar novamente."
          : "Viagem encerrada ou acesso expirado. Confira seu convite com o motorista.",
      );
      return;
    }
  } finally {
    if (epoch === viewEpoch && page === "rider")
      schedulePoll(document.hidden ? 6000 : waitingTicket ? 3500 : 1700);
  }
}
window.addEventListener("offline", () => {
  pendingFix = null;
  if (open) {
    if (page === "route") telemetry();
    return;
  }
  clearGPS("Sem internet.");
  resetLine();
  if (page === "rider") renderRider();
  if (page === "route") renderRoute();
});
window.addEventListener("online", () => {
  if (page === "route" && !trip && preview?.state === "error") { preview = null; renderRoute(); }
  if (access || waitingTicket) schedulePoll(0);
  if (open) {
    pendingFix = null;
    lastReading = 0;
    if (page === "route") telemetry();
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    requestWake();
    if (access || waitingTicket) schedulePoll(0);
    telemetry();
    resize();
  }
});
window.addEventListener("pagehide", () => {
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
setInterval(() => {
  if (open && !requestingFix && Date.now() - lastReading >= 1900) {
    const epoch = trackEpoch;
    requestingFix = true;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        requestingFix = false;
        if (open && epoch === trackEpoch) acceptPosition(p);
      },
      () => {
        requestingFix = false;
      },
      geoOpts,
    );
  }
  if (page === "rider" || page === "route") telemetry();
  if (page === "route" && open && gps && Date.now() - gpsTime > 5000)
    renderRoute();
  if (open && gps && routeStops().length && !plan && Date.now() >= routeRetry)
    ensureRoute(gps);
}, 1000);
$("dialog").querySelector("[value=cancel]").formNoValidate = true;
initMap();
const initial = new URLSearchParams(location.hash.slice(1));
if (initial.has("van") || initial.has("pickup") || initial.has("id"))
  run($("invite-submit"), () => loadInvite(location.href));
else if (signed()) run(null, enter);
else change("home");
detectPickupCodes();
if (!signed() && !location.hash) {
  const saved = restoredPickupAccess();
  const ticket = restoredWaitingTicket();
  if (saved || ticket) run(null, async () => {
    await detectPickupCodes();
    if (!shortCodes || page !== "home") return;
    resetViewer();
    change("join");
    const epoch = viewEpoch;
    try {
      if (ticket && pretripCodes) {
        const data = await passengerWaiting(ticket);
        if (epoch !== viewEpoch) return;
        if (data.status === "waiting") {
          showWaitingPassenger(data);
          schedulePoll(1700);
        } else if (data.status === "ok") await openPassenger(data.access, epoch, data.view);
        else throw Error("Viagem encerrada ou acesso expirado.");
      } else if (saved) await openPassenger(saved, epoch);
    } catch (error) {
      if (epoch !== viewEpoch) return;
      forgetPickupAccess();
      if (error.message.includes("encerrada") || error.message.includes("corresponde"))
        throw Error("O acesso expirou. Digite o código da viagem atual.");
      throw error;
    }
  });
}
