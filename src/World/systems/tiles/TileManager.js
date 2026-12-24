import * as THREE from 'three';
import { TILE_SIZE, TILE_SOURCES } from './config.js';
import { visibleRegion, wrappedTileX, zoomForCamera } from './coordinates.js';
import { createHillshadeAtlas, decodeTerrainTile } from './terrain.js';
import { isMobileDevice } from '../deviceTier.js';

const ESRI_OCEAN_FALLBACK_Z = 13;

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Tile unavailable: ${url}`));
    image.src = url;
  });
}

// Esri World Imagery returns a flat RGB(204,204,204) "Map data not yet available" tile at z14+ over open ocean
function isEsriPlaceholderTile(image, scratchCtx) {
  scratchCtx.drawImage(image, 0, 0, TILE_SIZE, TILE_SIZE);
  const samplePoints = [
    [2, 2],
    [TILE_SIZE - 3, 2],
    [2, TILE_SIZE - 3],
    [TILE_SIZE - 3, TILE_SIZE - 3],
    [TILE_SIZE >> 1, 8],
  ];
  for (const [px, py] of samplePoints) {
    const d = scratchCtx.getImageData(px, py, 1, 1).data;
    if (Math.abs(d[0] - 204) > 2 || Math.abs(d[1] - 204) > 2 || Math.abs(d[2] - 204) > 2) {
      return false;
    }
  }
  return true;
}

export class TileManager {
  constructor({ camera, globe, uniforms, renderer, params, statusElement }) {
    this.camera = camera;
    this.globe = globe;
    this.uniforms = uniforms;
    this.params = params;
    this.statusElement = statusElement;
    this.mobile = isMobileDevice();
    this.maxAtlasTiles = this.mobile ? 24 : 96;
    this.maxCacheEntries = this.mobile ? 64 : 320;
    this.maxTextureSize = Math.min(renderer.capabilities.maxTextureSize || 4096, this.mobile ? 2048 : 8192);
    this.maxAnisotropy = this.mobile ? 1 : Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.cache = new Map();
    this.pending = new Map();
    this.active = new Map();
    this.lastUpdate = 0;
    this.lastCameraKey = '';
    const scratchCanvas = document.createElement('canvas');
    scratchCanvas.width = TILE_SIZE;
    scratchCanvas.height = TILE_SIZE;
    this._scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });

    const satellite = TILE_SOURCES.satellite;
    loadImage(satellite.url(0, 0, 0))
      .then(image => {
        const texture = new THREE.Texture(image);
        texture.encoding = THREE.sRGBEncoding;
        texture.anisotropy = this.maxAnisotropy;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        texture.needsUpdate = true;
        this.uniforms.uBaseDayAtlas.value = texture;
        this.uniforms.uBaseDayEnabled.value = 1;
      })
      .catch(() => {});
  }

  update(time = performance.now()) {
    const enabled = this.params.dynamicTiles;
    this.uniforms.uDayEnabled.value = enabled && this.active.has('satellite') ? 1 : 0;
    this.uniforms.uDayOpacity.value = this.params.satelliteMix;
    this.uniforms.uTerrainEnabled.value = enabled && this.active.has('terrain') ? 1 : 0;

    if (!enabled) {
      if (this.enabled !== false) this.setStatus('Local maps', false, 0);
      this.enabled = false;
      return;
    }
    if (this.enabled === false) {
      this.lastCameraKey = '';
      const active = this.active.get('satellite');
      if (active) this.setStatus(`Esri imagery · z${active.region.z}`, false, active.region.z);
    }
    this.enabled = true;
    if (time - this.lastUpdate < 220) return;
    this.lastUpdate = time;

    const p = this.camera.position;
    const cameraKey = `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}/${this.globe.rotation.y.toFixed(4)}`;
    if (cameraKey === this.lastCameraKey) return;
    this.lastCameraKey = cameraKey;

    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const satelliteZoom = zoomForCamera(
      this.camera,
      this.globe,
      viewport.height,
      TILE_SOURCES.satellite,
      this.mobile,
    );
    const region = visibleRegion(this.camera, this.globe, satelliteZoom, viewport, this.maxAtlasTiles, {
      padding: this.mobile ? 0.5 : 0.45,
      maxTextureSize: this.maxTextureSize,
      tileSize: TILE_SIZE,
    });
    if (!region) return;

    this.request('satellite', region, TILE_SOURCES.satellite);

    const terrain = TILE_SOURCES.terrain;
    if (terrain.apiKey) {
      const terrainZoom = Math.min(satelliteZoom, terrain.maxZoom);
      const terrainRegion = visibleRegion(
        this.camera,
        this.globe,
        terrainZoom,
        viewport,
        this.mobile ? 8 : 16,
        { padding: 0.35, maxTextureSize: this.maxTextureSize, tileSize: terrain.tileSize },
      );
      if (terrainRegion) this.request('terrain', terrainRegion, terrain);
    }
  }

  cachedTile(source, z, x, y) {
    const wrappedX = wrappedTileX(x, z);
    const key = `${source.name}/${z}/${wrappedX}/${y}`;
    if (this.cache.has(key)) {
      const value = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, value);
      return value;
    }

    const request = loadImage(source.url(z, wrappedX, y, source.apiKey));
    this.cache.set(key, request);
    request.catch(() => this.cache.delete(key));
    this.trimCache();
    return request;
  }

  trimCache() {
    while (this.cache.size > this.maxCacheEntries) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }

  async request(layer, region, source) {
    if (this.pending.get(layer) === region.key) return;
    this.pending.set(layer, region.key);
    this.setStatus(`Loading z${region.z} tiles…`, true, region.z);

    const isTerrain = layer === 'terrain';
    const tileSize = isTerrain ? source.tileSize : TILE_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = region.width * tileSize;
    canvas.height = region.height * tileSize;
    const context = canvas.getContext('2d');
    const elevations = isTerrain ? new Float32Array(canvas.width * canvas.height).fill(NaN) : null;
    const jobs = [];

    for (let row = 0; row < region.height; row += 1) {
      for (let column = 0; column < region.width; column += 1) {
        const x = region.x + column;
        const y = region.y + row;
        jobs.push(
          this.cachedTile(source, region.z, x, y)
            .then(async image => {
              if (isTerrain) {
                const decoded = decodeTerrainTile(image, tileSize);
                for (let tileRow = 0; tileRow < tileSize; tileRow += 1) {
                  const sourceStart = tileRow * tileSize;
                  const targetStart = (row * tileSize + tileRow) * canvas.width + column * tileSize;
                  elevations.set(decoded.subarray(sourceStart, sourceStart + tileSize), targetStart);
                }
                return true;
              }

              if (region.z > ESRI_OCEAN_FALLBACK_Z && isEsriPlaceholderTile(image, this._scratchCtx)) {
                const shift = region.z - ESRI_OCEAN_FALLBACK_Z;
                const scale = 1 << shift;
                const wx = wrappedTileX(x, region.z);
                const parentX = wx >> shift;
                const parentY = y >> shift;
                try {
                  const parentImg = await this.cachedTile(source, ESRI_OCEAN_FALLBACK_Z, parentX, parentY);
                  const subSize = tileSize / scale;
                  const sx = (wx - (parentX << shift)) * subSize;
                  const sy = (y - (parentY << shift)) * subSize;
                  context.drawImage(
                    parentImg,
                    sx,
                    sy,
                    subSize,
                    subSize,
                    column * tileSize,
                    row * tileSize,
                    tileSize,
                    tileSize,
                  );
                  return true;
                } catch {
                  // Fall through to drawing the original tile if parent fetch fails
                }
              }

              context.drawImage(image, column * tileSize, row * tileSize, tileSize, tileSize);
              return true;
            })
            .catch(() => false),
        );
      }
    }

    const results = await Promise.all(jobs);
    if (this.pending.get(layer) !== region.key) return;
    if (!results.some(Boolean)) {
      this.pending.delete(layer);
      this.setStatus('Tile service unavailable — local maps active', false, region.z);
      return;
    }

    const outputCanvas = isTerrain
      ? createHillshadeAtlas(elevations, canvas.width, canvas.height, region.z, tileSize)
      : canvas;
    const texture = new THREE.CanvasTexture(outputCanvas);
    texture.encoding = isTerrain ? THREE.LinearEncoding : THREE.sRGBEncoding;
    texture.anisotropy = this.maxAnisotropy;
    // Disabling mipmaps eliminates the ±180° wrap mipmap-LOD seam and saves 33% atlas VRAM
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;

    this.apply(layer, texture, region);
    const loaded = results.filter(Boolean).length;
    this.setStatus(`${source.name} · z${region.z} · ${loaded}/${results.length} tiles`, false, region.z);
  }

  apply(layer, texture, region) {
    const previous = this.active.get(layer);
    this.active.set(layer, { texture, region });
    const prefix = layer === 'terrain' ? 'uTerrain' : 'uDay';
    this.uniforms[`${prefix}Atlas`].value = texture;
    this.uniforms[`${prefix}Bounds`].value.set(region.x, region.y, region.width, region.height);
    this.uniforms[`${prefix}Zoom`].value = region.z;
    this.uniforms[`${prefix}Enabled`].value = 1;

    if (previous) previous.texture.dispose();
    this.setStatus(`${layer === 'terrain' ? 'MapTiler hillshade' : 'Esri imagery'} · z${region.z}`, false, region.z);
  }

  setStatus(message, loading, zoom) {
    if (!this.statusElement) return;
    this.statusElement.textContent = message;
    this.statusElement.dataset.state = loading ? 'loading' : 'ready';
    this.statusElement.dataset.zoom = String(zoom);
  }
}
