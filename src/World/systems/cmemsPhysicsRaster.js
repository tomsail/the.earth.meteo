import * as THREE from 'three';
import { decodePngRgba } from './pngDecoder.js';
import { isMobileDevice } from './deviceTier.js';

export const DAY_MS = 86400 * 1000;

const WMTS_BASE = 'https://wmts.marine.copernicus.eu/teroWmts';

export const PHYSICS_VARS = {
  temperature: {
    id: 'temperature',
    varName: 'thetao',
    label: 'SST',
    units: '°C',
    min: -2.0,
    max: 34.0,
    anfc: {
      id: 'anfc',
      label: 'CMEMS SST ANFC',
      product: 'GLOBAL_ANALYSISFORECAST_PHY_001_024',
      datasetId: 'cmems_mod_glo_phy-thetao_anfc_0.083deg_P1D-m_202406',
      path: 'GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy-thetao_anfc_0.083deg_P1D-m_202406',
    },
    my: {
      id: 'my',
      label: 'CMEMS SST MY',
      product: 'GLOBAL_MULTIYEAR_PHY_001_030',
      datasetId: 'cmems_mod_glo_phy_my_0.083deg_P1D-m_202311',
      path: 'GLOBAL_MULTIYEAR_PHY_001_030/cmems_mod_glo_phy_my_0.083deg_P1D-m_202311',
    },
  },
  salinity: {
    id: 'salinity',
    varName: 'so',
    label: 'SSS',
    units: 'PSU',
    min: 30.0,
    max: 39.0,
    anfc: {
      id: 'anfc',
      label: 'CMEMS SSS ANFC',
      product: 'GLOBAL_ANALYSISFORECAST_PHY_001_024',
      datasetId: 'cmems_mod_glo_phy-so_anfc_0.083deg_P1D-m_202406',
      path: 'GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy-so_anfc_0.083deg_P1D-m_202406',
    },
    my: {
      id: 'my',
      label: 'CMEMS SSS MY',
      product: 'GLOBAL_MULTIYEAR_PHY_001_030',
      datasetId: 'cmems_mod_glo_phy_my_0.083deg_P1D-m_202311',
      path: 'GLOBAL_MULTIYEAR_PHY_001_030/cmems_mod_glo_phy_my_0.083deg_P1D-m_202311',
    },
  },
};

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
  return raw.trim().replace(/\.\d+(Z|[+-]\d\d:\d\d)$/i, '$1');
}

function parseIsoDayMs(raw, roundMode = 'floor') {
  const ms = Date.parse(normalizeIso(raw));
  if (!Number.isFinite(ms)) return NaN;
  const fn = roundMode === 'ceil' ? Math.ceil : Math.floor;
  return fn(ms / DAY_MS) * DAY_MS;
}

export function formatWmtsDay(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T00:00:00Z`;
}

function parsePhysicsTimeDimension(xml, varName) {
  let defaultStr = null;
  const values = [];

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const layers = Array.from(doc.getElementsByTagNameNS('*', 'Layer'));
    const targetLayer =
      layers.find(l => {
        const idEl = l.getElementsByTagNameNS('*', 'Identifier')[0];
        return idEl && idEl.textContent && idEl.textContent.trim().endsWith(`/${varName}`);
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
      const start = parseIsoDayMs(parts[0], 'ceil');
      const end = parseIsoDayMs(parts[1], 'floor');
      if (Number.isFinite(start) && start < minMs) minMs = start;
      if (Number.isFinite(end) && end > maxMs) maxMs = end;
    } else {
      const single = parseIsoDayMs(parts[0], 'floor');
      if (Number.isFinite(single)) {
        if (single < minMs) minMs = single;
        if (single > maxMs) maxMs = single;
      }
    }
  }

  const defaultMs = parseIsoDayMs(defaultStr, 'floor');
  if (!Number.isFinite(maxMs) && Number.isFinite(defaultMs)) maxMs = defaultMs;
  if (!Number.isFinite(minMs) && Number.isFinite(maxMs)) minMs = maxMs;

  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) return null;
  return {
    minMs,
    maxMs,
    defaultMs: Number.isFinite(defaultMs) ? Math.min(maxMs, Math.max(minMs, defaultMs)) : maxMs,
  };
}

async function fetchDatasetBounds(dataset, varName) {
  const url = `${WMTS_BASE}/${dataset.path}?service=WMTS&request=GetCapabilities`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`CMEMS Physics GetCapabilities (${dataset.id}) HTTP ${res.status}`);
  const xml = await res.text();
  const bounds = parsePhysicsTimeDimension(xml, varName);
  if (!bounds) throw new Error(`CMEMS Physics GetCapabilities (${dataset.id}) missing time dimension`);
  return bounds;
}

const capsPromises = new Map();

export function fetchCmemsPhysicsCapabilities(kind) {
  const spec = PHYSICS_VARS[kind];
  if (!spec) return Promise.reject(new Error(`Unknown physics layer: ${kind}`));
  if (!capsPromises.has(kind)) {
    const p = Promise.allSettled([
      fetchDatasetBounds(spec.anfc, spec.varName),
      fetchDatasetBounds(spec.my, spec.varName),
    ]).then(([anfcRes, myRes]) => {
      const anfc = anfcRes.status === 'fulfilled' ? anfcRes.value : null;
      const my = myRes.status === 'fulfilled' ? myRes.value : null;
      if (!anfc && !my) {
        capsPromises.delete(kind);
        throw new Error(`Could not read Copernicus Marine ${kind} capabilities`);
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
        stepMs: DAY_MS,
      };
    });
    capsPromises.set(kind, p);
  }
  return capsPromises.get(kind);
}

export function snapPhysicsDayMs(timeMs, caps) {
  const dayMs = Math.floor(timeMs / DAY_MS) * DAY_MS;
  if (!caps) return dayMs;
  return Math.min(caps.maxMs, Math.max(caps.minMs, dayMs));
}

export function resolvePhysicsDatasetForTime(kind, dayMs, caps) {
  const spec = PHYSICS_VARS[kind];
  if (!caps) return spec.anfc;
  if (caps.anfc && dayMs >= caps.anfc.minMs) return spec.anfc;
  if (caps.my && dayMs >= caps.my.minMs && dayMs <= caps.my.maxMs) return spec.my;
  return caps.anfc ? spec.anfc : spec.my;
}

function tileUrl(datasetPath, varName, minVal, maxVal, tms, col, timeIso) {
  let url =
    `${WMTS_BASE}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
    `&LAYER=${datasetPath}/${varName}` +
    `&STYLE=cmap:gray,range:${minVal}/${maxVal}` +
    `&TILEMATRIXSET=${tms}&TILEMATRIX=0&TILEROW=0&TILECOL=${col}` +
    `&FORMAT=image/png`;
  if (timeIso) url += `&TIME=${encodeURIComponent(timeIso)}`;
  return url;
}

async function fetchDecodedTile(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`CMEMS Physics WMTS HTTP ${res.status}`);
  return decodePngRgba(await res.arrayBuffer());
}

function buildScalarTexture(west, east) {
  const tileW = west.width;
  const tileH = west.height;
  const width = tileW * 2;
  const height = tileH;
  const rgba = new Uint8Array(width * height * 4);

  const copyHalf = (tile, xOffset) => {
    const px = tile.rgba;
    for (let y = 0; y < tileH; y++) {
      const dstRow = y * width + xOffset;
      const srcRow = y * tileW;
      for (let x = 0; x < tileW; x++) {
        const sIdx = (srcRow + x) * 4;
        const dIdx = (dstRow + x) * 4;
        if (px[sIdx + 3] > 0) {
          const val = CMOCEAN_GRAY_TO_LINEAR[px[sIdx]];
          rgba[dIdx] = val;
          rgba[dIdx + 1] = val;
          rgba[dIdx + 2] = val;
          rgba[dIdx + 3] = 255;
        } else {
          rgba[dIdx] = 0;
          rgba[dIdx + 1] = 0;
          rgba[dIdx + 2] = 0;
          rgba[dIdx + 3] = 0;
        }
      }
    }
  };

  copyHalf(west, 0);
  copyHalf(east, tileW);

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

export async function loadCmemsPhysicsRaster({ kind, timeMs, caps, signal = null }) {
  const spec = PHYSICS_VARS[kind];
  const mobile = isMobileDevice();
  const tms = mobile ? 'EPSG:4326' : 'EPSG:4326@2x';

  const dayMs = snapPhysicsDayMs(timeMs, caps);
  const dataset = resolvePhysicsDatasetForTime(kind, dayMs, caps);
  const timeIso = formatWmtsDay(dayMs);

  const [west, east] = await Promise.all([
    fetchDecodedTile(tileUrl(dataset.path, spec.varName, spec.min, spec.max, tms, 0, timeIso), signal),
    fetchDecodedTile(tileUrl(dataset.path, spec.varName, spec.min, spec.max, tms, 1, timeIso), signal),
  ]);

  const { texture, width, height } = buildScalarTexture(west, east);

  return {
    texture,
    width,
    height,
    metadata: {
      kind,
      varName: spec.varName,
      source: dataset.product,
      datasetId: dataset.id,
      datasetLabel: dataset.label,
      time: timeIso,
      timeMs: dayMs,
      min: spec.min,
      max: spec.max,
      units: spec.units,
    },
  };
}
