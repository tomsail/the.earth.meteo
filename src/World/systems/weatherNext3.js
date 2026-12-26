import * as THREE from 'three';
import { IcechunkStore } from 'icechunk-js';
import * as zarr from 'zarrita';
import { HOUR_MS } from './cmemsRaster.js';
import { isMobileDevice } from './deviceTier.js';

const STAC_COLLECTION_URL =
  'https://stac.dynamical.org/google-weathernext3-forecast-15-day-0-1-degree-virtual/collection.json';
const FALLBACK_REPO_URL =
  'https://google-weathernext3.r2.dynamical.org/google-weathernext3-forecast-15-day-0-1-degree-virtual/v0.2.0.icechunk';
const OPEN_METEO_WN3_URL = 'https://ensemble-api.open-meteo.com/v1/ensemble';

const WIND_MIN_MPS = -25;
const WIND_MAX_MPS = 25;
const MAX_LEAD_HOURS = 360;
const STAT_MEAN_IDX = 0;

let storePromise = null;
let capsPromise = null;
const arrayCache = new Map();

async function resolveRepoUrl() {
  try {
    const res = await fetch(STAC_COLLECTION_URL);
    if (res.ok) {
      const col = await res.json();
      const href = col?.assets?.['icechunk-https']?.href || col?.assets?.icechunk?.href;
      if (href && /^https?:\/\//i.test(href)) return href.replace(/\/$/, '');
    }
  } catch {
    // Fall back to known R2 Icechunk URL
  }
  return FALLBACK_REPO_URL;
}

async function getStore() {
  if (!storePromise) {
    storePromise = (async () => {
      const repoUrl = await resolveRepoUrl();
      return IcechunkStore.open(repoUrl);
    })().catch(err => {
      storePromise = null;
      throw err;
    });
  }
  return storePromise;
}

async function getArray(name) {
  if (arrayCache.has(name)) return arrayCache.get(name);
  const store = await getStore();
  const arr = await zarr.open(store.resolve(`/${name}`), { kind: 'array' });
  arrayCache.set(name, arr);
  return arr;
}

function hasFiniteSample(arr) {
  if (!arr || !arr.length) return false;
  const step = Math.max(1, Math.floor(arr.length / 96));
  for (let i = 0; i < arr.length; i += step) {
    if (Number.isFinite(arr[i])) return true;
  }
  return false;
}

async function probeChunkPopulated(store, varName, initIdx, leadIdx = 0) {
  try {
    const res = await store.getRange(
      `/${varName}/c/${initIdx}/${STAT_MEAN_IDX}/${leadIdx}/0/0`,
      { offset: 0, length: 4 },
    );
    return Boolean(res && res.byteLength > 0);
  } catch {
    return false;
  }
}

export async function fetchWeatherNext3Capabilities() {
  if (capsPromise) return capsPromise;

  capsPromise = (async () => {
    const store = await getStore();
    const [initArr, expArr] = await Promise.all([
      getArray('init_time'),
      getArray('expected_forecast_length').catch(() => null),
    ]);
    const [initChunk, expChunk] = await Promise.all([
      zarr.get(initArr),
      expArr ? zarr.get(expArr) : Promise.resolve(null),
    ]);

    let n = initChunk.data.length;
    // Dynamical.org pre-allocates upcoming 6-hourly init slots before chunks finish ingesting.
    // Trim any trailing empty init slots (0 ms manifest lookup, 4-byte probe on first populated run).
    let populatedEnd = n;
    for (let idx = n - 1; idx >= Math.max(0, n - 8); idx--) {
      if (await probeChunkPopulated(store, 'wind_u_10m', idx, 0)) {
        populatedEnd = idx + 1;
        break;
      }
    }
    n = populatedEnd;

    const initTimesMs = new Float64Array(n);
    const expectedHours = new Float32Array(n);
    let maxMs = -Infinity;
    let latestInitMs = -Infinity;

    for (let i = 0; i < n; i++) {
      const ms = Number(initChunk.data[i]) * 1000;
      initTimesMs[i] = ms;
      const expH = expChunk
        ? Math.min(MAX_LEAD_HOURS, Math.max(1, Math.round(Number(expChunk.data[i]) / 3600)))
        : MAX_LEAD_HOURS;
      expectedHours[i] = Number.isFinite(expH) ? expH : MAX_LEAD_HOURS;
      const endMs = ms + expectedHours[i] * HOUR_MS;
      if (endMs > maxMs) maxMs = endMs;
      if (ms > latestInitMs) latestInitMs = ms;
    }

    const minMs = n > 0 ? initTimesMs[0] + HOUR_MS : NaN;
    return {
      minMs,
      maxMs,
      latestInitMs,
      initTimesMs,
      expectedHours,
    };
  })().catch(err => {
    capsPromise = null;
    throw err;
  });

  return capsPromise;
}

export function resolveWeatherNext3Slots(timeMs, caps, maxCandidates = 6) {
  if (!caps || !caps.initTimesMs || !caps.initTimesMs.length || !Number.isFinite(timeMs)) {
    return [];
  }
  const { initTimesMs, expectedHours } = caps;
  const n = initTimesMs.length;
  // Find latest init_time <= timeMs - 1h so lead_time >= 1h
  const targetInitMax = timeMs - HOUR_MS;

  let lo = 0;
  let hi = n - 1;
  if (initTimesMs[0] > targetInitMax) return [];

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (initTimesMs[mid] <= targetInitMax) lo = mid;
    else hi = mid - 1;
  }

  const out = [];
  for (let idx = lo; idx >= Math.max(0, lo - 12) && out.length < maxCandidates; idx--) {
    const initMs = initTimesMs[idx];
    const leadHours = Math.round((timeMs - initMs) / HOUR_MS);
    const maxH = expectedHours[idx] || MAX_LEAD_HOURS;
    if (leadHours >= 1 && leadHours <= maxH) {
      out.push({
        initIdx: idx,
        initMs,
        leadIdx: leadHours - 1,
        leadHours,
        validMs: initMs + leadHours * HOUR_MS,
      });
    }
  }
  return out;
}

export function resolveWeatherNext3Slot(timeMs, caps) {
  const slots = resolveWeatherNext3Slots(timeMs, caps, 1);
  return slots.length ? slots[0] : null;
}

function encodeWindByte(mps) {
  if (!Number.isFinite(mps)) return 128;
  const t = (mps - WIND_MIN_MPS) / (WIND_MAX_MPS - WIND_MIN_MPS);
  return Math.max(0, Math.min(255, Math.round(t * 255)));
}

function buildWn3WindTexture(uSlice, vSlice, mobile) {
  const srcH = uSlice.shape[0]; // 1801 (lat -90..+90)
  const srcW = uSlice.shape[1]; // 3600 (lon 0..359.9)
  const uData = uSlice.data;
  const vData = vSlice.data;

  const width = mobile ? 720 : 1440;
  const height = mobile ? 360 : 720;
  const rgba = new Uint8Array(width * height * 4);

  // Remap lon [0..360) -> [-180..+180) so u=0 is -180° and u=0.5 is 0° Prime Meridian.
  // Keep flipY=false since WeatherNext 3 y-axis already runs ascending from -90° (v=0) to +90° (v=1).
  const xMap = new Int32Array(width);
  for (let ox = 0; ox < width; ox++) {
    const uFrac = ((ox + 0.5) / width + 0.5) % 1.0;
    xMap[ox] = Math.min(srcW - 1, Math.floor(uFrac * srcW));
  }

  for (let oy = 0; oy < height; oy++) {
    const sy = Math.min(srcH - 1, Math.round((oy / (height - 1)) * (srcH - 1)));
    const srcRow = sy * srcW;
    const dstRow = oy * width;
    for (let ox = 0; ox < width; ox++) {
      const sIdx = srcRow + xMap[ox];
      const dIdx = (dstRow + ox) * 4;
      rgba[dIdx] = encodeWindByte(uData[sIdx]);
      rgba[dIdx + 1] = encodeWindByte(vData[sIdx]);
      rgba[dIdx + 2] = 128;
      rgba[dIdx + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(
    rgba,
    width,
    height,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  texture.flipY = false;
  texture.premultiplyAlpha = false;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  return { texture, width, height };
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// Separable 1-2-1 smoothing pass with horizontal periodic wrap for natural fluffy cloud skirts
function blurPeriodicFloat(src, width, height, passes = 2) {
  let cur = src;
  let tmp = new Float32Array(width * height);
  for (let p = 0; p < passes; p++) {
    // Horizontal pass (periodic longitude wrap)
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xm = x === 0 ? width - 1 : x - 1;
        const xp = x === width - 1 ? 0 : x + 1;
        tmp[row + x] = cur[row + xm] * 0.25 + cur[row + x] * 0.5 + cur[row + xp] * 0.25;
      }
    }
    // Vertical pass (clamped at poles)
    const dst = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      const ym = Math.max(0, y - 1) * width;
      const y0 = y * width;
      const yp = Math.min(height - 1, y + 1) * width;
      for (let x = 0; x < width; x++) {
        dst[y0 + x] = tmp[ym + x] * 0.25 + tmp[y0 + x] * 0.5 + tmp[yp + x] * 0.25;
      }
    }
    cur = dst;
  }
  return cur;
}

function buildWn3PrecipCloudTexture(precipSlice, mobile) {
  const srcH = precipSlice.shape[0]; // 1801 (lat -90..+90)
  const srcW = precipSlice.shape[1]; // 3600 (lon 0..359.9)
  const pData = precipSlice.data;

  const width = mobile ? 900 : 1800;
  const height = mobile ? 450 : 900;
  const xMap = new Int32Array(width);
  for (let ox = 0; ox < width; ox++) {
    const uFrac = ((ox + 0.5) / width + 0.5) % 1.0;
    xMap[ox] = Math.min(srcW - 1, Math.floor(uFrac * srcW));
  }

  const rawCloud = new Float32Array(width * height);
  const rainNorm = new Float32Array(width * height);
  const logCloudDenom = Math.log1p(14.0 * 3.0);
  const logRainDenom = Math.log1p(22.0 * 1.4);

  for (let oy = 0; oy < height; oy++) {
    const sy = Math.min(srcH - 1, Math.round((oy / (height - 1)) * (srcH - 1)));
    const srcRow = sy * srcW;
    const dstRow = oy * width;
    for (let ox = 0; ox < width; ox++) {
      const raw = pData[srcRow + xMap[ox]];
      const mmh = Number.isFinite(raw) && raw > 0 ? raw * 3600.0 : 0.0;
      const idx = dstRow + ox;
      if (mmh > 0.012) {
        // Cloud proxy density: starts around 0.015 mm/h (clear dry sky), thickens through frontal rain
        const gate = smoothstep(0.012, 0.09, mmh);
        rawCloud[idx] = gate * Math.min(1, Math.log1p(mmh * 3.0) / logCloudDenom);
        // Sharp heavy-rain intensity channel (for subtle convective cyan-blue/violet rain core tint)
        rainNorm[idx] =
          smoothstep(0.18, 0.75, mmh) * Math.min(1, Math.log1p(mmh * 1.4) / logRainDenom);
      }
    }
  }

  // Create a soft billowing outer cloud skirt around sharp storm cores so fronts look like real orbital clouds
  const skirt = blurPeriodicFloat(rawCloud, width, height, mobile ? 2 : 3);
  const rgba = new Uint8Array(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    const d = Math.min(1, Math.max(rawCloud[i], skirt[i] * 0.92));
    const r = rainNorm[i];
    const s = skirt[i];
    const o = i * 4;
    rgba[o] = Math.round(d * 255); // R: orbital storm cloud density
    rgba[o + 1] = Math.round(r * 255); // G: intense precipitation core factor
    rgba[o + 2] = Math.round(s * 255); // B: soft cloud shadow / skirt
    rgba[o + 3] = 255;
  }

  const texture = new THREE.DataTexture(
    rgba,
    width,
    height,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  texture.flipY = false;
  texture.premultiplyAlpha = false;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  return { texture, width, height };
}

export async function loadWeatherNext3WindRaster({ timeMs, caps = null, signal = null } = {}) {
  const resolvedCaps = caps || (await fetchWeatherNext3Capabilities());
  const candidates = resolveWeatherNext3Slots(timeMs, resolvedCaps, 6);
  if (!candidates.length) throw new Error('Requested timestamp is outside WeatherNext 3 coverage');

  const [uArr, vArr] = await Promise.all([getArray('wind_u_10m'), getArray('wind_v_10m')]);
  const opts = signal ? { signal } : undefined;

  let slot = null;
  let uSlice = null;
  let vSlice = null;
  for (const cand of candidates) {
    const [u, v] = await Promise.all([
      zarr.get(uArr, [cand.initIdx, STAT_MEAN_IDX, cand.leadIdx, null, null], opts),
      zarr.get(vArr, [cand.initIdx, STAT_MEAN_IDX, cand.leadIdx, null, null], opts),
    ]);
    if (hasFiniteSample(u.data) && hasFiniteSample(v.data)) {
      slot = cand;
      uSlice = u;
      vSlice = v;
      break;
    }
  }
  if (!slot || !uSlice || !vSlice) {
    throw new Error('No populated WeatherNext 3 wind forecast available for timestamp');
  }

  const { texture, width, height } = buildWn3WindTexture(uSlice, vSlice, isMobileDevice());
  return {
    texture,
    width,
    height,
    metadata: {
      source: 'WeatherNext 3 (0.1°)',
      datasetId: 'wn3_fc',
      datasetLabel: `WeatherNext 3 FC (+${slot.leadHours}h)`,
      initMs: slot.initMs,
      leadHours: slot.leadHours,
      timeMs: slot.validMs,
      isForecast: true,
      width,
      height,
      channels: {
        r: { name: 'wind_u_10m', min: WIND_MIN_MPS, max: WIND_MAX_MPS, units: 'm/s' },
        g: { name: 'wind_v_10m', min: WIND_MIN_MPS, max: WIND_MAX_MPS, units: 'm/s' },
      },
    },
  };
}

export async function loadWeatherNext3PrecipCloudRaster({
  timeMs,
  caps = null,
  signal = null,
} = {}) {
  const resolvedCaps = caps || (await fetchWeatherNext3Capabilities());
  const candidates = resolveWeatherNext3Slots(timeMs, resolvedCaps, 6);
  if (!candidates.length) throw new Error('Requested timestamp is outside WeatherNext 3 coverage');

  const opts = signal ? { signal } : undefined;
  const [pExpArr, pBaseArr] = await Promise.all([
    getArray('precipitation_experimental_surface').catch(() => null),
    getArray('precipitation_surface').catch(() => null),
  ]);

  let slot = null;
  let precipSlice = null;
  let varName = 'precipitation_experimental_surface';

  for (const cand of candidates) {
    if (pExpArr) {
      const s = await zarr.get(
        pExpArr,
        [cand.initIdx, STAT_MEAN_IDX, cand.leadIdx, null, null],
        opts,
      );
      if (hasFiniteSample(s.data)) {
        slot = cand;
        precipSlice = s;
        varName = 'precipitation_experimental_surface';
        break;
      }
    }
    if (pBaseArr) {
      const s = await zarr.get(
        pBaseArr,
        [cand.initIdx, STAT_MEAN_IDX, cand.leadIdx, null, null],
        opts,
      );
      if (hasFiniteSample(s.data)) {
        slot = cand;
        precipSlice = s;
        varName = 'precipitation_surface';
        break;
      }
    }
  }
  if (!slot || !precipSlice) {
    throw new Error('No populated WeatherNext 3 precipitation forecast available for timestamp');
  }

  const { texture, width, height } = buildWn3PrecipCloudTexture(precipSlice, isMobileDevice());
  return {
    texture,
    width,
    height,
    metadata: {
      source: 'WeatherNext 3 (0.1°)',
      variable: varName,
      initMs: slot.initMs,
      leadHours: slot.leadHours,
      timeMs: slot.validMs,
      width,
      height,
    },
  };
}

export async function fetchWeatherNext3WindPointSeries({ lat, lon, signal = null } = {}) {
  const qs = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lon.toFixed(3),
    hourly: 'wind_speed_10m,wind_speed_10m_p10,wind_speed_10m_p90,wind_direction_10m',
    models: 'google_weathernext3_ensemble_mean',
    wind_speed_unit: 'ms',
    past_days: '3',
    forecast_days: '15',
    timeformat: 'unixtime',
  });
  const res = await fetch(`${OPEN_METEO_WN3_URL}?${qs.toString()}`, { signal });
  if (!res.ok) throw new Error(`WeatherNext 3 forecast API HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.reason || 'WeatherNext 3 forecast API error');

  const h = data.hourly;
  if (!h || !Array.isArray(h.time) || !Array.isArray(h.wind_speed_10m)) {
    throw new Error('WeatherNext 3 forecast response missing hourly wind data');
  }

  const n = h.time.length;
  const timesMs = new Float64Array(n);
  const values = new Float32Array(n);
  const hasSpread = Array.isArray(h.wind_speed_10m_p10) && Array.isArray(h.wind_speed_10m_p90);
  const valuesLow = hasSpread ? new Float32Array(n) : null;
  const valuesHigh = hasSpread ? new Float32Array(n) : null;
  const hasDir = Array.isArray(h.wind_direction_10m);
  const u = hasDir ? new Float32Array(n) : null;
  const v = hasDir ? new Float32Array(n) : null;
  const DEG2RAD = Math.PI / 180;

  for (let i = 0; i < n; i++) {
    timesMs[i] = Number(h.time[i]) * 1000;
    const mean = h.wind_speed_10m[i];
    const spd = mean == null ? NaN : Number(mean);
    values[i] = spd;
    if (hasSpread) {
      const lo = h.wind_speed_10m_p10[i];
      const hi = h.wind_speed_10m_p90[i];
      valuesLow[i] = lo == null ? NaN : Number(lo);
      valuesHigh[i] = hi == null ? NaN : Number(hi);
    }
    if (hasDir) {
      const deg = h.wind_direction_10m[i];
      if (deg != null && Number.isFinite(spd) && Number.isFinite(Number(deg))) {
        const rad = Number(deg) * DEG2RAD;
        // Meteorological FROM bearing -> downwind vector components (u East, v North)
        u[i] = -spd * Math.sin(rad);
        v[i] = -spd * Math.cos(rad);
      } else {
        u[i] = NaN;
        v[i] = NaN;
      }
    }
  }

  return {
    timesMs,
    values,
    valuesLow,
    valuesHigh,
    u,
    v,
    actualLat: Number.isFinite(data.latitude) ? data.latitude : lat,
    actualLon: Number.isFinite(data.longitude) ? data.longitude : lon,
  };
}
