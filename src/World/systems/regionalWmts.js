import * as THREE from 'three';
import { decodePngRgba } from './pngDecoder.js';
import { isMobileDevice } from './deviceTier.js';
import { formatWmtsTime } from './cmemsRaster.js';
import { formatWmtsDay } from './cmemsPhysicsRaster.js';
import { WAVE_HM0_MAX_M } from './cmemsWaveRaster.js';

const WMTS_BASE = 'https://wmts.marine.copernicus.eu/teroWmts';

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

const CMOCEAN_GRAY_TO_BYTE = (() => {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(CMOCEAN_GRAY_TO_NORM[i] * 255);
  return lut;
})();

export function computeRegionalTileGrid(bbox, wmtsZoom, { windowedLon = false, focusLon = 0 } = {}) {
  const step = 180 / (2 ** wmtsZoom);
  const maxCols = 2 ** (wmtsZoom + 1);
  const maxRows = 2 ** wmtsZoom;

  let [lonMin, latMin, lonMax, latMax] = bbox;
  if (windowedLon) {
    // Wide polar domains (e.g. Arctic): fetch a ~67.5° longitude window around the camera focus
    lonMin = Math.max(-180, focusLon - 32);
    lonMax = Math.min(180, focusLon + 32);
  }

  const colMin = Math.max(0, Math.min(maxCols - 1, Math.floor((lonMin + 180) / step)));
  const colMax = Math.max(colMin, Math.min(maxCols - 1, Math.floor((lonMax - 1e-4 + 180) / step)));
  const rowMin = Math.max(0, Math.min(maxRows - 1, Math.floor((90 - latMax) / step)));
  const rowMax = Math.max(rowMin, Math.min(maxRows - 1, Math.floor((90 - (latMin + 1e-4)) / step)));

  const gridLonMin = -180 + colMin * step;
  const gridLonMax = -180 + (colMax + 1) * step;
  const gridLatMax = 90 - rowMin * step;
  const gridLatMin = 90 - (rowMax + 1) * step;

  const uvBounds = [
    (gridLonMin + 180) / 360,
    (gridLatMin + 90) / 180,
    (gridLonMax + 180) / 360,
    (gridLatMax + 90) / 180,
  ];
  const domainUvBounds = [
    (lonMin + 180) / 360,
    (latMin + 90) / 180,
    (lonMax + 180) / 360,
    (latMax + 90) / 180,
  ];

  return {
    wmtsZoom,
    colMin,
    colMax,
    rowMin,
    rowMax,
    cols: colMax - colMin + 1,
    rows: rowMax - rowMin + 1,
    uvBounds,
    domainUvBounds,
  };
}

function tileUrl(datasetPath, varName, style, tms, z, row, col, timeIso) {
  return (
    `${WMTS_BASE}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
    `&LAYER=${datasetPath}/${varName}` +
    `&STYLE=${style}` +
    `&TILEMATRIXSET=${tms}&TILEMATRIX=${z}&TILEROW=${row}&TILECOL=${col}` +
    `&FORMAT=image/png&TIME=${encodeURIComponent(timeIso)}`
  );
}

async function fetchGridTiles(datasetPath, varName, style, tms, grid, timeIso, signal) {
  const jobs = [];
  for (let r = grid.rowMin; r <= grid.rowMax; r++) {
    for (let c = grid.colMin; c <= grid.colMax; c++) {
      jobs.push(
        fetch(tileUrl(datasetPath, varName, style, tms, grid.wmtsZoom, r, c, timeIso), { signal })
          .then(async res => {
            if (!res.ok) throw new Error(`Regional WMTS ${varName} z${grid.wmtsZoom}/${r}/${c} HTTP ${res.status}`);
            return decodePngRgba(await res.arrayBuffer());
          }),
      );
    }
  }
  return Promise.all(jobs);
}

function makeDataTexture(rgba, width, height) {
  const texture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.flipY = true;
  texture.premultiplyAlpha = false;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

export async function loadRegionalWaveRaster({
  region,
  resolved,
  focusLon = 0,
  signal = null,
}) {
  const mobile = isMobileDevice();
  const tms = mobile ? 'EPSG:4326' : 'EPSG:4326@2x';
  const z = mobile ? Math.max(2, region.wmtsZoom - 1) : region.wmtsZoom;
  const grid = computeRegionalTileGrid(region.bbox, z, {
    windowedLon: Boolean(region.windowedLon),
    focusLon,
  });

  const datasetPath = `${resolved.spec.productId}/${resolved.spec.datasetId}`;
  const timeIso = formatWmtsTime(resolved.snappedMs);
  const styleHm0 = `cmap:gray,range:0/${WAVE_HM0_MAX_M}`;
  const styleDir = 'cmap:gray,range:0/360';

  const [hTiles, dTiles] = await Promise.all([
    fetchGridTiles(datasetPath, 'VHM0', styleHm0, tms, grid, timeIso, signal),
    fetchGridTiles(datasetPath, 'VMDR', styleDir, tms, grid, timeIso, signal),
  ]);

  const tileW = hTiles[0].width;
  const tileH = hTiles[0].height;
  const width = tileW * grid.cols;
  const height = tileH * grid.rows;
  const rgba = new Uint8Array(width * height * 4);
  const TWO_PI = Math.PI * 2;

  for (let tr = 0; tr < grid.rows; tr++) {
    for (let tc = 0; tc < grid.cols; tc++) {
      const idx = tr * grid.cols + tc;
      const hPx = hTiles[idx].rgba;
      const dPx = dTiles[idx].rgba;
      const yOff = tr * tileH;
      const xOff = tc * tileW;
      for (let y = 0; y < tileH; y++) {
        const dstRow = (yOff + y) * width + xOff;
        const srcRow = y * tileW;
        for (let x = 0; x < tileW; x++) {
          const sIdx = (srcRow + x) * 4;
          const dIdx = (dstRow + x) * 4;
          if (hPx[sIdx + 3] > 0 && dPx[sIdx + 3] > 0) {
            const hm0Norm = CMOCEAN_GRAY_TO_NORM[hPx[sIdx]];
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
    }
  }

  return {
    texture: makeDataTexture(rgba, width, height),
    width,
    height,
    uvBounds: grid.uvBounds,
    domainUvBounds: grid.domainUvBounds,
    metadata: {
      regionId: region.id,
      regionShort: region.shortName,
      resolution: region.resolution,
      tier: resolved.tier,
      time: timeIso,
      hm0Max: WAVE_HM0_MAX_M,
    },
  };
}

export async function loadRegionalPhysicsRaster({
  region,
  kind,
  resolved,
  focusLon = 0,
  signal = null,
}) {
  const mobile = isMobileDevice();
  const tms = mobile ? 'EPSG:4326' : 'EPSG:4326@2x';
  const z = mobile ? Math.max(2, region.wmtsZoom - 1) : region.wmtsZoom;
  const grid = computeRegionalTileGrid(region.bbox, z, {
    windowedLon: Boolean(region.windowedLon),
    focusLon,
  });

  const varName = kind === 'temperature' ? 'thetao' : 'so';
  const [minVal, maxVal] =
    kind === 'salinity' && region.salinityRange
      ? region.salinityRange
      : kind === 'temperature'
        ? [-2.0, 34.0]
        : [30.0, 39.0];

  const datasetPath = `${resolved.spec.productId}/${resolved.spec.datasetId}`;
  const timeIso = formatWmtsDay(resolved.snappedMs);
  const style = `cmap:gray,range:${minVal}/${maxVal}`;

  const tiles = await fetchGridTiles(datasetPath, varName, style, tms, grid, timeIso, signal);

  const tileW = tiles[0].width;
  const tileH = tiles[0].height;
  const width = tileW * grid.cols;
  const height = tileH * grid.rows;
  const rgba = new Uint8Array(width * height * 4);

  for (let tr = 0; tr < grid.rows; tr++) {
    for (let tc = 0; tc < grid.cols; tc++) {
      const px = tiles[tr * grid.cols + tc].rgba;
      const yOff = tr * tileH;
      const xOff = tc * tileW;
      for (let y = 0; y < tileH; y++) {
        const dstRow = (yOff + y) * width + xOff;
        const srcRow = y * tileW;
        for (let x = 0; x < tileW; x++) {
          const sIdx = (srcRow + x) * 4;
          const dIdx = (dstRow + x) * 4;
          if (px[sIdx + 3] > 0) {
            const val = CMOCEAN_GRAY_TO_BYTE[px[sIdx]];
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
    }
  }

  return {
    texture: makeDataTexture(rgba, width, height),
    width,
    height,
    uvBounds: grid.uvBounds,
    domainUvBounds: grid.domainUvBounds,
    metadata: {
      kind,
      regionId: region.id,
      regionShort: region.shortName,
      resolution: region.resolution,
      tier: resolved.tier,
      time: timeIso,
      min: minVal,
      max: maxVal,
    },
  };
}

// High-resolution native 0.125° wind patch for the focused regional sea so wind particles also sharpen on zoom
export async function loadRegionalWindRaster({
  region,
  windDatasetPath,
  timeMs,
  focusLon = 0,
  signal = null,
}) {
  const mobile = isMobileDevice();
  const tms = mobile ? 'EPSG:4326' : 'EPSG:4326@2x';
  // Native 0.125° CMEMS wind is fully resolved at TILEMATRIX=2 (0.088°/px desktop, 0.176°/px mobile)
  const z = mobile ? 2 : 3;
  const grid = computeRegionalTileGrid(region.bbox, z, {
    windowedLon: Boolean(region.windowedLon),
    focusLon,
  });

  const timeIso = formatWmtsTime(timeMs);
  const style = 'cmap:gray,range:-25/25';

  const [uTiles, vTiles] = await Promise.all([
    fetchGridTiles(windDatasetPath, 'eastward_wind', style, tms, grid, timeIso, signal),
    fetchGridTiles(windDatasetPath, 'northward_wind', style, tms, grid, timeIso, signal),
  ]);

  const tileW = uTiles[0].width;
  const tileH = uTiles[0].height;
  const width = tileW * grid.cols;
  const height = tileH * grid.rows;
  const rgba = new Uint8Array(width * height * 4);

  for (let tr = 0; tr < grid.rows; tr++) {
    for (let tc = 0; tc < grid.cols; tc++) {
      const idx = tr * grid.cols + tc;
      const uPx = uTiles[idx].rgba;
      const vPx = vTiles[idx].rgba;
      const yOff = tr * tileH;
      const xOff = tc * tileW;
      for (let y = 0; y < tileH; y++) {
        const dstRow = (yOff + y) * width + xOff;
        const srcRow = y * tileW;
        for (let x = 0; x < tileW; x++) {
          const sIdx = (srcRow + x) * 4;
          const dIdx = (dstRow + x) * 4;
          const hasData = uPx[sIdx + 3] > 0 && vPx[sIdx + 3] > 0;
          rgba[dIdx] = hasData ? CMOCEAN_GRAY_TO_BYTE[uPx[sIdx]] : 128;
          rgba[dIdx + 1] = hasData ? CMOCEAN_GRAY_TO_BYTE[vPx[sIdx]] : 128;
          rgba[dIdx + 2] = 128;
          rgba[dIdx + 3] = hasData ? 255 : 0;
        }
      }
    }
  }

  return {
    texture: makeDataTexture(rgba, width, height),
    width,
    height,
    uvBounds: grid.uvBounds,
    metadata: {
      regionId: region.id,
      time: timeIso,
    },
  };
}
