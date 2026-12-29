// Capture timestamps describe the camera's wall clock. Use UTC arithmetic
// on the civil fields only, preserving sub-seconds and the original zone.
export function shiftCapture(value, seconds = 0) {
  if (!value || !Number.isSafeInteger(seconds)) return null;
  const iso = value.replace(/^(\d{4}):(\d\d):(\d\d) /, '$1-$2-$3T');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?$/.test(iso)) return null;
  const clock = iso.slice(0, 19);
  const date = new Date(clock + 'Z');
  if (!Number.isFinite(date.getTime()) || !date.toISOString().startsWith(clock)) return null;
  date.setUTCSeconds(date.getUTCSeconds() + seconds);
  if (!(date.getUTCFullYear() >= 0 && date.getUTCFullYear() <= 9999)) return null;
  return date.toISOString().slice(0, 19) + iso.slice(19);
}
