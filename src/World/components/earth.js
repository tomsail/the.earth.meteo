import * as THREE from 'three';
import { TileManager } from '../systems/tiles/TileManager.js';
import { createGlobeMaterial } from './globeMaterial.js';
import { isMobileDevice } from '../systems/deviceTier.js';
import {
  clampTimeMs,
  fetchCmemsCapabilities,
  formatWmtsTime,
  HOUR_MS,
  loadCmemsWindRaster,
  resolveDatasetForTime,
  snapToHourMs,
} from '../systems/cmemsRaster.js';
import {
  fetchWeatherNext3Capabilities,
  loadWeatherNext3PrecipCloudRaster,
  loadWeatherNext3WindRaster,
  resolveWeatherNext3Slot,
} from '../systems/weatherNext3.js';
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
import { Atmosphere } from './atmosphere.js';
import { CloudLayer, renderPrecipLegendBar } from './clouds.js';
import {
  EARTH_RADIUS,
  WAVE_CREST_RADIUS,
  WAVE_HEIGHT_RADIUS,
  WIND_SHELL_RADIUS,
} from './camera.js';

const MAX_RASTER_CACHE = 24;
const MAX_REGIONAL_CACHE = 16;
const MAX_WN3_CACHE = 8;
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
    this.cloudLayer = null;
    this.staticCloudTexture = null;
    this.precipCloudRaster = null;
    this._invEarthQuat = new THREE.Quaternion();
    this._sunDirNorm = new THREE.Vector3(1, 0, 0);

    this.caps = null;
    this.windCaps = null;
    this.waveCaps = null;
    this.wn3Caps = null;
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
    this.wn3WindCache = new Map();
    this.wn3PrecipCache = new Map();
    this.waveCache = new Map();
    this.physicsCache = new Map();
    this.regOceanCache = new Map();
    this.regWindCache = new Map();

    this._windSeq = 0;
    this._precipCloudSeq = 0;
    this._waveSeq = 0;
    this._physicsSeq = 0;
    this._regOceanSeq = 0;
    this._regWindSeq = 0;

    this._windAbort = null;
    this._precipCloudAbort = null;
    this._waveAbort = null;
    this._physicsAbort = null;
    this._regOceanAbort = null;
    this._regWindAbort = null;

    this._windTimer = null;
    this._precipCloudTimer = null;
    this._waveTimer = null;
    this._physicsTimer = null;
    this._regTimer = null;

    this._windLoading = false;
    this._precipCloudLoading = false;
    this._waveLoading = false;
    this._physicsLoading = false;
    this._regLoading = false;
    this._windOutOfRange = false;
    this._windIsForecast = false;
    this._windWn3Meta = null;
    this._precipCloudMeta = null;
    this._waveOutOfRange = false;
    this._activeWaveKey = null;
    this._activePrecipCloudKey = null;
    this._activePhysicsKey = null;
    this._activeRegOceanKey = null;
    this._activeRegWindKey = null;
    this._onLoadingChange = null;
    this._onCapsUpdate = null;
    this.onLayerVisibilityChange = null;

    const globeMaterial = createGlobeMaterial(params);
    this.tileUniforms = globeMaterial.uniforms;

    const segW = this.mobile ? 128 : 192;
    const segH = this.mobile ? 96 : 128;
    this.earthGeo = new THREE.SphereBufferGeometry(EARTH_RADIUS, segW, segH);
    this.sphereMesh = new THREE.Mesh(this.earthGeo, globeMaterial.material);

    this.loadSpec();
    this.loadTerrain();

    const texRes = this.mobile ? '2048' : '4096';
    this.earthDay = textureLoader.load(`./textures/planets/earth_day_${texRes}.jpg`);
    this.earthDay.encoding = THREE.sRGBEncoding;
    if (this.mobile) {
      this.earthDay.generateMipmaps = false;
      this.earthDay.minFilter = THREE.LinearFilter;
    }
    this.sphereMesh.material.map = this.earthDay;
    this.tileUniforms.uDayMap.value = this.earthDay;

    this.atmosphere = new Atmosphere(params);

    // Layer order: Earth(0) < OceanScalar/WaveHeight(1) < WaveCrests(2) < Wind(3) < Clouds(4) < InnerAtmo(5) < OuterAtmo(6)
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
        this._windLoading ||
          this._precipCloudLoading ||
          this._waveLoading ||
          this._physicsLoading ||
          this._regLoading,
      );
    }
  }

  _isForecastTime(timeMs) {
    return Boolean(this.windCaps && Number.isFinite(timeMs) && timeMs > this.windCaps.maxMs);
  }

  _wantsPrecipClouds(timeMs) {
    if (!this.params.showClouds || this.params.cloudMode === 'static') return false;
    if (!this.wn3Caps || !Number.isFinite(timeMs)) return false;
    if (!resolveWeatherNext3Slot(timeMs, this.wn3Caps)) return false;
    if (this.params.cloudMode === 'precip') return true;
    return this._isForecastTime(timeMs);
  }

  refreshCloudsMode() {
    if (this.activeTimeMs != null) {
      this._loadPrecipCloudsForTime(this.activeTimeMs);
    }
    this.syncLayerUi();
  }

  refreshWindVisibility() {
    if (this.params.showWind && this.activeTimeMs != null && this._isForecastTime(this.activeTimeMs)) {
      this._loadWindForTime(this.activeTimeMs);
    }
    this.syncLayerUi();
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
      if (layer === 'waves' && this.params.showWaveHeight && !this._waveOutOfRange) {
        syncWaveLegendDom();
        oceanLegend.hidden = false;
      } else if (layer === 'temperature' || layer === 'salinity') {
        const regForPal =
          this.activeRegionalMeta && this.activeRegionalMeta.kind === layer
            ? this.activeRegion
            : null;
        renderOceanLegendBar(getPaletteForOcean(layer, regForPal));
        oceanLegend.hidden = false;
      } else if (this.params.showClouds && this._precipCloudMeta) {
        renderPrecipLegendBar();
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
    if (this._windLoading || this._precipCloudLoading || this._waveLoading || this._physicsLoading) {
      const loadingSrc =
        this._windIsForecast || this._precipCloudLoading
          ? 'WeatherNext 3 forecast'
          : 'Copernicus Marine';
      setSubtitle(`Loading ${loadingSrc} fields · ${stamp}…`);
      return;
    }

    const wn3Parts = [];
    const cmemsParts = [];
    let leadSuffix = '';

    if (this.params.showWind && !this._windOutOfRange) {
      if (this._windIsForecast && this._windWn3Meta) {
        wn3Parts.push('Wind');
        leadSuffix = ` (+${this._windWn3Meta.leadHours}h)`;
      } else if (this.windCaps) {
        const wDs = resolveDatasetForTime(this.activeTimeMs, this.windCaps);
        cmemsParts.push(`Wind ${wDs.id.toUpperCase()}`);
      }
    }

    if (this.params.showClouds && this._precipCloudMeta) {
      wn3Parts.push('Precip Clouds');
      if (!leadSuffix) leadSuffix = ` (+${this._precipCloudMeta.leadHours}h)`;
    }

    const layer = this.params.oceanLayer;
    const regMeta = this.activeRegionalMeta;
    if (
      layer === 'waves' &&
      !this._waveOutOfRange &&
      (this.params.showWaves || this.params.showWaveHeight) &&
      this.waveCaps
    ) {
      if (regMeta && regMeta.layerKind === 'waves') {
        cmemsParts.push(`${regMeta.regionShort} Waves ${regMeta.tier} (${regMeta.resolution})`);
      } else {
        const waveMs = snapWaveTimeMs(this.activeTimeMs, this.waveCaps);
        const wavDs = resolveWaveDatasetForTime(waveMs, this.waveCaps);
        cmemsParts.push(this._isForecastTime(this.activeTimeMs) ? 'Waves FC' : `Waves ${wavDs.id.toUpperCase()}`);
      }
    } else if (layer === 'temperature' || layer === 'salinity') {
      const name = layer === 'temperature' ? 'SST' : 'SSS';
      if (regMeta && regMeta.layerKind === layer) {
        cmemsParts.push(`${regMeta.regionShort} ${name} ${regMeta.tier} (${regMeta.resolution})`);
      } else {
        const pCaps = this.physicsCaps[layer];
        const dayMs = snapPhysicsDayMs(this.activeTimeMs, pCaps);
        const pDs = resolvePhysicsDatasetForTime(layer, dayMs, pCaps);
        cmemsParts.push(`${name} ${pDs.id.toUpperCase()}`);
      }
    }

    const segments = [];
    if (wn3Parts.length) segments.push(`WeatherNext 3 0.1° ${wn3Parts.join(' + ')}`);
    if (cmemsParts.length) segments.push(`CMEMS ${cmemsParts.join(' + ')}`);

    const label = segments.length ? segments.join(' · ') : 'Copernicus Marine';
    setSubtitle(`${label} · ${stamp}${leadSuffix}`);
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
    if (!this.windCaps || this._windOutOfRange || this._windIsForecast) {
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

  async initMeteo({
    requestedMs = null,
    onReady = null,
    onCapsUpdate = null,
    onLoadingChange = null,
  } = {}) {
    this._onLoadingChange = onLoadingChange;
    this._onCapsUpdate = onCapsUpdate;
    this._windLoading = true;
    this._waveLoading = this.params.oceanLayer === 'waves';
    this._physicsLoading =
      this.params.oceanLayer === 'temperature' || this.params.oceanLayer === 'salinity';
    this._emitLoading();
    setSubtitle('Loading Copernicus Marine ocean & wind fields…');

    // Start WeatherNext 3 Icechunk metadata resolution in parallel
    const wn3Promise = fetchWeatherNext3Capabilities().catch(err => {
      console.warn('WeatherNext 3 capabilities unavailable:', err?.message || err);
      return null;
    });

    try {
      const [windCapsRes, waveCapsRes, wn3CapsRes] = await Promise.allSettled([
        fetchCmemsCapabilities(),
        fetchCmemsWaveCapabilities(),
        wn3Promise,
      ]);

      this.windCaps = windCapsRes.status === 'fulfilled' ? windCapsRes.value : null;
      this.waveCaps = waveCapsRes.status === 'fulfilled' ? waveCapsRes.value : null;
      this.wn3Caps = wn3CapsRes.status === 'fulfilled' ? wn3CapsRes.value : null;

      if (!this.windCaps && !this.waveCaps && !this.wn3Caps) {
        throw new Error('Wind, wave, and WeatherNext 3 capabilities all failed');
      }

      const minMs = this.windCaps
        ? this.windCaps.minMs
        : this.waveCaps
          ? this.waveCaps.minMs
          : this.wn3Caps.minMs;
      const windMaxMs = this.windCaps ? this.windCaps.maxMs : -Infinity;
      const waveMaxMs = this.waveCaps ? this.waveCaps.maxMs : -Infinity;
      const wn3MaxMs = this.wn3Caps ? this.wn3Caps.maxMs : -Infinity;
      const maxMs = Math.max(windMaxMs, waveMaxMs, wn3MaxMs);

      const bounds = { minMs, maxMs };
      const nowMs = clampTimeMs(snapToHourMs(Date.now()), bounds);
      const latestMs = this.windCaps
        ? this.windCaps.latestMs
        : this.waveCaps
          ? this.waveCaps.latestMs
          : nowMs;

      this.caps = {
        minMs,
        maxMs,
        nowMs,
        latestMs,
        windMaxMs,
        wn3MaxMs,
        nrtStartMs: this.windCaps ? this.windCaps.nrtStartMs : Infinity,
        waveAnfcStartMs: this.waveCaps ? this.waveCaps.anfcStartMs : Infinity,
        nrt: this.windCaps?.nrt || null,
        my: this.windCaps?.my || null,
      };

      // Default initial step to the user's current system UTC hour (no geolocation permission needed)
      const targetMs = requestedMs != null ? clampTimeMs(requestedMs, this.caps) : nowMs;
      if (onReady) onReady(this.caps, targetMs);
      this.syncLayerUi();

      await this.setTime(targetMs);
    } catch (error) {
      console.error('Earth: failed to initialize meteorology layers', error);
      this._windLoading = false;
      this._precipCloudLoading = false;
      this._waveLoading = false;
      this._physicsLoading = false;
      this._emitLoading();
      setSubtitle('Failed to load meteorology layers');
    }
  }

  async setTime(timeMs, { isRapid = false } = {}) {
    if (!this.caps) return;
    const targetMs = clampTimeMs(timeMs, this.caps);
    this.activeTimeMs = targetMs;

    const jobs = [
      this._loadWindForTime(targetMs, { isRapid }),
      this._loadPrecipCloudsForTime(targetMs, { isRapid }),
    ];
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

    const useWn3Forecast =
      (!this.windCaps || targetMs > this.windCaps.maxMs) &&
      Boolean(this.wn3Caps && resolveWeatherNext3Slot(targetMs, this.wn3Caps));

    if (useWn3Forecast) {
      if (!this.params.showWind) {
        this._windOutOfRange = false;
        this._windIsForecast = true;
        this._windLoading = false;
        this._emitLoading();
        this.syncLayerUi();
        return;
      }
      const slot = resolveWeatherNext3Slot(targetMs, this.wn3Caps);
      const key = `wn3:${slot.initIdx}:${slot.leadIdx}`;
      this._windOutOfRange = false;
      this._windIsForecast = true;
      this.windParticles.setAvailable(true);
      this.windParticles.clearRegionalRaster();

      const cached = lruGet(this.wn3WindCache, key);
      if (cached) {
        this.windRaster = cached;
        this._windWn3Meta = cached.metadata;
        this.windParticles.setRaster(cached);
        this._windLoading = false;
        this._emitLoading();
        this.syncLayerUi();
        return;
      }

      this._windLoading = true;
      this._emitLoading();
      this.syncLayerUi();

      const delay = isRapid || wasInFlight ? 360 : 0;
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
        const raster = await loadWeatherNext3WindRaster({
          timeMs: targetMs,
          caps: this.wn3Caps,
          signal: controller.signal,
        });
        if (seq !== this._windSeq) {
          raster.texture.dispose();
          return;
        }
        this._windAbort = null;
        lruSet(this.wn3WindCache, key, raster, this.windRaster, MAX_WN3_CACHE);
        this.windRaster = raster;
        this._windWn3Meta = raster.metadata;
        this.windParticles.setRaster(raster);
        this._windLoading = false;
        this._emitLoading();
        this.syncLayerUi();
      } catch (error) {
        if (error && error.name === 'AbortError') return;
        if (seq !== this._windSeq) return;
        this._windAbort = null;
        this._windLoading = false;
        console.error(`Earth: failed to load WeatherNext 3 wind for ${formatUtcStamp(targetMs)}`, error);
        this._emitLoading();
        this._updateSubtitle();
      }
      return;
    }

    this._windIsForecast = false;
    this._windWn3Meta = null;

    if (!this.windCaps || targetMs > this.windCaps.maxMs || targetMs < this.windCaps.minMs) {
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

  async _loadPrecipCloudsForTime(targetMs, { isRapid = false } = {}) {
    const seq = ++this._precipCloudSeq;
    const wasInFlight = Boolean(this._precipCloudAbort || this._precipCloudTimer);
    if (this._precipCloudTimer) {
      clearTimeout(this._precipCloudTimer);
      this._precipCloudTimer = null;
    }
    if (this._precipCloudAbort) {
      this._precipCloudAbort.abort();
      this._precipCloudAbort = null;
    }

    if (!this._wantsPrecipClouds(targetMs)) {
      this._precipCloudLoading = false;
      this._precipCloudMeta = null;
      this._activePrecipCloudKey = null;
      if (this.cloudLayer && this.staticCloudTexture) {
        this.cloudLayer.setCloudTexture(this.staticCloudTexture, { isPrecipProxy: false });
        this.tileUniforms.uCloudMap.value = this.staticCloudTexture;
      }
      this._emitLoading();
      this.syncLayerUi();
      return;
    }

    this._ensureClouds();
    const slot = resolveWeatherNext3Slot(targetMs, this.wn3Caps);
    const key = `wn3p:${slot.initIdx}:${slot.leadIdx}`;

    const cached = lruGet(this.wn3PrecipCache, key);
    if (cached) {
      this.precipCloudRaster = cached;
      this._precipCloudMeta = cached.metadata;
      this._activePrecipCloudKey = key;
      if (this.cloudLayer) {
        this.cloudLayer.setCloudTexture(cached.texture, { isPrecipProxy: true });
        this.tileUniforms.uCloudMap.value = cached.texture;
      }
      this._precipCloudLoading = false;
      this._emitLoading();
      this.syncLayerUi();
      return;
    }

    this._precipCloudLoading = true;
    this._emitLoading();
    this._updateSubtitle();

    const delay = isRapid || wasInFlight ? 360 : 0;
    if (delay > 0) {
      await new Promise(resolve => {
        this._precipCloudTimer = setTimeout(() => {
          this._precipCloudTimer = null;
          resolve();
        }, delay);
      });
      if (seq !== this._precipCloudSeq) return;
    }

    const controller = new AbortController();
    this._precipCloudAbort = controller;

    try {
      const raster = await loadWeatherNext3PrecipCloudRaster({
        timeMs: targetMs,
        caps: this.wn3Caps,
        signal: controller.signal,
      });
      if (seq !== this._precipCloudSeq) {
        raster.texture.dispose();
        return;
      }
      this._precipCloudAbort = null;
      lruSet(this.wn3PrecipCache, key, raster, this.precipCloudRaster, MAX_WN3_CACHE);
      this.precipCloudRaster = raster;
      this._precipCloudMeta = raster.metadata;
      this._activePrecipCloudKey = key;
      if (this.cloudLayer) {
        this.cloudLayer.setCloudTexture(raster.texture, { isPrecipProxy: true });
        this.tileUniforms.uCloudMap.value = raster.texture;
      }
      this._precipCloudLoading = false;
      this._emitLoading();
      this.syncLayerUi();
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (seq !== this._precipCloudSeq) return;
      this._precipCloudAbort = null;
      this._precipCloudLoading = false;
      console.error(
        `Earth: failed to load WeatherNext 3 precipitation clouds for ${formatUtcStamp(targetMs)}`,
        error,
      );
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

    if (targetMs > this.waveCaps.maxMs + 3 * HOUR_MS) {
      this._waveOutOfRange = true;
      this._waveLoading = false;
      this.waveField.setAvailable(false);
      this.waveField.clearRegionalRaster();
      this._emitLoading();
      this.syncLayerUi();
      return;
    }
    this._waveOutOfRange = false;
    this.waveField.setAvailable(true);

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
      statusElement: this.mobile ? null : document.getElementById('tile-status'),
    });
  }

  updateTiles() {
    if (this.tileManager) this.tileManager.update();
  }

  updateSunDirection(sunPosition, camera) {
    this._sunDirNorm.copy(sunPosition).normalize();
    this.tileUniforms.uSunDirectionView.value
      .copy(this._sunDirNorm)
      .transformDirection(camera.matrixWorldInverse);
    this._invEarthQuat.copy(this.sphereMesh.quaternion).invert();
    this.tileUniforms.uSunDirectionLocal.value
      .copy(this._sunDirNorm)
      .applyQuaternion(this._invEarthQuat);
    if (this.atmosphere) {
      this.atmosphere.update(this._sunDirNorm, camera, this.params);
    }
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
    const texRes = this.mobile ? '2048' : '4096';
    const clouds = textureLoader.load(`./textures/planets/earth_clouds_${texRes}.jpg`, tex => {
      if (!this.cloudLayer || !this.cloudLayer.isPrecipProxy) {
        this.tileUniforms.uCloudMap.value = tex;
      }
    });
    clouds.wrapS = THREE.RepeatWrapping;
    if (this.mobile) {
      clouds.generateMipmaps = false;
      clouds.minFilter = THREE.LinearFilter;
    }
    this.staticCloudTexture = clouds;
    this.cloudLayer = new CloudLayer(this.params, {
      cloudTexture: clouds,
    });
    this._scene.add(this.cloudLayer.mesh);
  }

  updateClouds(params, camera) {
    if (params.showClouds) {
      this._ensureClouds();
      if (this.cloudLayer) {
        this.cloudLayer.update(params, camera, this._sunDirNorm, this.sphereMesh);
        this.tileUniforms.uCloudShadowOpacity.value = this.cloudLayer.currentEffectiveOpacity;
        const deltaRotY = this.cloudLayer.mesh.rotation.y - this.sphereMesh.rotation.y;
        this.tileUniforms.uCloudUvOffsetX.value = -deltaRotY / (Math.PI * 2);
      }
    } else {
      if (this.cloudLayer) this.cloudLayer.mesh.visible = false;
      this.tileUniforms.uCloudShadowOpacity.value = 0;
    }
  }

  loadSpec() {
    const texRes = this.mobile ? '2048' : '4096';
    textureLoader.load(`./textures/planets/earth_specular_${texRes}.jpg`, tex => {
      if (this.mobile) {
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
      }
      this.sphereMesh.material.specularMap = tex;
      this.tileUniforms.uOceanMaskEnabled.value = 1;
      this.sphereMesh.material.needsUpdate = true;
    });
  }

  loadTerrain() {
    const texRes = this.mobile ? '2048' : '4096';
    textureLoader.load(`./textures/planets/earth_normal_${texRes}.jpg`, tex => {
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
    this.atmosphere.addToScene(scene);
  }

  updateTextures(params, camera) {
    const dist = camera ? camera.position.length() : 800;
    const alt = Math.max(0, dist - EARTH_RADIUS);
    const lowResFade = THREE.MathUtils.clamp((dist - 360) / (560 - 360), 0, 1);
    const orbitalFactor = THREE.MathUtils.smoothstep(alt, 35, 320);

    this.sphereMesh.material.bumpScale = params.mapHeight * lowResFade;
    this.tileUniforms.uTerrainStrength.value = params.mapHeight / 1.8;
    this.tileUniforms.uSunIntensity.value = params.sunLight ?? 2.2;
    this.tileUniforms.uAtmosphereIntensity.value = params.atmosphereIntensity ?? 1.0;
    this.tileUniforms.uZoomOrbitalFactor.value = orbitalFactor;
  }
}

export { Earth };
