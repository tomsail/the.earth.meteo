import * as THREE from 'three';
import { decodePngRgba } from './pngDecoder.js';
import { isMobileDevice } from './deviceTier.js';

export const HOUR_MS = 3600 * 1000;

const WMTS_BASE = 'https://wmts.marine.copernicus.eu/teroWmts';
const DATASETS = {
  nrt: {
    id: 'nrt',
    label: 'CMEMS L4 NRT',
    product: 'WIND_GLO_PHY_L4_NRT_012_004',
    path: 'WIND_GLO_PHY_L4_NRT_012_004/cmems_obs-wind_glo_phy_nrt_l4_0.125deg_PT1H_202207',
  },
  my: {
    id: 'my',
    label: 'CMEMS L4 MY',
    product: 'WIND_GLO_PHY_L4_MY_012_006',
    path: 'WIND_GLO_PHY_L4_MY_012_006/cmems_obs-wind_glo_phy_my_l4_0.125deg_PT1H_202211',
  },
};

const WIND_MIN_MPS = -25;
const WIND_MAX_MPS = 25;
const STYLE = `cmap:gray,range:${WIND_MIN_MPS}/${WIND_MAX_MPS}`;

// Precompute inverse LUT for CMEMS cmocean.gray (linear in CIELAB L*) -> exact linear byte [0..255]
// Calibrated against CMEMS GetFeatureInfo across [-20, +20] m/s (< 0.15 m/s residual)
const CMOCEAN_GRAY_TO_LINEAR = (() => {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const s = i / 255;
    const lin = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    const f = lin > 0.008856 ? Math.cbrt(lin) : 7.787 * lin + 16 / 116;
    const lStar = (116 * f - 16) / 100;
    const t = Math.min(1, Math.max(0, 0.9924 * lStar + 0.0270));
    lut[i] = Math.round(t * 255);
  }
  return lut;
})();

function normalizeIso(raw) {
  if (!raw) return '';
  // Safari/WebKit rejects 9-digit fractional seconds (.000000000Z)
  return raw.trim().replace(/\.\d+(Z|[+-]\d\d:\d\d)$/i, '$1');
}

function parseIsoUtcMs(raw, roundMode = 'floor') {
  const ms = Date.parse(normalizeIso(raw));
  if (!Number.isFinite(ms)) return NaN;
  const fn = roundMode === 'ceil' ? Math.ceil : Math.floor;
  return fn(ms / HOUR_MS) * HOUR_MS;
}

export function formatWmtsTime(timeMs) {
  const d = new Date(timeMs);
  const pad = n => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:00:00Z`
  );
}

export function snapToHourMs(timeMs) {
  return Math.round(timeMs / HOUR_MS) * HOUR_MS;
}

function parseTimeDimensionFromXml(xml) {
  let defaultStr = null;
  const values = [];

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const layers = Array.from(doc.getElementsByTagNameNS('*', 'Layer'));
    const targetLayer =
      layers.find(l => {
        const idEl = l.getElementsByTagNameNS('*', 'Identifier')[0];
        return idEl && idEl.textContent && idEl.textContent.trim().endsWith('/eastward_wind');
      }) || layers[0];

    if (targetLayer) {
      const dims = Array.from(targetLayer.getElementsByTagNameNS('*', 'Dimension'));
      const timeDim = dims.find(d => {
        const idEl = d.getElementsByTagNameNS('*', 'Identifier')[0];
        return idEl && idEl.textContent && idEl.textContent.trim().toLowerCase() === 'time';
      });
      if (timeDim) {
        const defEl = timeDim.getElementsByTagNameNS('*', 'Default')[0];
        if (defEl && defEl.textContent) defaultStr = defEl.textContent.trim();
        for (const vEl of Array.from(timeDim.getElementsByTagNameNS('*', 'Value'))) {
          if (vEl.textContent) values.push(vEl.textContent.trim());
        }
      }
    }
  }

  if (!defaultStr && values.length === 0) {
    const dimMatch = xml.match(
      /<ows:Identifier>time<\/ows:Identifier>[\s\S]*?<\/Dimension>/i,
    );
    if (dimMatch) {
      const block = dimMatch[0];
      const defMatch = block.match(/<Default>([^<]+)<\/Default>/i);
      if (defMatch) defaultStr = defMatch[1].trim();
      for (const m of block.matchAll(/<Value>([^<]+)<\/Value>/gi)) {
        values.push(m[1].trim());
      }
    }
  }

  let minMs = Infinity;
  let maxMs = -Infinity;

  for (const val of values) {
    const parts = val.split('/');
    if (parts.length >= 2) {
      const start = parseIsoUtcMs(parts[0], 'ceil');
      const end = parseIsoUtcMs(parts[1], 'floor');
      if (Number.isFinite(start) && start < minMs) minMs = start;
      if (Number.isFinite(end) && end > maxMs) maxMs = end;
    } else {
      const single = parseIsoUtcMs(parts[0], 'floor');
      if (Number.isFinite(single)) {
        if (single < minMs) minMs = single;
        if (single > maxMs) maxMs = single;
      }
    }
  }

  const defaultMs = parseIsoUtcMs(defaultStr, 'floor');
  if (!Number.isFinite(maxMs) && Number.isFinite(defaultMs)) maxMs = defaultMs;
  if (!Number.isFinite(minMs) && Number.isFinite(maxMs)) minMs = maxMs;

  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) return null;
  return {
    minMs,
    maxMs,
    defaultMs: Number.isFinite(defaultMs) ? Math.min(maxMs, Math.max(minMs, defaultMs)) : maxMs,
  };
}

async function fetchDatasetBounds(dataset) {
  const url = `${WMTS_BASE}/${dataset.path}?service=WMTS&request=GetCapabilities`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`CMEMS GetCapabilities (${dataset.id}) HTTP ${res.status}`);
  const xml = await res.text();
  const bounds = parseTimeDimensionFromXml(xml);
  if (!bounds) throw new Error(`CMEMS GetCapabilities (${dataset.id}) missing time dimension`);
  return bounds;
}

let capabilitiesPromise = null;

export function fetchCmemsCapabilities() {
  if (!capabilitiesPromise) {
    capabilitiesPromise = Promise.allSettled([
      fetchDatasetBounds(DATASETS.nrt),
      fetchDatasetBounds(DATASETS.my),
    ]).then(([nrtRes, myRes]) => {
      const nrt = nrtRes.status === 'fulfilled' ? nrtRes.value : null;
      const my = myRes.status === 'fulfilled' ? myRes.value : null;

      if (!nrt && !my) {
        capabilitiesPromise = null;
        throw new Error('Could not read Copernicus Marine WMTS capabilities');
      }

      const activeNrt = nrt || my;
      const minMs = my ? Math.min(my.minMs, activeNrt.minMs) : activeNrt.minMs;
      const maxMs = nrt ? nrt.maxMs : my.maxMs;
      const latestMs = nrt ? nrt.defaultMs : my.defaultMs;

      return {
        nrt,
        my,
        minMs,
        maxMs,
        latestMs,
        nrtStartMs: nrt ? nrt.minMs : Infinity,
        stepMs: HOUR_MS,
      };
    });
  }
  return capabilitiesPromise;
}

export function clampTimeMs(timeMs, caps) {
  const snapped = snapToHourMs(timeMs);
  if (!caps) return snapped;
  return Math.min(caps.maxMs, Math.max(caps.minMs, snapped));
}

export function resolveDatasetForTime(timeMs, caps) {
  if (!caps) return DATASETS.nrt;
  if (caps.nrt && timeMs >= caps.nrt.minMs) return DATASETS.nrt;
  if (caps.my && timeMs >= caps.my.minMs && timeMs <= caps.my.maxMs) return DATASETS.my;
  return caps.nrt ? DATASETS.nrt : DATASETS.my;
}

function tileUrl(datasetPath, variable, tms, col, timeIso) {
  let url =
    `${WMTS_BASE}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
    `&LAYER=${datasetPath}/${variable}` +
    `&STYLE=${STYLE}` +
    `&TILEMATRIXSET=${tms}&TILEMATRIX=0&TILEROW=0&TILECOL=${col}` +
    `&FORMAT=image/png`;
  if (timeIso) url += `&TIME=${encodeURIComponent(timeIso)}`;
  return url;
}

async function fetchDecodedTile(datasetPath, variable, tms, col, timeIso, signal) {
  const res = await fetch(tileUrl(datasetPath, variable, tms, col, timeIso), { signal });
  if (!res.ok) {
    throw new Error(`CMEMS WMTS ${variable} col=${col} HTTP ${res.status}`);
  }
  return decodePngRgba(await res.arrayBuffer());
}

function buildWindTexture(uWest, uEast, vWest, vEast) {
  const tileW = uWest.width;
  const tileH = uWest.height;
  const width = tileW * 2;
  const height = tileH;
  const rgba = new Uint8Array(width * height * 4);

  // Pack West ([-180, 0]) and East ([0, +180]) tiles into one equirectangular RGBA DataTexture:
  // R = linear u10, G = linear v10 (mask alpha=0 land pixels to 0 m/s = 128)
  const copyHalf = (uTile, vTile, xOffset) => {
    const uPx = uTile.rgba;
    const vPx = vTile.rgba;
    for (let y = 0; y < tileH; y++) {
      const dstRow = y * width + xOffset;
      const srcRow = y * tileW;
      for (let x = 0; x < tileW; x++) {
        const sIdx = (srcRow + x) * 4;
        const dIdx = (dstRow + x) * 4;
        rgba[dIdx] = uPx[sIdx + 3] > 0 ? CMOCEAN_GRAY_TO_LINEAR[uPx[sIdx]] : 128;
        rgba[dIdx + 1] = vPx[sIdx + 3] > 0 ? CMOCEAN_GRAY_TO_LINEAR[vPx[sIdx]] : 128;
        rgba[dIdx + 2] = 128;
        rgba[dIdx + 3] = 255;
      }
    }
  };

  copyHalf(uWest, vWest, 0);
  copyHalf(uEast, vEast, tileW);

  const texture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.flipY = true;
  texture.premultiplyAlpha = false;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  return { texture, width, height };
}

export async function loadCmemsWindRaster({ timeMs = null, caps = null, signal = null } = {}) {
  const mobile = isMobileDevice();
  const tms = mobile ? 'EPSG:4326' : 'EPSG:4326@2x';

  const resolvedMs = timeMs != null ? clampTimeMs(timeMs, caps) : null;
  const dataset = resolvedMs != null ? resolveDatasetForTime(resolvedMs, caps) : DATASETS.nrt;
  const timeIso = resolvedMs != null ? formatWmtsTime(resolvedMs) : null;

  const [uWest, uEast, vWest, vEast] = await Promise.all([
    fetchDecodedTile(dataset.path, 'eastward_wind', tms, 0, timeIso, signal),
    fetchDecodedTile(dataset.path, 'eastward_wind', tms, 1, timeIso, signal),
    fetchDecodedTile(dataset.path, 'northward_wind', tms, 0, timeIso, signal),
    fetchDecodedTile(dataset.path, 'northward_wind', tms, 1, timeIso, signal),
  ]);

  const { texture, width, height } = buildWindTexture(uWest, uEast, vWest, vEast);

  const metadata = {
    source: dataset.product,
    datasetId: dataset.id,
    datasetLabel: dataset.label,
    time: timeIso,
    timeMs: resolvedMs,
    width,
    height,
    channels: {
      r: { name: 'eastward_wind', min: WIND_MIN_MPS, max: WIND_MAX_MPS, units: 'm/s' },
      g: { name: 'northward_wind', min: WIND_MIN_MPS, max: WIND_MAX_MPS, units: 'm/s' },
    },
  };

  return { texture, width, height, metadata };
}
