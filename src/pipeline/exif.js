/**
 * EXIF extraction (capture time, GPS, camera) with exifr, plus a haversine helper.
 * Never throws on bad/missing metadata: absent fields come back as null.
 */
import exifr from 'exifr';

const PICK = [
  'DateTimeOriginal',
  'CreateDate',
  'DateTimeDigitized',
  'DateTime',
  'ModifyDate',
  'OffsetTimeOriginal',
  'OffsetTime',
  'Make',
  'Model',
  'GPSLatitude',
  'GPSLatitudeRef',
  'GPSLongitude',
  'GPSLongitudeRef',
];

const EXIF_DATE = /^(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/;
const OFFSET = /^([+-])(\d{2}):?(\d{2})$/;

/**
 * EXIF datetimes have no zone. We read them raw and interpret them in the stored offset
 * (OffsetTimeOriginal) when present, otherwise as UTC, so results don't depend on the
 * server's TZ. Returns ISO string or null.
 */
export function parseExifDate(raw, offset) {
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.toISOString() : null;
  if (typeof raw !== 'string') return null;
  const m = EXIF_DATE.exec(raw.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac] = m;
  if (y === '0000') return null; // cameras write 0000:00:00 00:00:00 when the clock is unset
  let ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, frac ? Math.round(Number(`0.${frac}`) * 1000) : 0);
  if (!Number.isFinite(ms)) return null;
  const o = typeof offset === 'string' ? OFFSET.exec(offset.trim()) : null;
  if (o) {
    const sign = o[1] === '-' ? -1 : 1;
    ms -= sign * (Number(o[2]) * 60 + Number(o[3])) * 60 * 1000;
  }
  const date = new Date(ms);
  // Reject impossible dates that Date.UTC silently rolls over (e.g. month 13).
  if (date.getUTCFullYear() < 1990 || date.getUTCFullYear() > 2100) return null;
  return date.toISOString();
}

function dmsToDecimal(value, ref) {
  let deg;
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const [d = 0, m = 0, s = 0] = Array.from(value, Number);
    deg = d + m / 60 + s / 3600;
  } else if (typeof value === 'number') {
    deg = value;
  } else {
    return null;
  }
  if (!Number.isFinite(deg)) return null;
  if (ref === 'S' || ref === 'W') deg = -Math.abs(deg);
  return deg;
}

function toGps(tags) {
  let lat = typeof tags.latitude === 'number' ? tags.latitude : dmsToDecimal(tags.GPSLatitude, tags.GPSLatitudeRef);
  let lon = typeof tags.longitude === 'number' ? tags.longitude : dmsToDecimal(tags.GPSLongitude, tags.GPSLongitudeRef);
  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  // 0,0 is what many apps write when location is denied.
  if (lat === 0 && lon === 0) return null;
  return { lat: Math.round(lat * 1e7) / 1e7, lon: Math.round(lon * 1e7) / 1e7 };
}

const cleanStr = (v) => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\0/g, '').trim();
  return s || null;
};

/**
 * @param {Buffer} buffer image bytes (JPEG, HEIC, PNG, WebP, TIFF)
 * @returns {Promise<{capturedAt:string|null, capturedAtZoned:boolean, gps:{lat:number,lon:number}|null, make:string|null, model:string|null}>}
 */
export async function readExif(buffer) {
  const empty = { capturedAt: null, capturedAtZoned: false, gps: null, make: null, model: null };
  if (!buffer || !buffer.length) return empty;
  let tags;
  try {
    tags = await exifr.parse(buffer, {
      tiff: true,
      exif: true,
      gps: true,
      ifd1: false,
      xmp: false,
      icc: false,
      iptc: false,
      jfif: false,
      ihdr: false,
      pick: PICK,
      reviveValues: false, // keep raw date strings; we apply the zone ourselves
      translateValues: false,
    });
  } catch {
    return empty;
  }
  if (!tags || typeof tags !== 'object') return empty;
  const offset = tags.OffsetTimeOriginal ?? tags.OffsetTime;
  const capturedAt =
    parseExifDate(tags.DateTimeOriginal, offset) ?? parseExifDate(tags.CreateDate ?? tags.DateTimeDigitized, offset) ?? null;
  return {
    capturedAt,
    // true when the camera recorded its UTC offset, i.e. capturedAt is an exact instant. Without it
    // capturedAt is the camera's wall clock read as UTC and may be off by up to ±14 h.
    capturedAtZoned: Boolean(capturedAt && typeof offset === 'string' && OFFSET.test(offset.trim())),
    gps: toGps(tags),
    make: cleanStr(tags.Make),
    model: cleanStr(tags.Model),
  };
}

const EARTH_RADIUS_M = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

/** Great-circle distance in metres between {lat, lon} points (haversine). NaN if either is missing. */
export function distanceMeters(a, b) {
  if (!a || !b) return NaN;
  const lat1 = Number(a.lat), lon1 = Number(a.lon), lat2 = Number(b.lat), lon2 = Number(b.lon);
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return NaN;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}
