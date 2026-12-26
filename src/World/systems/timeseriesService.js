import { fetchZarrPointSeries, resolveGeoChunkedStoreUrl } from './zarrClient.js';
import {
  estimateWaterLevelTier,
  getOverlappingWaterLevelModels,
  pickRegionalModel,
  resolveRegionalDatasetForTime,
  resolveWaterLevelDatasetForTime,
} from './regionalModels.js';
import { fetchWeatherNext3WindPointSeries } from './weatherNext3.js';

const PHY_ANFC_DEFAULT_START_MS = Date.UTC(2022, 5, 1);

function hasFiniteValues(arr) {
  if (!arr || !arr.length) return false;
  for (let i = 0; i < arr.length; i++) {
    if (Number.isFinite(arr[i])) return true;
  }
  return false;
}

function trimSeriesRange(timesMs, primary, extras = []) {
  const n = Math.min(timesMs.length, primary.length);
  let first = -1;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(primary[i])) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) {
    return {
      timesMs: timesMs.subarray(0, n),
      primary: primary.subarray(0, n),
      extras: extras.map(a => (a ? a.subarray(0, n) : null)),
    };
  }
  const end = last + 1;
  return {
    timesMs: timesMs.subarray(first, end),
    primary: primary.subarray(first, end),
    extras: extras.map(a => (a ? a.subarray(first, end) : null)),
  };
}

async function fetchWavePeriodSecondary({ storeUrl, lat, lon, minTimeMs, maxTimeMs, signal }) {
  const candidates = [
    { varName: 'VTPK', shortLabel: 'Tp', label: 'Peak wave period (Tp)', dashed: true, isFallback: false },
    { varName: 'VTM02', shortLabel: 'Tm02', label: 'Mean wave period (Tm02)', dashed: true, isFallback: true },
    { varName: 'VTM10', shortLabel: 'Tm10', label: 'Mean wave period (Tm10)', dashed: true, isFallback: true },
  ];

  for (const cand of candidates) {
    try {
      const res = await fetchZarrPointSeries({
        storeUrl,
        varName: cand.varName,
        lat,
        lon,
        minTimeMs,
        maxTimeMs,
        signal,
      });
      if (hasFiniteValues(res.values)) {
        return {
          values: res.values,
          varName: cand.varName,
          shortLabel: cand.shortLabel,
          label: cand.label,
          units: 's',
          color: '#e879f9',
          dashed: cand.dashed,
          isFallback: cand.isFallback,
        };
      }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }
  return null;
}

async function fetchWaveDirection({ storeUrl, lat, lon, minTimeMs, maxTimeMs, signal }) {
  for (const varName of ['VMDR', 'VPED']) {
    try {
      const res = await fetchZarrPointSeries({
        storeUrl,
        varName,
        lat,
        lon,
        minTimeMs,
        maxTimeMs,
        signal,
      });
      if (hasFiniteValues(res.values)) return res.values;
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
    }
  }
  return null;
}

const GLOBAL_STORES = {
  wave_anfc: {
    productId: 'GLOBAL_ANALYSISFORECAST_WAV_001_027',
    datasetId: 'cmems_mod_glo_wav_anfc_0.083deg_PT3H-i_202411',
    tier: 'GLO ANFC',
    tierName: 'Global Analysis & Forecast',
    fallbackUrl:
      'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-015/arco/GLOBAL_ANALYSISFORECAST_WAV_001_027/cmems_mod_glo_wav_anfc_0.083deg_PT3H-i_202411/geoChunked.zarr',
  },
  wave_my: {
    productId: 'GLOBAL_MULTIYEAR_WAV_001_032',
    datasetId: 'cmems_mod_glo_wav_my_0.2deg_PT3H-i_202411',
    tier: 'GLO MY',
    tierName: 'Global Hindcast Reanalysis',
    fallbackUrl:
      'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/GLOBAL_MULTIYEAR_WAV_001_032/cmems_mod_glo_wav_my_0.2deg_PT3H-i_202411/geoChunked.zarr',
  },
  phy_thetao_anfc: {
    productId: 'GLOBAL_ANALYSISFORECAST_PHY_001_024',
    datasetId: 'cmems_mod_glo_phy-thetao_anfc_0.083deg_P1D-m_202406',
    tier: 'GLO ANFC',
    tierName: 'Global Analysis & Forecast',
    fallbackUrl:
      'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-012/arco/GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy-thetao_anfc_0.083deg_P1D-m_202406/geoChunked.zarr',
  },
  phy_so_anfc: {
    productId: 'GLOBAL_ANALYSISFORECAST_PHY_001_024',
    datasetId: 'cmems_mod_glo_phy-so_anfc_0.083deg_P1D-m_202406',
    tier: 'GLO ANFC',
    tierName: 'Global Analysis & Forecast',
    fallbackUrl:
      'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-010/arco/GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy-so_anfc_0.083deg_P1D-m_202406/geoChunked.zarr',
  },
  phy_my: {
    productId: 'GLOBAL_MULTIYEAR_PHY_001_030',
    datasetId: 'cmems_mod_glo_phy_my_0.083deg_P1D-m_202311',
    tier: 'GLO MY',
    tierName: 'Global GLORYS12 Reanalysis',
    fallbackUrl:
      'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-025/arco/GLOBAL_MULTIYEAR_PHY_001_030/cmems_mod_glo_phy_my_0.083deg_P1D-m_202311/geoChunked.zarr',
  },
  wind_nrt: {
    productId: 'WIND_GLO_PHY_L4_NRT_012_004',
    datasetId: 'cmems_obs-wind_glo_phy_nrt_l4_0.125deg_PT1H_202207',
    tier: 'NRT',
    tierName: 'Near Real Time',
    fallbackUrl:
      'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-050/arco/WIND_GLO_PHY_L4_NRT_012_004/cmems_obs-wind_glo_phy_nrt_l4_0.125deg_PT1H_202207/geoChunked.zarr',
  },
  wind_my: {
    productId: 'WIND_GLO_PHY_L4_MY_012_006',
    datasetId: 'cmems_obs-wind_glo_phy_my_l4_0.125deg_PT1H_202211',
    tier: 'MY',
    tierName: 'Multiyear Archive',
    fallbackUrl:
      'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-062/arco/WIND_GLO_PHY_L4_MY_012_006/cmems_obs-wind_glo_phy_my_l4_0.125deg_PT1H_202211/geoChunked.zarr',
  },
  wind_wn3_fc: {
    productId: 'Google DeepMind WeatherNext 3',
    datasetId: 'google_weathernext3_ensemble_mean',
    tier: 'WN3 FC',
    tierName: 'WeatherNext 3 0.1° Forecast (p10–p90)',
    provider: 'weathernext3',
  },
};

export const TIMESERIES_LAYERS = [
  {
    id: 'wave_hm0',
    regionalKind: 'waves',
    label: 'Significant wave height (Hm0)',
    shortLabel: 'Hm0',
    units: 'm',
    color: '#34e86f',
    fillColor: 'rgba(52, 232, 111, 0.14)',
    isActive: (params, earth) =>
      params.oceanLayer === 'waves' &&
      Boolean((params.showWaves || params.showWaveHeight) && earth.waveCaps),
    resolveGlobalStore: (timeMs, earth) => {
      const anfcStart = earth.waveCaps?.anfc?.minMs ?? Infinity;
      const isAnfc = timeMs >= anfcStart;
      const store = isAnfc ? GLOBAL_STORES.wave_anfc : GLOBAL_STORES.wave_my;
      const bounds = isAnfc ? earth.waveCaps?.anfc : earth.waveCaps?.my;
      return {
        store,
        minTimeMs: bounds?.minMs ?? null,
        maxTimeMs: bounds?.maxMs ?? null,
      };
    },
    async fetchSeries({ storeUrl, lat, lon, minTimeMs, maxTimeMs, signal }) {
      const [hm0Res, secRes, dirDeg] = await Promise.all([
        fetchZarrPointSeries({
          storeUrl,
          varName: 'VHM0',
          lat,
          lon,
          minTimeMs,
          maxTimeMs,
          signal,
        }),
        fetchWavePeriodSecondary({
          storeUrl,
          lat,
          lon,
          minTimeMs,
          maxTimeMs,
          signal,
        }),
        fetchWaveDirection({
          storeUrl,
          lat,
          lon,
          minTimeMs,
          maxTimeMs,
          signal,
        }),
      ]);
      const n = hm0Res.values.length;
      const secVals = secRes && secRes.values.length >= n ? secRes.values : null;
      let u = null;
      let v = null;
      if (dirDeg && dirDeg.length >= n) {
        u = new Float32Array(n);
        v = new Float32Array(n);
        const DEG2RAD = Math.PI / 180;
        for (let i = 0; i < n; i++) {
          const deg = dirDeg[i];
          const hm0 = hm0Res.values[i];
          if (Number.isFinite(deg) && Number.isFinite(hm0)) {
            const rad = deg * DEG2RAD;
            // VMDR/VPED is meteorological coming-FROM bearing -> propagation-TO vector weighted by Hm0
            const w = Math.max(hm0, 0.05);
            u[i] = -w * Math.sin(rad);
            v[i] = -w * Math.cos(rad);
          } else {
            u[i] = NaN;
            v[i] = NaN;
          }
        }
      }
      const trimmed = trimSeriesRange(hm0Res.timesMs, hm0Res.values, [secVals, u, v]);
      return {
        timesMs: trimmed.timesMs,
        values: trimmed.primary,
        secondary:
          secRes && trimmed.extras[0]
            ? {
                ...secRes,
                values: trimmed.extras[0],
              }
            : null,
        u: trimmed.extras[1],
        v: trimmed.extras[2],
        actualLat: hm0Res.actualLat,
        actualLon: hm0Res.actualLon,
      };
    },
  },
  {
    id: 'ocean_thetao',
    regionalKind: 'temperature',
    label: 'Sea surface temperature (SST)',
    shortLabel: 'SST',
    units: '°C',
    color: '#ff9640',
    fillColor: 'rgba(255, 150, 64, 0.15)',
    isActive: params => params.oceanLayer === 'temperature',
    resolveGlobalStore: (timeMs, earth) => {
      const caps = earth.physicsCaps?.temperature;
      const anfcStart = caps?.anfc?.minMs ?? PHY_ANFC_DEFAULT_START_MS;
      const isAnfc = timeMs >= anfcStart;
      const store = isAnfc ? GLOBAL_STORES.phy_thetao_anfc : GLOBAL_STORES.phy_my;
      const bounds = isAnfc ? caps?.anfc : caps?.my;
      return {
        store,
        minTimeMs: bounds?.minMs ?? null,
        maxTimeMs: bounds?.maxMs ?? null,
      };
    },
    async fetchSeries({ storeUrl, lat, lon, minTimeMs, maxTimeMs, signal }) {
      const res = await fetchZarrPointSeries({
        storeUrl,
        varName: 'thetao',
        lat,
        lon,
        minTimeMs,
        maxTimeMs,
        signal,
      });
      return {
        timesMs: res.timesMs,
        values: res.values,
        actualLat: res.actualLat,
        actualLon: res.actualLon,
      };
    },
  },
  {
    id: 'ocean_so',
    regionalKind: 'salinity',
    label: 'Sea surface salinity (SSS)',
    shortLabel: 'SSS',
    units: 'PSU',
    color: '#5ce6c8',
    fillColor: 'rgba(92, 230, 200, 0.15)',
    isActive: params => params.oceanLayer === 'salinity',
    resolveGlobalStore: (timeMs, earth) => {
      const caps = earth.physicsCaps?.salinity;
      const anfcStart = caps?.anfc?.minMs ?? PHY_ANFC_DEFAULT_START_MS;
      const isAnfc = timeMs >= anfcStart;
      const store = isAnfc ? GLOBAL_STORES.phy_so_anfc : GLOBAL_STORES.phy_my;
      const bounds = isAnfc ? caps?.anfc : caps?.my;
      return {
        store,
        minTimeMs: bounds?.minMs ?? null,
        maxTimeMs: bounds?.maxMs ?? null,
      };
    },
    async fetchSeries({ storeUrl, lat, lon, minTimeMs, maxTimeMs, signal }) {
      const res = await fetchZarrPointSeries({
        storeUrl,
        varName: 'so',
        lat,
        lon,
        minTimeMs,
        maxTimeMs,
        signal,
      });
      return {
        timesMs: res.timesMs,
        values: res.values,
        actualLat: res.actualLat,
        actualLon: res.actualLon,
      };
    },
  },
  {
    id: 'wind_speed',
    regionalKind: null,
    label: '10 m Wind speed',
    shortLabel: 'Wind',
    units: 'm/s',
    color: '#7ac4ff',
    fillColor: 'rgba(122, 196, 255, 0.14)',
    isActive: (params, earth) =>
      Boolean(params.showWind && !earth._windOutOfRange && (earth.windCaps || earth.wn3Caps)),
    resolveGlobalStore: (timeMs, earth) => {
      const windMaxMs = earth.windCaps?.maxMs ?? -Infinity;
      if (earth._windIsForecast || timeMs > windMaxMs) {
        return {
          store: GLOBAL_STORES.wind_wn3_fc,
          minTimeMs: null,
          maxTimeMs: null,
        };
      }
      const nrtStart = earth.windCaps?.nrt?.minMs ?? Infinity;
      const isNrt = timeMs >= nrtStart;
      const store = isNrt ? GLOBAL_STORES.wind_nrt : GLOBAL_STORES.wind_my;
      const bounds = isNrt ? earth.windCaps?.nrt : earth.windCaps?.my;
      return {
        store,
        minTimeMs: bounds?.minMs ?? null,
        maxTimeMs: bounds?.maxMs ?? null,
      };
    },
    async fetchSeries({ store, storeUrl, lat, lon, minTimeMs, maxTimeMs, signal }) {
      if (store?.provider === 'weathernext3') {
        return fetchWeatherNext3WindPointSeries({ lat, lon, signal });
      }
      const [uRes, vRes] = await Promise.all([
        fetchZarrPointSeries({
          storeUrl,
          varName: 'eastward_wind',
          lat,
          lon,
          minTimeMs,
          maxTimeMs,
          signal,
        }),
        fetchZarrPointSeries({
          storeUrl,
          varName: 'northward_wind',
          lat,
          lon,
          minTimeMs,
          maxTimeMs,
          signal,
        }),
      ]);
      const n = Math.min(uRes.values.length, vRes.values.length);
      const speed = new Float32Array(n);
      const u = uRes.values.subarray(0, n);
      const v = vRes.values.subarray(0, n);
      for (let i = 0; i < n; i++) {
        const ui = u[i];
        const vi = v[i];
        speed[i] = Number.isFinite(ui) && Number.isFinite(vi) ? Math.hypot(ui, vi) : NaN;
      }
      const trimmed = trimSeriesRange(uRes.timesMs.subarray(0, n), speed, [u, v]);
      return {
        timesMs: trimmed.timesMs,
        values: trimmed.primary,
        u: trimmed.extras[0],
        v: trimmed.extras[1],
        actualLat: uRes.actualLat,
        actualLon: uRes.actualLon,
      };
    },
  },
];

export const WATER_LEVEL_LAYER = {
  id: 'water_level',
  multiModel: true,
  label: 'Water level (WL)',
  shortLabel: 'WL',
  units: 'm',
  color: '#9ac7e8',
  fillColor: 'rgba(154, 199, 232, 0.12)',
};

const MAX_SERIES_CACHE = 40;
const seriesCache = new Map();

function computeStats(values) {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      count++;
    }
  }
  if (count === 0) return { count: 0, min: NaN, max: NaN, mean: NaN };
  return { count, min, max, mean: sum / count };
}

export function getActiveTimeseriesPlan(
  params,
  earth,
  timeMs,
  lat = null,
  lon = null,
  { includeWaterLevel = false } = {},
) {
  const visDeg = Number.isFinite(earth.cameraVisDeg) ? earth.cameraVisDeg : 90;
  // Promote regional model ONLY when zoomed in sufficiently AND the tapped point is inside that basin
  const pointRegion =
    Number.isFinite(lat) && Number.isFinite(lon)
      ? pickRegionalModel(lat, lon, visDeg, earth.activeRegion?.id || null)
      : null;

  const plan = [];
  for (const layer of TIMESERIES_LAYERS) {
    if (layer.id === 'wind_speed' && includeWaterLevel && Number.isFinite(lat) && Number.isFinite(lon)) {
      const models = getOverlappingWaterLevelModels(lat, lon);
      if (models.length) {
        plan.push({
          layer: WATER_LEVEL_LAYER,
          multiModel: true,
          models,
          timeMs,
        });
      }
    }
    if (!layer.isActive(params, earth)) continue;
    const globalSpec = layer.resolveGlobalStore(timeMs, earth);
    const region = layer.regionalKind && pointRegion && pointRegion[layer.regionalKind] ? pointRegion : null;
    plan.push({
      layer,
      region,
      timeMs,
      ...globalSpec,
    });
  }
  return plan;
}

export function planSignature(plan) {
  return plan
    .map(p => {
      if (p.multiModel) {
        const sig = p.models.map(m => `${m.id}-${estimateWaterLevelTier(m, p.timeMs)}`).join(',');
        return `${p.layer.id}:${sig}`;
      }
      return `${p.layer.id}:${p.region ? p.region.id : 'glo'}:${p.store.datasetId}`;
    })
    .join('|');
}

function cacheGet(key) {
  if (!seriesCache.has(key)) return null;
  const hit = seriesCache.get(key);
  seriesCache.delete(key);
  seriesCache.set(key, hit);
  return hit;
}

function cacheSet(key, value) {
  if (seriesCache.has(key)) seriesCache.delete(key);
  seriesCache.set(key, value);
  while (seriesCache.size > MAX_SERIES_CACHE) {
    seriesCache.delete(seriesCache.keys().next().value);
  }
}

async function fetchFromStore({ layer, store, minTimeMs, maxTimeMs, lat, lon, signal }) {
  const cacheKey = `${layer.id}:${store.datasetId}:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cacheGet(cacheKey);
  if (hit) return hit;

  const storeUrl =
    store.provider === 'weathernext3'
      ? null
      : await resolveGeoChunkedStoreUrl(store.productId, store.datasetId, store.fallbackUrl);
  const raw = await layer.fetchSeries({
    store,
    storeUrl,
    lat,
    lon,
    minTimeMs,
    maxTimeMs,
    signal,
  });

  const stats = computeStats(raw.values);
  const result = {
    layer,
    store,
    timesMs: raw.timesMs,
    values: raw.values,
    valuesLow: raw.valuesLow || null,
    valuesHigh: raw.valuesHigh || null,
    secondary: raw.secondary || null,
    u: raw.u || null,
    v: raw.v || null,
    actualLat: raw.actualLat,
    actualLon: raw.actualLon,
    stats,
  };

  cacheSet(cacheKey, result);
  return result;
}

async function fetchSingleWaterLevelModel({ model, timeMs, lat, lon, signal }) {
  const resolved = await resolveWaterLevelDatasetForTime(model, timeMs);
  if (!resolved) return null;
  const { spec, tier, tierName, bounds } = resolved;
  const cacheKey = `wl:${model.id}:${spec.datasetId}:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cacheGet(cacheKey);
  if (hit) return hit;

  const storeUrl = await resolveGeoChunkedStoreUrl(
    spec.productId,
    spec.datasetId,
    spec.zarrFallback,
  );
  const raw = await fetchZarrPointSeries({
    storeUrl,
    varName: spec.varName,
    lat,
    lon,
    minTimeMs: bounds?.minMs ?? null,
    maxTimeMs: bounds?.maxMs ?? null,
    signal,
  });

  const trimmed = trimSeriesRange(raw.timesMs, raw.values);
  const stats = computeStats(trimmed.primary);
  const result = {
    modelId: model.id,
    shortName: model.shortName,
    name: model.name,
    color: model.color,
    resolution: spec.resolution,
    varName: spec.varName,
    tier,
    tierName,
    productId: spec.productId,
    datasetId: spec.datasetId,
    timesMs: trimmed.timesMs,
    values: trimmed.primary,
    actualLat: raw.actualLat,
    actualLon: raw.actualLon,
    stats,
  };

  cacheSet(cacheKey, result);
  return result;
}

export async function fetchWaterLevelModelsForPoint({
  models,
  timeMs,
  lat,
  lon,
  signal,
  onModelUpdate = null,
}) {
  const results = new Array(models.length).fill(null);
  await Promise.all(
    models.map(async (model, idx) => {
      try {
        const res = await fetchSingleWaterLevelModel({ model, timeMs, lat, lon, signal });
        results[idx] = res;
        if (onModelUpdate) onModelUpdate({ model, result: res, error: null });
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        if (onModelUpdate) onModelUpdate({ model, result: null, error: err });
      }
    }),
  );
  return results.filter(r => r && r.stats.count > 0);
}

export async function fetchPointTimeseriesForLayer({
  layer,
  region,
  timeMs,
  store: globalStore,
  minTimeMs,
  maxTimeMs,
  lat,
  lon,
  signal,
}) {
  // Prioritize regional high-res Zarr when zoomed in on that basin; fall back cleanly to Global if out-of-range or masked
  if (region && layer.regionalKind) {
    try {
      const resolved = await resolveRegionalDatasetForTime(region, layer.regionalKind, timeMs);
      if (resolved) {
        const regStore = {
          productId: resolved.spec.productId,
          datasetId: resolved.spec.datasetId,
          tier: `${region.shortName} ${resolved.tier}`,
          tierName: `${resolved.tierName} (${region.resolution})`,
          fallbackUrl: resolved.spec.zarrFallback,
        };
        const regResult = await fetchFromStore({
          layer,
          store: regStore,
          minTimeMs: resolved.bounds.minMs,
          maxTimeMs: resolved.bounds.maxMs,
          lat,
          lon,
          signal,
        });
        if (regResult.stats.count > 0) return regResult;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      // Fall back to Global on regional fetch failure
    }
  }

  return fetchFromStore({
    layer,
    store: globalStore,
    minTimeMs,
    maxTimeMs,
    lat,
    lon,
    signal,
  });
}
