// Destination is a driver-owned navigation preference, not a passenger.
export function normalizeDestination(value) {
  if (!value || typeof value.address !== "string") return null;
  const address = value.address.trim();
  const { latitude, longitude } = value;
  if (!address || address.length > 240 || !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return {id:"final-destination",name:"Destino final",address,latitude,longitude,isDestination:true};
}
export function navigationStops(stops, destination) {
  return destination ? [...stops, destination] : [...stops];
}
