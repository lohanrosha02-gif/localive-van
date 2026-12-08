const normalize = (degrees) => ((degrees % 360) + 360) % 360;

export function compassHeading(event, screenAngle = 0) {
  const { webkitCompassHeading, webkitCompassAccuracy, absolute, alpha } =
    event;
  if (Number.isFinite(webkitCompassHeading) && webkitCompassHeading >= 0) {
    if (!(webkitCompassAccuracy >= 0 && webkitCompassAccuracy <= 35))
      return null;
    return normalize(webkitCompassHeading + screenAngle);
  }
  if (
    (absolute === true || event.type === "deviceorientationabsolute") &&
    Number.isFinite(alpha)
  )
    return normalize(360 - alpha + screenAngle);
  return null;
}

export function navigationHeading(fix, compass) {
  if (fix?.speed >= 2 && Number.isFinite(fix.heading)) return fix.heading;
  return Number.isFinite(compass) ? compass : null;
}

export function headingDifference(a, b) {
  return Math.abs(normalize(a - b + 180) - 180);
}
