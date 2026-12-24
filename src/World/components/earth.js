import * as THREE from 'three';
import { TileManager } from '../systems/tiles/TileManager.js';
import { createGlobeMaterial } from './globeMaterial.js';
import { isMobileDevice } from '../systems/deviceTier.js';
import {
  clampTimeMs,
  fetchCmemsCapabilities,
  formatWmtsTime,
  loadCmemsWindRaster,
  resolveDatasetForTime,
} from '../systems/cmemsRaster.js';
import {
  fetchCmemsWaveCapabilities,
  loadCmemsWaveRaster,
  resolveWaveDatasetForTime,
  snapWaveTimeMs,
} from '../systems/cmemsWaveRaster.js';
import {
  fetchCmemsPhysicsCapabilities,
  formatWmtsDay,
  loadCmemsPhysicsRaster,
  resolvePhysicsDatasetForTime,
  snapPhysicsDayMs,
} from '../systems/cmemsPhysicsRaster.js';
import {
  computeCameraGeoFocus,
  pickRegionalModel,
  resolveRegionalDatasetForTime,
} from '../systems/regionalModels.js';
import {
  loadRegionalPhysicsRaster,
  loadRegionalWaveRaster,
  loadRegionalWindRaster,
} from '../systems/regionalWmts.js';
import { WindParticles } from './windParticles.js';
import { WaveField, syncWaveLegendDom } from './waveField.js';
import {
  OceanScalarField,
  getPaletteForOcean,
  renderOceanLegendBar,
} from './oceanScalarField.js';
import {
  CLOUDS_SHELL_RADIUS,
  EARTH_RADIUS,
  WAVE_CREST_RADIUS,
  WAVE_HEIGHT_RADIUS,
  WIND_SHELL_RADIUS,
} from './camera.js';

const MAX_RASTER_CACHE = 24;
const MAX_REGIONAL_CACHE = 16;
const textureLoader = new THREE.TextureLoader();

function formatUtcStamp(ms) {
  if (!Number.isFinite(ms)) return 'latest NRT';
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}Z`;
}

function setSubtitle(text) {
  const el = document.getElementById('info-subtitle');
  if (el) el.textContent = text;
}

function lruGet(cache, key) {
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function lruSet(cache, key, raster, activeRaster, limit = MAX_RASTER_CACHE) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, raster);
  while (cache.size > limit) {
    const oldestKey = cache.keys().next().value;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldest && oldest !== activeRaster && oldest.texture) {
      oldest.texture.dispose();
    }
  }
}

class Earth {
  constructor(params, renderer) {
    this.params = params;
    this.renderer = renderer;
    this.mobile = isMobileDevice();
    this.cloudsLoaded = false;
    this.sphereCloudsMesh = null;

    this.caps = null;
    this.windCaps = null;
    this.waveCaps = null;
    this.physicsCaps = { temperature: null, salinity: null };
    this.activeTimeMs = null;

    this.activeRegion = null;
    this.activeRegionalMeta = null; // metadata of currently mounted regional ocean overlay
    this.cameraVisDeg = 60;
    this.cameraFocusLat = 38;
    this.cameraFocusLon = -12;
    this._lastFocusCheckMs = 0;
    this._regionalLonCenter = 0;

    this.windRaster = null;
    this.waveRaster = null;
    this.physicsRaster = null;
    this.regOceanRaster = null;
    this.regWindRaster = null;

    this.windCache = new Map();
    this.waveCache = new Map();
    this.physicsCache = new Map();
    this.regOceanCache = new Map();
    this.regWindCache = new Map();

    this._windSeq = 0;
    this._waveSeq = 0;
    this._physicsSeq = 0;
    this._regOceanSeq = 0;
    this._regWindSeq = 0;

    this._windAbort = null;
    this._waveAbort = null;
    this._physicsAbort = null;
    this._regOceanAbort = null;
    this._regWindAbort = null;

    this._windTimer = null;
    this._waveTimer = null;
    this._physicsTimer = null;
    this._regTimer = null;

    this._windLoading = false;
    this._waveLoading = false;
    this._physicsLoading = false;
    this._regLoading = false;
    this._windOutOfRange = false;
    this._activeWaveKey = null;
    this._activePhysicsKey = null;
    this._activeRegOceanKey = null;
    this._activeRegWindKey = null;
    this._onLoadingChange = null;
    this.onLayerVisibilityChange = null;

    const atmoShader = {
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      lights: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.common,
        THREE.UniformsLib.lights,
      ]),
      vertexShader: [
        'varying vec3 vViewPosition;',
        'varying vec3 vNormal;',
        'void main() {',
        THREE.ShaderChunk.beginnormal_vertex,
        THREE.ShaderChunk.defaultnormal_vertex,
        '  vNormal = normalize( transformedNormal );',
        '  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );',
        '  vViewPosition = -mvPosition.xyz;',
        '  gl_Position = projectionMatrix * mvPosition;',
        '}',
      ].join('\n'),
      fragmentShader: [
        THREE.ShaderChunk.common,
        THREE.ShaderChunk.bsdfs,
        THREE.ShaderChunk.lights_pars_begin,
        THREE.ShaderChunk.lights_phong_pars_fragment,
        'void main() {',
        '  vec3 normal = normalize( -vNormal );',
        '  vec3 viewPosition = normalize( vViewPosition );',
        '  vec3 dirDiffuse = vec3( 0.0 );',
        '  #if NUM_DIR_LIGHTS > 0',
        '  for( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {',
        '    vec4 lDirection = viewMatrix * vec4( directionalLights[i].direction, 0.0 );',
        '    vec3 dirVector = normalize( lDirection.xyz );',
        '    float dotProduct = dot( viewPosition, dirVector );',
        '    dotProduct = 1.0 * max( dotProduct, 0.0 ) + (1.0 - max( -dot( normal, dirVector ), 0.0 ));',
        '    dotProduct *= dotProduct;',
        '    dirDiffuse += max( 0.5 * dotProduct, 0.0 ) * directionalLights[i].color;',
        '  }',
        '  #endif',
        '  float viewDot = abs(dot( normal, viewPosition ));',
        '  viewDot = clamp( pow( viewDot + 0.6, 10.0 ), 0.0, 1.0 );',
        '  vec3 color = vec3( 0.05, 0.09, 0.13 ) * dirDiffuse;',
        '  gl_FragColor = vec4( color, viewDot );',
        '}',
      ].join('\n'),
    };

    const earthAtmoMat = new THREE.ShaderMaterial(atmoShader);
    const globeMaterial = createGlobeMaterial(params);
    this.tileUniforms = globeMaterial.uniforms;

    const segW = this.mobile ? 128 : 192;
    const segH = this.mobile ? 96 : 128;
    this.earthGeo = new THREE.SphereBufferGeometry(EARTH_RADIUS, segW, segH);
    this.sphereMesh = new THREE.Mesh(this.earthGeo, globeMaterial.material);

    this.loadSpec();
    this.loadTerrain();

    this.earthDay = textureLoader.load('./textures/planets/earth_day_2048.jpg');
    this.earthDay.encoding = THREE.sRGBEncoding;
    if (this.mobile) {
      this.earthDay.generateMipmaps = false;
      this.earthDay.minFilter = THREE.LinearFilter;
    }
    this.sphereMesh.material.map = this.earthDay;
    this.tileUniforms.uDayMap.value = this.earthDay;

    const atmoGeo = new THREE.SphereBufferGeometry(EARTH_RADIUS * 1.03, 48, 32);
    this.sphereAtmoMesh = new THREE.Mesh(atmoGeo, earthAtmoMat);
    this.sphereAtmoMesh.renderOrder = 5;

    // Layer order: Earth(0) < OceanScalar/WaveHeight(1) < WaveCrests(2) < Wind(3, always on top) < Clouds(4) < Atmo(5)
    this.oceanScalarField = new OceanScalarField({
      radius: WAVE_HEIGHT_RADIUS,
      params: this.params,
    });
    this.sphereMesh.add(this.oceanScalarField.mesh);

    this.waveField = new WaveField({
      renderer: this.renderer,
      heightRadius: WAVE_HEIGHT_RADIUS,
      crestRadius: WAVE_CREST_RADIUS,
      params: this.params,
    });
    this.waveField.addTo(this.sphereMesh);

    this.windParticles = new WindParticles({
      renderer: this.renderer,
      radius: WIND_SHELL_RADIUS,
      params: this.params,
    });
    this.sphereMesh.add(this.windParticles.mesh);
  }

  _emitLoading() {
    if (this._onLoadingChange) {
      this._onLoadingChange(
        this._windLoading || this._waveLoading || this._physicsLoading || this._regLoading,
      );
    }
  }

  syncLayerUi() {
    const windLegend = document.getElementById('wind-legend');
    if (windLegend) {
      windLegend.hidden =
        this._windOutOfRange || !this.params.showWind || this.params.windStyle !== 'speed';
    }

    const oceanLegend = document.getElementById('ocean-legend');
    if (oceanLegend) {
      const layer = this.params.oceanLayer;
      if (layer === 'waves' && this.params.showWaveHeight) {
        syncWaveLegendDom();
        oceanLegend.hidden = false;
      } else if (layer === 'temperature' || layer === 'salinity') {
        const regForPal =
          this.activeRegionalMeta && this.activeRegionalMeta.kind === layer
            ? this.activeRegion
            : null;
        renderOceanLegendBar(getPaletteForOcean(layer, regForPal));
        oceanLegend.hidden = false;
      } else {
        oceanLegend.hidden = true;
      }
    }

    this._updateSubtitle();
    if (this.onLayerVisibilityChange) this.onLayerVisibilityChange();
  }

  _updateSubtitle() {
    if (this.activeTimeMs == null) return;
    const stamp = formatUtcStamp(this.activeTimeMs);
    if (this._windLoading || this._waveLoading || this._physicsLoading) {
      setSubtitle(`Loading Copernicus Marine fields · ${stamp}…`);
      return;
    }

    const parts = [];
    if (this.params.showWind && !this._windOutOfRange && this.windCaps) {
      const wDs = resolveDatasetForTime(this.activeTimeMs, this.windCaps);
      parts.push(`Wind ${wDs.id.toUpperCase()}`);
    }

    const layer = this.params.oceanLayer;
    const regMeta = this.activeRegionalMeta;
    if (layer === 'waves' && (this.params.showWaves || this.params.showWaveHeight) && this.waveCaps) {
      if (regMeta && regMeta.layerKind === 'waves') {
        parts.push(`${regMeta.regionShort} Waves ${regMeta.tier} (${regMeta.resolution})`);
      } else {
        const waveMs = snapWaveTimeMs(this.activeTimeMs, this.waveCaps);
        const wavDs = resolveWaveDatasetForTime(waveMs, this.waveCaps);
        parts.push(this._windOutOfRange ? 'Wave Forecast' : `Waves ${wavDs.id.toUpperCase()}`);
      }
    } else if (layer === 'temperature' || layer === 'salinity') {
      const name = layer === 'temperature' ? 'SST' : 'SSS';
      if (regMeta && regMeta.layerKind === layer) {
        parts.push(`${regMeta.regionShort} ${name} ${regMeta.tier} (${regMeta.resolution})`);
      } else {
        const pCaps = this.physicsCaps[layer];
        const dayMs = snapPhysicsDayMs(this.activeTimeMs, pCaps);
        const pDs = resolvePhysicsDatasetForTime(layer, dayMs, pCaps);
        parts.push(`${name} ${pDs.id.toUpperCase()}`);
      }
    }

    const label = parts.length ? `CMEMS ${parts.join(' + ')}` : 'Copernicus Marine';
    setSubtitle(`${label} · ${stamp}`);
  }

  updateRegionalFocus(camera, now = performance.now()) {
    if (!camera || !this.caps) return;
    if (now - this._lastFocusCheckMs < 240) return;
    this._lastFocusCheckMs = now;

    const focus = computeCameraGeoFocus(camera, this.sphereMesh, EARTH_RADIUS);
    this.cameraVisDeg = focus.visDeg;
    this.cameraFocusLat = focus.lat;
    this.cameraFocusLon = focus.lon;

    const prevId = this.activeRegion ? this.activeRegion.id : null;
    const nextRegion = pickRegionalModel(focus.lat, focus.lon, focus.visDeg, prevId);
    const nextId = nextRegion ? nextRegion.id : null;

    const lonShifted =
      nextRegion &&
      nextRegion.windowedLon &&
      prevId === nextId &&
      Math.abs(focus.lon - this._regionalLonCenter) > 16;

    if (nextId === prevId && !lonShifted) return;

    this.activeRegion = nextRegion;
    this._regionalLonCenter = focus.lon;

    if (!nextRegion) {
      this._clearRegionalOverlays();
      this.syncLayerUi();
      return;
    }

    this._scheduleRegionalLoad();
  }

  _clearRegionalOverlays() {
    this._regOceanSeq++;
    this._regWindSeq++;
    if (this._regTimer) {
      clearTimeout(this._regTimer);
      this._regTimer = null;
    }
    if (this._regOceanAbort) {
      this._regOceanAbort.abort();
      this._regOceanAbort = null;
    }
    if (this._regWindAbort) {
      this._regWindAbort.abort();
      this._regWindAbort = null;
    }
    this._regLoading = false;
    this._activeRegOceanKey = null;
    this._activeRegWindKey = null;
    this.activeRegionalMeta = null;
    this.waveField.clearRegionalRaster();
    this.oceanScalarField.clearRegionalRaster();
    this.windParticles.clearRegionalRaster();
    this._emitLoading();
  }

  _scheduleRegionalLoad({ immediate = false } = {}) {
    if (this._regTimer) {
      clearTimeout(this._regTimer);
      this._regTimer = null;
    }
    if (!this.activeRegion || this.activeTimeMs == null) return;
    if (immediate) {
      this._loadRegionalForCurrentState();
    } else {
      this._regTimer = setTimeout(() => {
        this._regTimer = null;
        this._loadRegionalForCurrentState();
      }, 180);
    }
  }

  async _loadRegionalForCurrentState() {
    const region = this.activeRegion;
    const timeMs = this.activeTimeMs;
    if (!region || timeMs == null) return;

    await Promise.all([
      this._loadRegionalOcean(region, this.params.oceanLayer, timeMs),
      this._loadRegionalWind(region, timeMs),
    ]);
  }

  async _loadRegionalOcean(region, layerKind, timeMs) {
    if (layerKind !== 'waves' && layerKind !== 'temperature' && layerKind !== 'salinity') {
      this.activeRegionalMeta = null;
      this.waveField.clearRegionalRaster();
      this.oceanScalarField.clearRegionalRaster();
      this._regLoading = false;
      this._emitLoading();
      this.syncLayerUi();
      return;
    }

    const seq = ++this._regOceanSeq;
    if (this._regOceanAbort) {
      this._regOceanAbort.abort();
      this._regOceanAbort = null;
    }

    this._regLoading = true;
    this._emitLoading();

    try {
      const resolved = await resolveRegionalDatasetForTime(region, layerKind, timeMs);
      if (seq !== this._regOceanSeq) return;

      if (!resolved) {
        // Selected date lies outside regional model horizon -> cleanly keep Global
        this.activeRegionalMeta = null;
        this._activeRegOceanKey = null;
        this.waveField.clearRegionalRaster();
        this.oceanScalarField.clearRegionalRaster();
        this._regLoading = false;
        this._emitLoading();
        this.syncLayerUi();
        return;
      }

      const lonTag = region.windowedLon ? `@${Math.round(this._regionalLonCenter / 15) * 15}` : '';
      const key = `${region.id}${lonTag}:${layerKind}:${resolved.spec.datasetId}:${resolved.snappedMs}`;

      if (this._activeRegOceanKey === key && this.regOceanRaster) {
        this._regLoading = false;
        this._emitLoading();
        this.syncLayerUi();
        return;
      }

      const cached = lruGet(this.regOceanCache, key);
      if (cached) {
        this._applyRegionalOcean(cached, region, layerKind, key);
        this._regLoading = false;
        this._emitLoading();
        this.syncLayerUi();
        return;
      }

      const controller = new AbortController();
      this._regOceanAbort = controller;

      const raster =
        layerKind === 'waves'
          ? await loadRegionalWaveRaster({
              region,
              resolved,
              focusLon: this._regionalLonCenter,
              signal: controller.signal,
            })
          : await loadRegionalPhysicsRaster({
              region,
              kind: layerKind,
              resolved,
              focusLon: this._regionalLonCenter,
              signal: controller.signal,
            });

      if (seq !== this._regOceanSeq) {
        raster.texture.dispose();
        return;
      }

      this._regOceanAbort = null;
      lruSet(this.regOceanCache, key, raster, this.regOceanRaster, MAX_REGIONAL_CACHE);
      this._applyRegionalOcean(raster, region, layerKind, key);
      this._regLoading = false;
      this._emitLoading();
      this.syncLayerUi();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (seq !== this._regOceanSeq) return;
      this._regOceanAbort = null;
      this._regLoading = false;
      this.activeRegionalMeta = null;
      this.waveField.clearRegionalRaster();
      this.oceanScalarField.clearRegionalRaster();
      console.warn(`Earth: regional ${region.shortName} ${layerKind} unavailable, keeping global`, error);
      this._emitLoading();
      this.syncLayerUi();
    }
  }

  _applyRegionalOcean(raster, region, layerKind, key) {
    this._activeRegOceanKey = key;
    this.regOceanRaster = raster;
    this.activeRegionalMeta = {
      ...raster.metadata,
      layerKind,
      kind: layerKind,
    };
    if (layerKind === 'waves') {
      this.oceanScalarField.clearRegionalRaster();
      this.waveField.setRegionalRaster(raster);
    } else {
      this.waveField.clearRegionalRaster();
      this.oceanScalarField.setRegionalRaster(raster, region);
    }
  }

  async _loadRegionalWind(region, timeMs) {
    if (!this.windCaps || this._windOutOfRange) {
      this.windParticles.clearRegionalRaster();
      return;
    }

    const ds = resolveDatasetForTime(timeMs, this.windCaps);
    const lonTag = region.windowedLon ? `@${Math.round(this._regionalLonCenter / 15) * 15}` : '';
    const key = `${region.id}${lonTag}:${ds.id}:${formatWmtsTime(timeMs)}`;

    if (this._activeRegWindKey === key && this.regWindRaster) return;

    const seq = ++this._regWindSeq;
    if (this._regWindAbort) {
      this._regWindAbort.abort();
      this._regWindAbort = null;
    }

    const cached = lruGet(this.regWindCache, key);
    if (cached) {
      this._activeRegWindKey = key;
      this.regWindRaster = cached;
      this.windParticles.setRegionalRaster(cached);
      return;
    }

    const controller = new AbortController();
    this._regWindAbort = controller;

    try {
      const raster = await loadRegionalWindRaster({
        region,
        windDatasetPath: ds.path,
        timeMs,
        focusLon: this._regionalLonCenter,
        signal: controller.signal,
      });
      if (seq !== this._regWindSeq) {
        raster.texture.dispose();
        return;
      }
      this._regWindAbort = null;
      this._activeRegWindKey = key;
      lruSet(this.regWindCache, key, raster, this.regWindRaster, MAX_REGIONAL_CACHE);
      this.regWindRaster = raster;
      this.windParticles.setRegionalRaster(raster);
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (seq !== this._regWindSeq) return;
      this._regWindAbort = null;
      this.windParticles.clearRegionalRaster();
    }
  }

  async setOceanLayer(layer) {
    this.params.oceanLayer = layer;
    this.activeRegionalMeta = null;
    this._activeRegOceanKey = null;
    this.waveField.clearRegionalRaster();
    this.oceanScalarField.clearRegionalRaster();
    this.syncLayerUi();
    if (this.activeTimeMs == null) return;

    const jobs = [];
    if (layer === 'waves') {
      jobs.push(this._loadWaveForTime(this.activeTimeMs));
    } else if (layer === 'temperature' || layer === 'salinity') {
      jobs.push(this._loadPhysicsForTime(layer, this.activeTimeMs));
    } else {
      this._waveLoading = false;
      this._physicsLoading = false;
      this._emitLoading();
      this._updateSubtitle();
    }

    if (this.activeRegion && (layer === 'waves' || layer === 'temperature' || layer === 'salinity')) {
      jobs.push(this._loadRegionalOcean(this.activeRegion, layer, this.activeTimeMs));
    }

    await Promise.all(jobs);
  }

  async initMeteo({ requestedMs = null, onReady = null, onLoadingChange = null } = {}) {
    this._onLoadingChange = onLoadingChange;
    this._windLoading = true;
    this._waveLoading = this.params.oceanLayer === 'waves';
    this._physicsLoading =
      this.params.oceanLayer === 'temperature' || this.params.oceanLayer === 'salinity';
    this._emitLoading();
    setSubtitle('Loading Copernicus Marine ocean & wind fields…');

    try {
      const [windCapsRes, waveCapsRes] = await Promise.allSettled([
        fetchCmemsCapabilities(),
        fetchCmemsWaveCapabilities(),
      ]);

      this.windCaps = windCapsRes.status === 'fulfilled' ? windCapsRes.value : null;
      this.waveCaps = waveCapsRes.status === 'fulfilled' ? waveCapsRes.value : null;

      if (!this.windCaps && !this.waveCaps) {
        throw new Error('Both wind and wave WMTS capabilities failed');
      }

      const minMs = this.windCaps ? this.windCaps.minMs : this.waveCaps.minMs;
      const windMaxMs = this.windCaps ? this.windCaps.maxMs : -Infinity;
      const waveMaxMs = this.waveCaps ? this.waveCaps.maxMs : -Infinity;
      const maxMs = Math.max(windMaxMs, waveMaxMs);
      const latestMs = this.windCaps ? this.windCaps.latestMs : this.waveCaps.latestMs;

      this.caps = {
        minMs,
        maxMs,
        latestMs,
        windMaxMs,
        nrtStartMs: this.windCaps ? this.windCaps.nrtStartMs : Infinity,
        waveAnfcStartMs: this.waveCaps ? this.waveCaps.anfcStartMs : Infinity,
        nrt: this.windCaps?.nrt || null,
        my: this.windCaps?.my || null,
      };

      const targetMs = requestedMs != null ? clampTimeMs(requestedMs, this.caps) : latestMs;
      if (onReady) onReady(this.caps, targetMs);
      this.syncLayerUi();
      await this.setTime(targetMs);
    } catch (error) {
      console.error('Earth: failed to initialize Copernicus Marine layers', error);
      this._windLoading = false;
      this._waveLoading = false;
      this._physicsLoading = false;
      this._emitLoading();
      setSubtitle('Failed to load Copernicus Marine layers');
    }
  }

  async setTime(timeMs, { isRapid = false } = {}) {
    if (!this.caps) return;
    const targetMs = clampTimeMs(timeMs, this.caps);
    this.activeTimeMs = targetMs;

    const jobs = [this._loadWindForTime(targetMs, { isRapid })];
    const layer = this.params.oceanLayer;
    if (layer === 'waves') {
      jobs.push(this._loadWaveForTime(targetMs, { isRapid }));
    } else if (layer === 'temperature' || layer === 'salinity') {
      jobs.push(this._loadPhysicsForTime(layer, targetMs, { isRapid }));
    }

    if (this.activeRegion) {
      this._scheduleRegionalLoad({ immediate: !isRapid });
    }

    await Promise.all(jobs);
  }

  async _loadWindForTime(targetMs, { isRapid = false } = {}) {
    if (!this.windCaps) {
      this._windLoading = false;
      this._windOutOfRange = true;
      this.windParticles.setAvailable(false);
      this._emitLoading();
      return;
    }

    const seq = ++this._windSeq;
    const wasInFlight = Boolean(this._windAbort || this._windTimer);
    if (this._windTimer) {
      clearTimeout(this._windTimer);
      this._windTimer = null;
    }
    if (this._windAbort) {
      this._windAbort.abort();
      this._windAbort = null;
    }

    if (targetMs > this.windCaps.maxMs || targetMs < this.windCaps.minMs) {
      this._windOutOfRange = true;
      this._windLoading = false;
      this.windParticles.setAvailable(false);
      this.windParticles.clearRegionalRaster();
      this._emitLoading();
      this.syncLayerUi();
      return;
    }

    this._windOutOfRange = false;
    this.windParticles.setAvailable(true);
    this.syncLayerUi();

    const dataset = resolveDatasetForTime(targetMs, this.windCaps);
    const key = `${dataset.id}:${formatWmtsTime(targetMs)}`;
    const cached = lruGet(this.windCache, key);
    if (cached) {
      this.windRaster = cached;
      this.windParticles.setRaster(cached);
      this._windLoading = false;
      this._emitLoading();
      this._updateSubtitle();
      return;
    }

    this._windLoading = true;
    this._emitLoading();
    this._updateSubtitle();

    const delay = isRapid || wasInFlight ? 150 : 0;
    if (delay > 0) {
      await new Promise(resolve => {
        this._windTimer = setTimeout(() => {
          this._windTimer = null;
          resolve();
        }, delay);
      });
      if (seq !== this._windSeq) return;
    }

    const controller = new AbortController();
    this._windAbort = controller;

    try {
      const raster = await loadCmemsWindRaster({
        timeMs: targetMs,
        caps: this.windCaps,
        signal: controller.signal,
      });
      if (seq !== this._windSeq) {
        raster.texture.dispose();
        return;
      }
      this._windAbort = null;
      lruSet(this.windCache, key, raster, this.windRaster);
      this.windRaster = raster;
      this.windParticles.setRaster(raster);
      this._windLoading = false;
      this._emitLoading();
      this._updateSubtitle();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (seq !== this._windSeq) return;
      this._windAbort = null;
      this._windLoading = false;
      console.error(`Earth: failed to load wind for ${formatWmtsTime(targetMs)}`, error);
      this._emitLoading();
      this._updateSubtitle();
    }
  }

  async _loadWaveForTime(targetMs, { isRapid = false } = {}) {
    if (!this.waveCaps) {
      this._waveLoading = false;
      this._emitLoading();
      return;
    }

    const waveMs = snapWaveTimeMs(targetMs, this.waveCaps);
    const dataset = resolveWaveDatasetForTime(waveMs, this.waveCaps);
    const key = `${dataset.id}:${formatWmtsTime(waveMs)}`;

    if (this.waveRaster && this._activeWaveKey === key) {
      this._waveLoading = false;
      this._emitLoading();
      this._updateSubtitle();
      return;
    }

    const seq = ++this._waveSeq;
    const wasInFlight = Boolean(this._waveAbort || this._waveTimer);
    if (this._waveTimer) {
      clearTimeout(this._waveTimer);
      this._waveTimer = null;
    }
    if (this._waveAbort) {
      this._waveAbort.abort();
      this._waveAbort = null;
    }

    const cached = lruGet(this.waveCache, key);
    if (cached) {
      this._activeWaveKey = key;
      this.waveRaster = cached;
      this.waveField.setRaster(cached);
      this._waveLoading = false;
      this._emitLoading();
      this._updateSubtitle();
      return;
    }

    this._waveLoading = true;
    this._emitLoading();
    this._updateSubtitle();

    const delay = isRapid || wasInFlight ? 150 : 0;
    if (delay > 0) {
      await new Promise(resolve => {
        this._waveTimer = setTimeout(() => {
          this._waveTimer = null;
          resolve();
        }, delay);
      });
      if (seq !== this._waveSeq) return;
    }

    const controller = new AbortController();
    this._waveAbort = controller;

    try {
      const raster = await loadCmemsWaveRaster({
        timeMs: waveMs,
        caps: this.waveCaps,
        signal: controller.signal,
      });
      if (seq !== this._waveSeq) {
        raster.texture.dispose();
        return;
      }
      this._waveAbort = null;
      this._activeWaveKey = key;
      lruSet(this.waveCache, key, raster, this.waveRaster);
      this.waveRaster = raster;
      this.waveField.setRaster(raster);
      this._waveLoading = false;
      this._emitLoading();
      this._updateSubtitle();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (seq !== this._waveSeq) return;
      this._waveAbort = null;
      this._waveLoading = false;
      console.error(`Earth: failed to load waves for ${formatWmtsTime(waveMs)}`, error);
      this._emitLoading();
      this._updateSubtitle();
    }
  }

  async _loadPhysicsForTime(kind, targetMs, { isRapid = false } = {}) {
    const seq = ++this._physicsSeq;
    const wasInFlight = Boolean(this._physicsAbort || this._physicsTimer);
    if (this._physicsTimer) {
      clearTimeout(this._physicsTimer);
      this._physicsTimer = null;
    }
    if (this._physicsAbort) {
      this._physicsAbort.abort();
      this._physicsAbort = null;
    }

    this._physicsLoading = true;
    this._emitLoading();
    this._updateSubtitle();

    try {
      if (!this.physicsCaps[kind]) {
        this.physicsCaps[kind] = await fetchCmemsPhysicsCapabilities(kind);
        if (seq !== this._physicsSeq) return;
      }

      const pCaps = this.physicsCaps[kind];
      const dayMs = snapPhysicsDayMs(targetMs, pCaps);
      const dataset = resolvePhysicsDatasetForTime(kind, dayMs, pCaps);
      const key = `${kind}:${dataset.id}:${formatWmtsDay(dayMs)}`;

      if (this.physicsRaster && this._activePhysicsKey === key) {
        this._physicsLoading = false;
        this._emitLoading();
        this._updateSubtitle();
        return;
      }

      const cached = lruGet(this.physicsCache, key);
      if (cached) {
        this._activePhysicsKey = key;
        this.physicsRaster = cached;
        this.oceanScalarField.setRaster(
          cached,
          this.activeRegionalMeta?.kind === kind ? this.activeRegion : null,
        );
        this._physicsLoading = false;
        this._emitLoading();
        this._updateSubtitle();
        return;
      }

      const delay = isRapid || wasInFlight ? 150 : 0;
      if (delay > 0) {
        await new Promise(resolve => {
          this._physicsTimer = setTimeout(() => {
            this._physicsTimer = null;
            resolve();
          }, delay);
        });
        if (seq !== this._physicsSeq) return;
      }

      const controller = new AbortController();
      this._physicsAbort = controller;

      const raster = await loadCmemsPhysicsRaster({
        kind,
        timeMs: dayMs,
        caps: pCaps,
        signal: controller.signal,
      });
      if (seq !== this._physicsSeq) {
        raster.texture.dispose();
        return;
      }
      this._physicsAbort = null;
      this._activePhysicsKey = key;
      lruSet(this.physicsCache, key, raster, this.physicsRaster);
      this.physicsRaster = raster;
      this.oceanScalarField.setRaster(
        raster,
        this.activeRegionalMeta?.kind === kind ? this.activeRegion : null,
      );
      this._physicsLoading = false;
      this._emitLoading();
      this._updateSubtitle();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (seq !== this._physicsSeq) return;
      this._physicsAbort = null;
      this._physicsLoading = false;
      console.error(`Earth: failed to load ${kind}`, error);
      this._emitLoading();
      this._updateSubtitle();
    }
  }

  initializeTiles(camera) {
    this.tileManager = new TileManager({
      camera,
      globe: this.sphereMesh,
      material: this.sphereMesh.material,
      uniforms: this.tileUniforms,
      renderer: this.renderer,
      params: this.params,
      statusElement: document.getElementById('tile-status'),
    });
  }

  updateTiles() {
    if (this.tileManager) this.tileManager.update();
  }

  updateSunDirection(sunPosition, camera) {
    this.tileUniforms.uSunDirectionView.value
      .copy(sunPosition)
      .normalize()
      .transformDirection(camera.matrixWorldInverse);
  }

  updateMeteo(delta, camera, sunPosition) {
    if (this.oceanScalarField) {
      this.oceanScalarField.update(sunPosition, this.sphereMesh);
    }
    if (this.waveField) {
      this.waveField.update(delta, camera, sunPosition, this.sphereMesh);
    }
    // Wind always renders on top of every ocean layer
    if (this.windParticles) {
      this.windParticles.update(delta, camera, sunPosition, this.sphereMesh);
    }
  }

  _ensureClouds() {
    if (this.cloudsLoaded || !this._scene) return;
    this.cloudsLoaded = true;
    const clouds = textureLoader.load('./textures/planets/earth_clouds_2048.png');
    clouds.encoding = THREE.sRGBEncoding;
    if (this.mobile) {
      clouds.generateMipmaps = false;
      clouds.minFilter = THREE.LinearFilter;
    }
    const mat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      blending: THREE.NormalBlending,
      transparent: true,
      depthWrite: false,
      map: clouds,
    });
    const geo = new THREE.SphereBufferGeometry(CLOUDS_SHELL_RADIUS, 64, 48);
    this.sphereCloudsMesh = new THREE.Mesh(geo, mat);
    this.sphereCloudsMesh.renderOrder = 4;
    this._scene.add(this.sphereCloudsMesh);
  }

  updateClouds(params, camera) {
    if (params.showClouds) {
      this._ensureClouds();
      if (this.sphereCloudsMesh) {
        const dist = camera ? camera.position.length() : 800;
        const cloudAlpha = THREE.MathUtils.clamp((dist - 256.5) / (266 - 256.5), 0, 1);
        this.sphereCloudsMesh.material.opacity = cloudAlpha;
        this.sphereCloudsMesh.visible = cloudAlpha > 0.01;
        this.sphereCloudsMesh.rotation.y += params.earthRotation * 2;
        this.sphereCloudsMesh.rotation.z += params.earthRotation / 4;
      }
    } else if (this.sphereCloudsMesh) {
      this.sphereCloudsMesh.visible = false;
    }
  }

  loadSpec() {
    textureLoader.load('./textures/planets/earth_specular_2048.jpg', tex => {
      tex.encoding = THREE.sRGBEncoding;
      if (this.mobile) {
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
      }
      this.sphereMesh.material.specularMap = tex;
      this.sphereMesh.material.needsUpdate = true;
    });
  }

  loadTerrain() {
    textureLoader.load('./textures/planets/earth_normal_2048.jpg', tex => {
      if (this.mobile) {
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
      }
      this.sphereMesh.material.bumpMap = tex;
      this.sphereMesh.material.bumpScale = this.params.mapHeight;
      this.sphereMesh.material.needsUpdate = true;
    });
  }

  addToScene(scene) {
    this._scene = scene;
    scene.add(this.sphereMesh);
    scene.add(this.sphereAtmoMesh);
  }

  updateTextures(params, camera) {
    const dist = camera ? camera.position.length() : 800;
    const lowResFade = THREE.MathUtils.clamp((dist - 360) / (560 - 360), 0, 1);
    this.sphereMesh.material.bumpScale = params.mapHeight * lowResFade;
    this.sphereMesh.material.specular.setScalar(0.11 * lowResFade);
    this.tileUniforms.uTerrainStrength.value = params.mapHeight / 1.8;
  }
}

export { Earth };
