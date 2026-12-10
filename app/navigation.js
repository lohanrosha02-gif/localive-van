import { angleDifference, bearing, metres, project } from "./roads.js?v=20261209-nav";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const coords = (fix) => [fix.longitude, fix.latitude];
const fixTime = (fix) => Date.parse(fix?.at || fix?.updated_at);

export function prepareLeg(leg) {
  let distance = 0, duration = 0;
  const useTimings = leg.segmentSeconds?.length === leg.coordinates.length - 1;
  const segments = leg.coordinates.slice(1).map((end, index) => {
    const start = leg.coordinates[index];
    const length = metres(start, end);
    const seconds = useTimings ? leg.segmentSeconds[index]
      : leg.distance > 0 ? leg.duration * length / leg.distance : 0;
    const segment = { start, end, length, seconds, at: distance, elapsed: duration, direction: bearing(start, end) };
    distance += length;
    duration += seconds;
    return segment;
  });
  return { segments, distance, duration };
}

export function locateOnLeg(leg, fix, previous = null, prepared = prepareLeg(leg)) {
  const secs = (fixTime(fix) - previous?.time) / 1000;
  const continuous = secs > 0 && secs <= 15;
  const moving = fix.speed >= 2.5 && Number.isFinite(fix.heading);
  const candidates = [];
  for (const segment of prepared.segments) {
    if (!segment.length) continue;
    const point = project(coords(fix), segment.start, segment.end);
    if (point.d > 65) continue;
    const position = segment.at + point.u * segment.length;
    const change = position - (previous?.position ?? 0);
    if (continuous && (change < -35 || change > 28 + secs * 42)) continue;
    const turn = moving ? Math.abs(angleDifference(fix.heading, segment.direction)) : 0;
    const score = point.d + (turn > 30 ? (turn - 30) * .28 : 0)
      + (continuous && change < 0 ? -change * .45 : 0);
    candidates.push({ ...point, position, turn, score, segment });
  }
  candidates.sort((a, b) => a.score - b.score);
  const best = candidates[0];
  if (!best) {
    if (!prepared.distance && metres(coords(fix), leg.coordinates[0]) <= 65)
      return { position: 0, time: fixTime(fix), remaining: 0, seconds: 0, modelSpeed: 0, guidable: true, snapped: null };
    return null;
  }
  if (moving && fix.accuracy <= 12 && best.turn > 105 && best.d > 10) return null;
  const competing = candidates.find((item) => Math.abs(item.position - best.position) > 32);
  const limit = Math.min(18, Math.max(5, (fix.accuracy || 0) * .9 + 2));
  const reliable = fix.accuracy > 0 && fix.accuracy <= 18 && best.d <= limit &&
    (!moving || best.turn <= 60) && (!competing || competing.score >= best.score + 6);
  return {
    position: best.position,
    time: fixTime(fix),
    remaining: clamp(prepared.distance - best.position, 0, leg.distance),
    seconds: clamp(prepared.duration - best.segment.elapsed - best.u * best.segment.seconds, 0, leg.duration),
    modelSpeed: best.segment.seconds ? best.segment.length / best.segment.seconds : 0,
    guidable: best.d <= 32 && (!moving || best.turn <= 90) &&
      (!competing || competing.score > best.score + 3),
    snapped: reliable ? best.xy : null,
  };
}

export function trackLeg(plan, fix) {
  if (!plan || !fix) return null;
  plan.prepared ??= prepareLeg(plan.first);
  plan.observedAt = fixTime(fix);
  plan.match = locateOnLeg(plan.first, fix, plan.match, plan.prepared);
  return plan.match;
}

export function mappedFix(fix, match) {
  if (!fix || !match?.snapped) return fix;
  return {
    ...fix,
    longitude: match.snapped[0],
    latitude: match.snapped[1],
    raw: [fix.longitude, fix.latitude],
  };
}

export function collectPace(previous, fix, match) {
  if (!match?.snapped || !(match.modelSpeed > 0) || !(fix.speed >= 2 && fix.speed <= 45))
    return previous;
  const at = fixTime(fix);
  if (!Number.isFinite(at) || at <= previous?.at) return previous;
  const elapsed = previous ? (at - previous.at) / 1000 : Infinity;
  const sample = clamp(match.modelSpeed / fix.speed, .55, 2.2);
  if (elapsed > 45) return { ratio: sample, at, seconds: 1 };
  const weight = 1 - Math.exp(-elapsed / 12);
  return {
    ratio: previous.ratio * (1 - weight) + sample * weight,
    at,
    seconds: Math.min(45, previous.seconds + elapsed),
  };
}

export function paceFactor(pace, now) {
  if (!pace) return 1;
  const age = Math.max(0, (now - pace.at) / 1000);
  return 1 + (pace.ratio - 1) * Math.min(1, pace.seconds / 15) * clamp(1 - (age - 15) / 60, 0, 1);
}

export function averageBoarding(stops) {
  const recent = stops
    .filter((stop) => stop.arrived_at && stop.finished_at && stop.state !== "absent")
    .map((stop) => ({
      at: Date.parse(stop.finished_at),
      seconds: stop.wait_s == null
        ? (Date.parse(stop.finished_at) - Date.parse(stop.arrived_at)) / 1000
        : Number(stop.wait_s),
    }))
    .filter(({ at, seconds }) => Number.isFinite(at) && seconds >= 0 && seconds <= 600)
    .sort((a, b) => b.at - a.at)
    .slice(0, 25);
  return recent.length ? recent.reduce((sum, stop) => sum + stop.seconds, 0) / recent.length : null;
}

export function nextManeuver(plan, match) {
  if (!match) return null;
  const step = plan.first.turns?.find((turn) => turn.at >= match.position - 8);
  if (step) return { ...step, distance: Math.max(0, step.at - match.position) };
  return { kind: "arrive", street: "", distance: match.remaining };
}

export function maneuverText(step) {
  if (!step) return "Aguardando trajeto pelas ruas";
  const text = {
    right: "Vire à direita",
    left: "Vire à esquerda",
    uturn: "Faça o retorno",
    roundabout: "Entre na rotatória",
    exit: "Saia da rotatória",
    arrive: "Siga até o próximo ponto",
  }[step.kind];
  return step.street ? text + " · " + step.street : text;
}
