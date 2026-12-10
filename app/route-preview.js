// Pre-trip estimates never depend on the driver's GPS or create a trip.
export function previewPoints(passengers, destination) {
  if (!passengers.length) return [];
  return destination ? [...passengers, destination] : [...passengers];
}
export function previewTotals(legs, stopCount, boarding, hasDestination) {
  if (stopCount < 2 || !Array.isArray(legs) || legs.length !== stopCount - 1 ||
      legs.some(leg => !Array.isArray(leg.coordinates) || leg.coordinates.length < 2 ||
        !Number.isFinite(leg.distance) || leg.distance < 0 ||
        !Number.isFinite(leg.duration) || leg.duration < 0)) return null;
  const driving = legs.reduce((sum, leg) => sum + leg.duration, 0);
  const distance = legs.reduce((sum, leg) => sum + leg.distance, 0);
  const boardings = hasDestination ? stopCount - 1 : Math.max(0, stopCount - 1);
  const waiting = Number.isFinite(boarding) && boarding >= 0 ? boardings * boarding : null;
  return { distance, driving, waiting, duration: driving + (waiting ?? 0) };
}
