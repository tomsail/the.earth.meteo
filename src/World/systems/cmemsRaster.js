import * as THREE from 'three';
import { decodePngRgba } from './meteoRaster.js';
import { isMobileDevice } from './deviceTier.js';

const WMTS_BASE = 'https://wmts.marine.copernicus.eu/teroWmts';
const DATASET_PATH =
  'WIND_GLO_PHY_L4_NRT_012_004/cmems_obs-wind_glo_phy_nrt_l4_0.125deg_PT1H_202207';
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

function tileUrl(variable, tms, col) {
  return (
    `${WMTS_BASE}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
    `&LAYER=${DATASET_PATH}/${variable}` +
    `&STYLE=${STYLE}` +
    `&TILEMATRIXSET=${tms}&TILEMATRIX=0&TILEROW=0&TILECOL=${col}` +
    `&FORMAT=image/png`
  );
}

async function fetchLatestTimestamp() {
  try {
    const url = `${WMTS_BASE}/${DATASET_PATH}?service=WMTS&request=GetCapabilities`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const xml = await res.text();
    const match = xml.match(
      /<ows:Identifier>time<\/ows:Identifier>[\s\S]*?<Default>([^<]+)<\/Default>/i,
    );
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

async function fetchDecodedTile(variable, tms, col) {
  const res = await fetch(tileUrl(variable, tms, col));
  if (!res.ok) {
    throw new Error(`CMEMS WMTS ${variable} col=${col} HTTP ${res.status}`);
  }
  return decodePngRgba(await res.arrayBuffer());
}

export async function loadCmemsWindRaster() {
  const mobile = isMobileDevice();
  const tms = mobile ? 'EPSG:4326' : 'EPSG:4326@2x';

  const [uWest, uEast, vWest, vEast, latestTime] = await Promise.all([
    fetchDecodedTile('eastward_wind', tms, 0),
    fetchDecodedTile('eastward_wind', tms, 1),
    fetchDecodedTile('northward_wind', tms, 0),
    fetchDecodedTile('northward_wind', tms, 1),
    fetchLatestTimestamp(),
  ]);

  const tileW = uWest.width;
  const tileH = uWest.height;
  const width = tileW * 2;
  const height = tileH;
  const rgba = new Uint8Array(width * height * 4);

  // Pack West ([-180, 0]) and East ([0, +180]) tiles into one equirectangular RGBA DataTexture:
  // R = linear u10, G = linear v10, B = 128 (no msl), A = 255 (mask alpha=0 pixels to 0 m/s = 128)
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

  const metadata = {
    source: 'CMEMS WIND_GLO_PHY_L4_NRT_012_004',
    time: latestTime,
    width,
    height,
    channels: {
      r: { name: 'eastward_wind', min: WIND_MIN_MPS, max: WIND_MAX_MPS, units: 'm/s' },
      g: { name: 'northward_wind', min: WIND_MIN_MPS, max: WIND_MAX_MPS, units: 'm/s' },
      b: null,
      a: null,
    },
  };

  return { texture, width, height, metadata };
}
