const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function round2(value) {
  const num = Number(value);
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function parseDateUTC(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatDateUTC(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateStr, days) {
  const dt = parseDateUTC(dateStr);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatDateUTC(dt);
}

export function diffDays(fromStr, toStr) {
  return Math.round((parseDateUTC(toStr).getTime() - parseDateUTC(fromStr).getTime()) / MS_PER_DAY);
}

export function getStayDates(checkIn, checkOut) {
  const nights = diffDays(checkIn, checkOut);
  const dates = [];
  for (let i = 0; i < nights; i += 1) {
    dates.push(addDays(checkIn, i));
  }
  return dates;
}

export function getHotelLocalDate(timezone = 'Asia/Kolkata', now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

// Computes the UTC instant corresponding to a wall-clock date/time in the given IANA timezone.
export function zonedDateTimeToUTC(dateStr, timeStr = '14:00:00', timezone = 'Asia/Kolkata') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh = 0, mm = 0, ss = 0] = timeStr.split(':').map(Number);
  const guessUtc = Date.UTC(y, m - 1, d, hh, mm, ss);

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(guessUtc));

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  const tzAsUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    hour,
    Number(map.minute),
    Number(map.second)
  );
  const offsetMs = tzAsUtc - guessUtc;
  return new Date(guessUtc - offsetMs);
}
