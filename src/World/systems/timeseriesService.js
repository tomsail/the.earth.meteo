import { fetchZarrPointSeries, resolveGeoChunkedStoreUrl } from './zarrClient.js';
import { pickRegionalModel, resolveRegionalDatasetForTime } from './regionalModels.js';
import { fetchWeatherNext3WindPointSeries } from './weatherNext3.js';

const PHY_ANFC_DEFAULT_START_MS = Date.UTC(2022, 5, 1);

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
      const res = await fetchZarrPointSeries({
        storeUrl,
        varName: 'VHM0',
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
      for (let i = 0; i < n; i++) {
        const u = uRes.values[i];
        const v = vRes.values[i];
        speed[i] = Number.isFinite(u) && Number.isFinite(v) ? Math.hypot(u, v) : NaN;
      }
      return {
        timesMs: uRes.timesMs.subarray(0, n),
        values: speed,
        actualLat: uRes.actualLat,
        actualLon: uRes.actualLon,
      };
    },
  },
];

const MAX_SERIES_CACHE = 16;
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

export function getActiveTimeseriesPlan(params, earth, timeMs, lat = null, lon = null) {
  const visDeg = Number.isFinite(earth.cameraVisDeg) ? earth.cameraVisDeg : 90;
  // Promote regional model ONLY when zoomed in sufficiently AND the tapped point is inside that basin
  const pointRegion =
    Number.isFinite(lat) && Number.isFinite(lon)
      ? pickRegionalModel(lat, lon, visDeg, earth.activeRegion?.id || null)
      : null;

  const plan = [];
  for (const layer of TIMESERIES_LAYERS) {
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
    .map(p => `${p.layer.id}:${p.region ? p.region.id : 'glo'}:${p.store.datasetId}`)
    .join('|');
}

async function fetchFromStore({ layer, store, minTimeMs, maxTimeMs, lat, lon, signal }) {
  const cacheKey = `${layer.id}:${store.datasetId}:${lat.toFixed(2)},${lon.toFixed(2)}`;
  if (seriesCache.has(cacheKey)) {
    const hit = seriesCache.get(cacheKey);
    seriesCache.delete(cacheKey);
    seriesCache.set(cacheKey, hit);
    return hit;
  }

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
    actualLat: raw.actualLat,
    actualLon: raw.actualLon,
    stats,
  };

  seriesCache.set(cacheKey, result);
  while (seriesCache.size > MAX_SERIES_CACHE) {
    seriesCache.delete(seriesCache.keys().next().value);
  }
  return result;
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
