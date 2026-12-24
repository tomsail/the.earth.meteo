import * as THREE from 'three';
import { decodePngRgba } from './pngDecoder.js';
import { isMobileDevice } from './deviceTier.js';
import { HOUR_MS, formatWmtsTime } from './cmemsRaster.js';

export const WAVE_STEP_MS = 3 * HOUR_MS; // PT3H (10800s)
export const WAVE_HM0_MAX_M = 16.0;

const WMTS_BASE = 'https://wmts.marine.copernicus.eu/teroWmts';
const WAVE_DATASETS = {
  anfc: {
    id: 'anfc',
    label: 'CMEMS Wave ANFC',
    product: 'GLOBAL_ANALYSISFORECAST_WAV_001_027',
    path: 'GLOBAL_ANALYSISFORECAST_WAV_001_027/cmems_mod_glo_wav_anfc_0.083deg_PT3H-i_202411',
  },
  my: {
    id: 'my',
    label: 'CMEMS Wave MY',
    product: 'GLOBAL_MULTIYEAR_WAV_001_032',
    path: 'GLOBAL_MULTIYEAR_WAV_001_032/cmems_mod_glo_wav_my_0.2deg_PT3H-i_202411',
  },
};

const STYLE_HM0 = `cmap:gray,range:0/${WAVE_HM0_MAX_M}`;
const STYLE_DIR = 'cmap:gray,range:0/360';

// Inverse LUT for CMEMS cmocean.gray (linear in CIELAB L*) -> normalized [0..1]
const CMOCEAN_GRAY_TO_NORM = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const s = i / 255;
    const lin = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    const f = lin > 0.008856 ? Math.cbrt(lin) : 7.787 * lin + 16 / 116;
    const lStar = (116 * f - 16) / 100;
    lut[i] = Math.min(1, Math.max(0, 0.9924 * lStar + 0.0270));
  }
  return lut;
})();

function normalizeIso(raw) {
  if (!raw) return '';
  return raw.trim().replace(/\.\d+(Z|[+-]\d\d:\d\d)$/i, '$1');
}

function parseIsoWaveMs(raw, roundMode = 'floor') {
  const ms = Date.parse(normalizeIso(raw));
  if (!Number.isFinite(ms)) return NaN;
  const fn = roundMode === 'ceil' ? Math.ceil : Math.floor;
  return fn(ms / WAVE_STEP_MS) * WAVE_STEP_MS;
}

function parseWaveTimeDimension(xml) {
  let defaultStr = null;
  const values = [];

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const layers = Array.from(doc.getElementsByTagNameNS('*', 'Layer'));
    const targetLayer =
      layers.find(l => {
        const idEl = l.getElementsByTagNameNS('*', 'Identifier')[0];
        return idEl && idEl.textContent && idEl.textContent.trim().endsWith('/VHM0');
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
      const start = parseIsoWaveMs(parts[0], 'ceil');
      const end = parseIsoWaveMs(parts[1], 'floor');
      if (Number.isFinite(start) && start < minMs) minMs = start;
      if (Number.isFinite(end) && end > maxMs) maxMs = end;
    } else {
      const single = parseIsoWaveMs(parts[0], 'floor');
      if (Number.isFinite(single)) {
        if (single < minMs) minMs = single;
        if (single > maxMs) maxMs = single;
      }
    }
  }

  const defaultMs = parseIsoWaveMs(defaultStr, 'floor');
  if (!Number.isFinite(maxMs) && Number.isFinite(defaultMs)) maxMs = defaultMs;
  if (!Number.isFinite(minMs) && Number.isFinite(maxMs)) minMs = maxMs;

  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) return null;
  return {
    minMs,
    maxMs,
    defaultMs: Number.isFinite(defaultMs) ? Math.min(maxMs, Math.max(minMs, defaultMs)) : maxMs,
  };
}

async function fetchWaveDatasetBounds(dataset) {
  const url = `${WMTS_BASE}/${dataset.path}?service=WMTS&request=GetCapabilities`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`CMEMS Wave GetCapabilities (${dataset.id}) HTTP ${res.status}`);
  const xml = await res.text();
  const bounds = parseWaveTimeDimension(xml);
  if (!bounds) throw new Error(`CMEMS Wave GetCapabilities (${dataset.id}) missing time dimension`);
  return bounds;
}

let waveCapabilitiesPromise = null;

export function fetchCmemsWaveCapabilities() {
  if (!waveCapabilitiesPromise) {
    waveCapabilitiesPromise = Promise.allSettled([
      fetchWaveDatasetBounds(WAVE_DATASETS.anfc),
      fetchWaveDatasetBounds(WAVE_DATASETS.my),
    ]).then(([anfcRes, myRes]) => {
      const anfc = anfcRes.status === 'fulfilled' ? anfcRes.value : null;
      const my = myRes.status === 'fulfilled' ? myRes.value : null;

      if (!anfc && !my) {
        waveCapabilitiesPromise = null;
        throw new Error('Could not read Copernicus Marine Wave WMTS capabilities');
      }

      const primary = anfc || my;
      const minMs = my ? Math.min(my.minMs, primary.minMs) : primary.minMs;
      const maxMs = anfc ? anfc.maxMs : my.maxMs;
      const latestMs = anfc ? anfc.defaultMs : my.defaultMs;

      return {
        anfc,
        my,
        minMs,
        maxMs,
        latestMs,
        anfcStartMs: anfc ? anfc.minMs : Infinity,
        stepMs: WAVE_STEP_MS,
      };
    });
  }
  return waveCapabilitiesPromise;
}

export function snapWaveTimeMs(timeMs, caps) {
  const snapped = Math.round(timeMs / WAVE_STEP_MS) * WAVE_STEP_MS;
  if (!caps) return snapped;
  return Math.min(caps.maxMs, Math.max(caps.minMs, snapped));
}

export function resolveWaveDatasetForTime(waveMs, caps) {
  if (!caps) return WAVE_DATASETS.anfc;
  if (caps.anfc && waveMs >= caps.anfc.minMs) return WAVE_DATASETS.anfc;
  if (caps.my && waveMs >= caps.my.minMs && waveMs <= caps.my.maxMs) return WAVE_DATASETS.my;
  return caps.anfc ? WAVE_DATASETS.anfc : WAVE_DATASETS.my;
}

function tileUrl(datasetPath, variable, style, tms, col, timeIso) {
  let url =
    `${WMTS_BASE}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
    `&LAYER=${datasetPath}/${variable}` +
    `&STYLE=${style}` +
    `&TILEMATRIXSET=${tms}&TILEMATRIX=0&TILEROW=0&TILECOL=${col}` +
    `&FORMAT=image/png`;
  if (timeIso) url += `&TIME=${encodeURIComponent(timeIso)}`;
  return url;
}

async function fetchDecodedTile(datasetPath, variable, style, tms, col, timeIso, signal) {
  const res = await fetch(tileUrl(datasetPath, variable, style, tms, col, timeIso), { signal });
  if (!res.ok) {
    throw new Error(`CMEMS Wave WMTS ${variable} col=${col} HTTP ${res.status}`);
  }
  return decodePngRgba(await res.arrayBuffer());
}

// Pack ocean waves into one equirectangular RGBA DataTexture (zero 0°/360° wrap seam under LinearFilter):
// R = eastward propagation dir ([-1..+1] -> [0..255]), G = northward propagation dir,
// B = Hm0 normalized ([0..WAVE_HM0_MAX_M] -> [0..255]), A = 255 ocean / 0 land or ice
function buildWaveTexture(hWest, hEast, dWest, dEast) {
  const tileW = hWest.width;
  const tileH = hWest.height;
  const width = tileW * 2;
  const height = tileH;
  const rgba = new Uint8Array(width * height * 4);
  const TWO_PI = Math.PI * 2;

  const copyHalf = (hTile, dTile, xOffset) => {
    const hPx = hTile.rgba;
    const dPx = dTile.rgba;
    for (let y = 0; y < tileH; y++) {
      const dstRow = y * width + xOffset;
      const srcRow = y * tileW;
      for (let x = 0; x < tileW; x++) {
        const sIdx = (srcRow + x) * 4;
        const dIdx = (dstRow + x) * 4;
        if (hPx[sIdx + 3] > 0 && dPx[sIdx + 3] > 0) {
          const hm0Norm = CMOCEAN_GRAY_TO_NORM[hPx[sIdx]];
          // VMDR is meteorological "coming FROM" clockwise from North -> propagate TO (+180 deg)
          const vmdrRad = CMOCEAN_GRAY_TO_NORM[dPx[sIdx]] * TWO_PI;
          const dirE = -Math.sin(vmdrRad);
          const dirN = -Math.cos(vmdrRad);
          rgba[dIdx] = Math.round((dirE * 0.5 + 0.5) * 255);
          rgba[dIdx + 1] = Math.round((dirN * 0.5 + 0.5) * 255);
          rgba[dIdx + 2] = Math.round(hm0Norm * 255);
          rgba[dIdx + 3] = 255;
        } else {
          rgba[dIdx] = 128;
          rgba[dIdx + 1] = 128;
          rgba[dIdx + 2] = 0;
          rgba[dIdx + 3] = 0;
        }
      }
    }
  };

  copyHalf(hWest, dWest, 0);
  copyHalf(hEast, dEast, tileW);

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

export async function loadCmemsWaveRaster({ timeMs = null, caps = null, signal = null } = {}) {
  const mobile = isMobileDevice();
  const tms = mobile ? 'EPSG:4326' : 'EPSG:4326@2x';

  const resolvedMs = timeMs != null ? snapWaveTimeMs(timeMs, caps) : null;
  const dataset = resolvedMs != null ? resolveWaveDatasetForTime(resolvedMs, caps) : WAVE_DATASETS.anfc;
  const timeIso = resolvedMs != null ? formatWmtsTime(resolvedMs) : null;

  const [hWest, hEast, dWest, dEast] = await Promise.all([
    fetchDecodedTile(dataset.path, 'VHM0', STYLE_HM0, tms, 0, timeIso, signal),
    fetchDecodedTile(dataset.path, 'VHM0', STYLE_HM0, tms, 1, timeIso, signal),
    fetchDecodedTile(dataset.path, 'VMDR', STYLE_DIR, tms, 0, timeIso, signal),
    fetchDecodedTile(dataset.path, 'VMDR', STYLE_DIR, tms, 1, timeIso, signal),
  ]);

  const { texture, width, height } = buildWaveTexture(hWest, hEast, dWest, dEast);

  const metadata = {
    source: dataset.product,
    datasetId: dataset.id,
    datasetLabel: dataset.label,
    time: timeIso,
    timeMs: resolvedMs,
    hm0Max: WAVE_HM0_MAX_M,
    width,
    height,
  };

  return { texture, width, height, metadata };
}
