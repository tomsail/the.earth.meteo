import * as THREE from 'three';
import { HOUR_MS } from './cmemsRaster.js';
import { DAY_MS } from './cmemsPhysicsRaster.js';

const WMTS_BASE = 'https://wmts.marine.copernicus.eu/teroWmts';
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// Priority order: finest/most specific basin first so overlaps pick highest resolution automatically.
// MED west edge trimmed at -6° (Gibraltar) so IBI (2.7 km) owns the Atlantic west of Iberia;
// ARC south edge trimmed at 62.5°N so NWS (1.5 km) and BAL (2 km) own North/Baltic seas.
export const REGIONAL_MODELS = [
  {
    id: 'blk',
    shortName: 'BLK',
    name: 'Black Sea',
    resolution: '2.5 km',
    bbox: [27.25, 40.5, 42.0, 47.33],
    minZoomVisDeg: 13,
    wmtsZoom: 4,
    salinityRange: [12.0, 20.0],
    salinityTicks: [12, 14, 16, 18, 20],
    waves: {
      anfc: {
        productId: 'BLKSEA_ANALYSISFORECAST_WAV_007_003',
        datasetId: 'cmems_mod_blk_wav_anfc_2.5km_PT1H-i_202411',
        stepMs: HOUR_MS,
        defaultStartMs: Date.UTC(2022, 11, 18),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-004/arco/BLKSEA_ANALYSISFORECAST_WAV_007_003/cmems_mod_blk_wav_anfc_2.5km_PT1H-i_202411/geoChunked.zarr',
      },
      my: {
        productId: 'BLKSEA_MULTIYEAR_WAV_007_006',
        datasetId: 'cmems_mod_blk_wav_my_2.5km_PT1H-i_202411',
        stepMs: HOUR_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-006/arco/BLKSEA_MULTIYEAR_WAV_007_006/cmems_mod_blk_wav_my_2.5km_PT1H-i_202411/geoChunked.zarr',
      },
    },
    temperature: {
      anfc: {
        productId: 'BLKSEA_ANALYSISFORECAST_PHY_007_001',
        datasetId: 'cmems_mod_blk_phy-temp_anfc_2.5km_P1D-m_202611',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2024, 10, 1),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-004/arco/BLKSEA_ANALYSISFORECAST_PHY_007_001/cmems_mod_blk_phy-temp_anfc_2.5km_P1D-m_202611/geoChunked.zarr',
      },
      my: {
        productId: 'BLKSEA_MULTIYEAR_PHY_007_004',
        datasetId: 'cmems_mod_blk_phy-temp_my_2.5km_P1D-m_202411',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-005/arco/BLKSEA_MULTIYEAR_PHY_007_004/cmems_mod_blk_phy-temp_my_2.5km_P1D-m_202411/geoChunked.zarr',
      },
    },
    salinity: {
      anfc: {
        productId: 'BLKSEA_ANALYSISFORECAST_PHY_007_001',
        datasetId: 'cmems_mod_blk_phy-sal_anfc_2.5km_P1D-m_202611',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2024, 10, 1),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-004/arco/BLKSEA_ANALYSISFORECAST_PHY_007_001/cmems_mod_blk_phy-sal_anfc_2.5km_P1D-m_202611/geoChunked.zarr',
      },
      my: {
        productId: 'BLKSEA_MULTIYEAR_PHY_007_004',
        datasetId: 'cmems_mod_blk_phy-sal_my_2.5km_P1D-m_202411',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-005/arco/BLKSEA_MULTIYEAR_PHY_007_004/cmems_mod_blk_phy-sal_my_2.5km_P1D-m_202411/geoChunked.zarr',
      },
    },
  },
  {
    id: 'nws',
    shortName: 'NWS',
    name: 'NW European Shelf',
    resolution: '1.5 km',
    bbox: [-16.0, 46.0, 13.0, 62.74],
    minZoomVisDeg: 15,
    wmtsZoom: 4,
    waves: {
      anfc: {
        productId: 'NWSHELF_ANALYSISFORECAST_WAV_004_014',
        datasetId: 'cmems_mod_nws_wav_anfc_1.5km_PT1H-i_202511',
        stepMs: HOUR_MS,
        defaultStartMs: Date.UTC(2023, 8, 29),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-041/arco/NWSHELF_ANALYSISFORECAST_WAV_004_014/cmems_mod_nws_wav_anfc_1.5km_PT1H-i_202511/geoChunked.zarr',
      },
      my: {
        productId: 'NWSHELF_MULTIYEAR_WAV_004_015',
        datasetId: 'cmems_mod_nws_wav_my_1.5km_PT1H-i_202611',
        stepMs: HOUR_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-073/arco/NWSHELF_MULTIYEAR_WAV_004_015/cmems_mod_nws_wav_my_1.5km_PT1H-i_202611/geoChunked.zarr',
      },
    },
    temperature: {
      anfc: {
        productId: 'NWSHELF_ANALYSISFORECAST_PHY_004_013',
        datasetId: 'cmems_mod_nws_phy-tem_anfc_1.5km-3D_P1D-m_202511',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2023, 8, 29),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-041/arco/NWSHELF_ANALYSISFORECAST_PHY_004_013/cmems_mod_nws_phy-tem_anfc_1.5km-3D_P1D-m_202511/geoChunked.zarr',
      },
      my: {
        productId: 'NWSHELF_MULTIYEAR_PHY_004_009',
        datasetId: 'cmems_mod_nws_phy-t_my_7km-3D_P1D-m_202012',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-041/arco/NWSHELF_MULTIYEAR_PHY_004_009/cmems_mod_nws_phy-t_my_7km-3D_P1D-m_202012/geoChunked.zarr',
      },
    },
    salinity: {
      anfc: {
        productId: 'NWSHELF_ANALYSISFORECAST_PHY_004_013',
        datasetId: 'cmems_mod_nws_phy-sal_anfc_1.5km-3D_P1D-m_202511',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2023, 8, 29),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-041/arco/NWSHELF_ANALYSISFORECAST_PHY_004_013/cmems_mod_nws_phy-sal_anfc_1.5km-3D_P1D-m_202511/geoChunked.zarr',
      },
      my: {
        productId: 'NWSHELF_MULTIYEAR_PHY_004_009',
        datasetId: 'cmems_mod_nws_phy-s_my_7km-3D_P1D-m_202012',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-041/arco/NWSHELF_MULTIYEAR_PHY_004_009/cmems_mod_nws_phy-s_my_7km-3D_P1D-m_202012/geoChunked.zarr',
      },
    },
  },
  {
    id: 'bal',
    shortName: 'BAL',
    name: 'Baltic Sea',
    resolution: '2 km',
    bbox: [9.01, 53.01, 30.21, 65.91],
    minZoomVisDeg: 14,
    wmtsZoom: 4,
    salinityRange: [2.0, 22.0],
    salinityTicks: [2, 7, 12, 17, 22],
    waves: {
      anfc: {
        productId: 'BALTICSEA_ANALYSISFORECAST_WAV_003_010',
        datasetId: 'cmems_mod_bal_wav_anfc_PT1H-i_202611',
        stepMs: HOUR_MS,
        defaultStartMs: Date.UTC(2024, 10, 2, 1),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-002/arco/BALTICSEA_ANALYSISFORECAST_WAV_003_010/cmems_mod_bal_wav_anfc_PT1H-i_202611/geoChunked.zarr',
      },
      my: {
        productId: 'BALTICSEA_MULTIYEAR_WAV_003_015',
        datasetId: 'cmems_mod_bal_wav_my_PT1H-i_202411',
        stepMs: HOUR_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-068/arco/BALTICSEA_MULTIYEAR_WAV_003_015/cmems_mod_bal_wav_my_PT1H-i_202411/geoChunked.zarr',
      },
    },
    temperature: {
      anfc: {
        productId: 'BALTICSEA_ANALYSISFORECAST_PHY_003_006',
        datasetId: 'cmems_mod_bal_phy_anfc_P1D-m_202611',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2024, 10, 2),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-001/arco/BALTICSEA_ANALYSISFORECAST_PHY_003_006/cmems_mod_bal_phy_anfc_P1D-m_202611/geoChunked.zarr',
      },
      my: {
        productId: 'BALTICSEA_MULTIYEAR_PHY_003_011',
        datasetId: 'cmems_mod_bal_phy_my_P1D-m_202303',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-002/arco/BALTICSEA_MULTIYEAR_PHY_003_011/cmems_mod_bal_phy_my_P1D-m_202303/geoChunked.zarr',
      },
    },
    salinity: {
      anfc: {
        productId: 'BALTICSEA_ANALYSISFORECAST_PHY_003_006',
        datasetId: 'cmems_mod_bal_phy_anfc_P1D-m_202611',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2024, 10, 2),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-001/arco/BALTICSEA_ANALYSISFORECAST_PHY_003_006/cmems_mod_bal_phy_anfc_P1D-m_202611/geoChunked.zarr',
      },
      my: {
        productId: 'BALTICSEA_MULTIYEAR_PHY_003_011',
        datasetId: 'cmems_mod_bal_phy_my_P1D-m_202303',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-002/arco/BALTICSEA_MULTIYEAR_PHY_003_011/cmems_mod_bal_phy_my_P1D-m_202303/geoChunked.zarr',
      },
    },
  },
  {
    id: 'ibi',
    shortName: 'IBI',
    name: 'Iberia–Biscay–Ireland',
    resolution: '2.7 km',
    bbox: [-19.0, 26.0, 5.0, 56.0],
    minZoomVisDeg: 16,
    wmtsZoom: 3,
    waves: {
      anfc: {
        productId: 'IBI_ANALYSISFORECAST_WAV_005_005',
        datasetId: 'cmems_mod_ibi_wav_anfc_0.027deg_PT1H-i_202611',
        stepMs: HOUR_MS,
        defaultStartMs: Date.UTC(2024, 10, 25),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/IBI_ANALYSISFORECAST_WAV_005_005/cmems_mod_ibi_wav_anfc_0.027deg_PT1H-i_202611/geoChunked.zarr',
      },
      my: {
        productId: 'IBI_MULTIYEAR_WAV_005_006',
        datasetId: 'cmems_mod_ibi_wav_my_0.027deg_PT1H-i_202511',
        stepMs: HOUR_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-033/arco/IBI_MULTIYEAR_WAV_005_006/cmems_mod_ibi_wav_my_0.027deg_PT1H-i_202511/geoChunked.zarr',
      },
    },
    temperature: {
      anfc: {
        productId: 'IBI_ANALYSISFORECAST_PHY_005_001',
        datasetId: 'cmems_mod_ibi_phy_anfc_0.027deg-3D_P1D-m_202411',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2022, 10, 23),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/IBI_ANALYSISFORECAST_PHY_005_001/cmems_mod_ibi_phy_anfc_0.027deg-3D_P1D-m_202411/geoChunked.zarr',
      },
      my: {
        productId: 'IBI_MULTIYEAR_PHY_005_002',
        datasetId: 'cmems_mod_ibi_phy-temp_my_0.027deg_P1D-m_202511',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/IBI_MULTIYEAR_PHY_005_002/cmems_mod_ibi_phy-temp_my_0.027deg_P1D-m_202511/geoChunked.zarr',
      },
    },
    salinity: {
      anfc: {
        productId: 'IBI_ANALYSISFORECAST_PHY_005_001',
        datasetId: 'cmems_mod_ibi_phy_anfc_0.027deg-3D_P1D-m_202411',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2022, 10, 23),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/IBI_ANALYSISFORECAST_PHY_005_001/cmems_mod_ibi_phy_anfc_0.027deg-3D_P1D-m_202411/geoChunked.zarr',
      },
      my: {
        productId: 'IBI_MULTIYEAR_PHY_005_002',
        datasetId: 'cmems_mod_ibi_phy-sal_my_0.027deg_P1D-m_202511',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/IBI_MULTIYEAR_PHY_005_002/cmems_mod_ibi_phy-sal_my_0.027deg_P1D-m_202511/geoChunked.zarr',
      },
    },
  },
  {
    id: 'med',
    shortName: 'MED',
    name: 'Mediterranean Sea',
    resolution: '4.2 km',
    bbox: [-6.0, 30.19, 36.29, 45.98],
    minZoomVisDeg: 18,
    wmtsZoom: 3,
    waves: {
      anfc: {
        productId: 'MEDSEA_ANALYSISFORECAST_WAV_006_017',
        datasetId: 'cmems_mod_med_wav_anfc_4.2km_PT1H-i_202311',
        stepMs: HOUR_MS,
        defaultStartMs: Date.UTC(2021, 10, 30),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-034/arco/MEDSEA_ANALYSISFORECAST_WAV_006_017/cmems_mod_med_wav_anfc_4.2km_PT1H-i_202311/geoChunked.zarr',
      },
      my: {
        productId: 'MEDSEA_MULTIYEAR_WAV_006_012',
        datasetId: 'cmems_mod_med_wav_my_4.2km_PT1H-i_202511',
        stepMs: HOUR_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-036/arco/MEDSEA_MULTIYEAR_WAV_006_012/cmems_mod_med_wav_my_4.2km_PT1H-i_202511/geoChunked.zarr',
      },
    },
    temperature: {
      anfc: {
        productId: 'MEDSEA_ANALYSISFORECAST_PHY_006_013',
        datasetId: 'cmems_mod_med_phy-temp_anfc_4.2km_P1D-m_202611',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2024, 10, 1),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-033/arco/MEDSEA_ANALYSISFORECAST_PHY_006_013/cmems_mod_med_phy-temp_anfc_4.2km_P1D-m_202611/geoChunked.zarr',
      },
      my: {
        productId: 'MEDSEA_MULTIYEAR_PHY_006_004',
        datasetId: 'cmems_mod_med_phy-temp_my_4.2km_P1D-m_202511',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-035/arco/MEDSEA_MULTIYEAR_PHY_006_004/cmems_mod_med_phy-temp_my_4.2km_P1D-m_202511/geoChunked.zarr',
      },
    },
    salinity: {
      anfc: {
        productId: 'MEDSEA_ANALYSISFORECAST_PHY_006_013',
        datasetId: 'cmems_mod_med_phy-sal_anfc_4.2km_P1D-m_202611',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2024, 10, 1),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-033/arco/MEDSEA_ANALYSISFORECAST_PHY_006_013/cmems_mod_med_phy-sal_anfc_4.2km_P1D-m_202611/geoChunked.zarr',
      },
      my: {
        productId: 'MEDSEA_MULTIYEAR_PHY_006_004',
        datasetId: 'cmems_mod_med_phy-sal_my_4.2km_P1D-m_202511',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-035/arco/MEDSEA_MULTIYEAR_PHY_006_004/cmems_mod_med_phy-sal_my_4.2km_P1D-m_202511/geoChunked.zarr',
      },
    },
  },
  {
    id: 'arc',
    shortName: 'ARC',
    name: 'Arctic Ocean',
    resolution: '3–6 km',
    bbox: [-180.0, 62.5, 180.0, 89.95],
    minZoomVisDeg: 18,
    wmtsZoom: 3,
    windowedLon: true,
    waves: {
      anfc: {
        productId: 'ARCTIC_ANALYSIS_FORECAST_WAV_002_014',
        datasetId: 'dataset-wam-arctic-1hr3km-be_202411',
        stepMs: HOUR_MS,
        defaultStartMs: Date.UTC(2022, 7, 1),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-011/arco/ARCTIC_ANALYSIS_FORECAST_WAV_002_014/dataset-wam-arctic-1hr3km-be_202411/geoChunked.zarr',
      },
      my: {
        productId: 'ARCTIC_MULTIYEAR_WAV_002_013',
        datasetId: 'cmems_mod_arc_wav_my_3km_PT1H-i_202511--ext--lowResolution',
        stepMs: HOUR_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-020/arco/ARCTIC_MULTIYEAR_WAV_002_013/cmems_mod_arc_wav_my_3km_PT1H-i_202511--ext--lowResolution/geoChunked.zarr',
      },
    },
    temperature: {
      anfc: {
        productId: 'ARCTIC_ANALYSISFORECAST_PHY_002_001',
        datasetId: 'cmems_mod_arc_phy_anfc_6km_detided_P1D-m_202311',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2021, 6, 5),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-008/arco/ARCTIC_ANALYSISFORECAST_PHY_002_001/cmems_mod_arc_phy_anfc_6km_detided_P1D-m_202311/geoChunked.zarr',
      },
      my: {
        productId: 'ARCTIC_MULTIYEAR_PHY_002_003',
        datasetId: 'cmems_mod_arc_phy_my_topaz4_P1D-m_202506',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-001/arco/ARCTIC_MULTIYEAR_PHY_002_003/cmems_mod_arc_phy_my_topaz4_P1D-m_202506/geoChunked.zarr',
      },
    },
    salinity: {
      anfc: {
        productId: 'ARCTIC_ANALYSISFORECAST_PHY_002_001',
        datasetId: 'cmems_mod_arc_phy_anfc_6km_detided_P1D-m_202311',
        stepMs: DAY_MS,
        defaultStartMs: Date.UTC(2021, 6, 5),
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-008/arco/ARCTIC_ANALYSISFORECAST_PHY_002_001/cmems_mod_arc_phy_anfc_6km_detided_P1D-m_202311/geoChunked.zarr',
      },
      my: {
        productId: 'ARCTIC_MULTIYEAR_PHY_002_003',
        datasetId: 'cmems_mod_arc_phy_my_topaz4_P1D-m_202506',
        stepMs: DAY_MS,
        zarrFallback:
          'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-001/arco/ARCTIC_MULTIYEAR_PHY_002_003/cmems_mod_arc_phy_my_topaz4_P1D-m_202506/geoChunked.zarr',
      },
    },
  },
];

const _tmpLocal = new THREE.Vector3();

export function computeCameraGeoFocus(camera, globe, earthRadius) {
  _tmpLocal.copy(camera.position);
  globe.worldToLocal(_tmpLocal);
  const dist = Math.max(_tmpLocal.length(), earthRadius * 1.0002);
  const dir = _tmpLocal.clone().normalize();
  const lat = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)));
  const lon = THREE.MathUtils.radToDeg(Math.atan2(-dir.z, dir.x));

  const halfFovRad = (camera.fov * 0.5) * DEG2RAD;
  const aspect = Math.max(camera.aspect || 1, 1);
  const diagHalfFov = Math.atan(Math.tan(halfFovRad) * Math.sqrt(1 + aspect * aspect));
  const sinGamma = (dist / earthRadius) * Math.sin(diagHalfFov);
  const rad =
    sinGamma >= 1
      ? Math.acos(Math.min(1, earthRadius / dist))
      : Math.asin(sinGamma) - diagHalfFov;
  const visDeg = Math.max(0.1, rad * RAD2DEG);

  return { lat, lon, visDeg, dist };
}

function pointInBbox(lat, lon, bbox, pad = 0) {
  return (
    lon >= bbox[0] - pad &&
    lon <= bbox[2] + pad &&
    lat >= bbox[1] - pad &&
    lat <= bbox[3] + pad
  );
}

export function pickRegionalModel(lat, lon, visDeg, currentRegionId = null) {
  for (const region of REGIONAL_MODELS) {
    const isCurrent = region.id === currentRegionId;
    const zoomLimit = isCurrent ? region.minZoomVisDeg + 1.8 : region.minZoomVisDeg;
    if (visDeg > zoomLimit) continue;
    const bboxPad = isCurrent ? 1.2 : 0;
    if (pointInBbox(lat, lon, region.bbox, bboxPad)) {
      return region;
    }
  }
  return null;
}

// Lazy per-dataset WMTS GetCapabilities time bounds cache so regional fetches never request out-of-range timestamps
const datasetBoundsCache = new Map();

function normalizeIso(raw) {
  return raw ? raw.trim().replace(/\.\d+(Z|[+-]\d\d:\d\d)$/i, '$1') : '';
}

function parseBoundsFromXml(xml, varName, stepMs) {
  let defaultStr = null;
  const values = [];

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const layers = Array.from(doc.getElementsByTagNameNS('*', 'Layer'));
    const target =
      layers.find(l => {
        const idEl = l.getElementsByTagNameNS('*', 'Identifier')[0];
        return idEl && idEl.textContent && idEl.textContent.trim().endsWith(`/${varName}`);
      }) || layers[0];

    if (target) {
      const dims = Array.from(target.getElementsByTagNameNS('*', 'Dimension'));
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
      const s = Date.parse(normalizeIso(parts[0]));
      const e = Date.parse(normalizeIso(parts[1]));
      if (Number.isFinite(s)) minMs = Math.min(minMs, Math.ceil(s / stepMs) * stepMs);
      if (Number.isFinite(e)) maxMs = Math.max(maxMs, Math.floor(e / stepMs) * stepMs);
    } else {
      const t = Date.parse(normalizeIso(parts[0]));
      if (Number.isFinite(t)) {
        const snapped = Math.floor(t / stepMs) * stepMs;
        minMs = Math.min(minMs, snapped);
        maxMs = Math.max(maxMs, snapped);
      }
    }
  }

  const defMs = Date.parse(normalizeIso(defaultStr));
  if (!Number.isFinite(maxMs) && Number.isFinite(defMs)) {
    maxMs = Math.floor(defMs / stepMs) * stepMs;
  }
  if (!Number.isFinite(minMs) && Number.isFinite(maxMs)) minMs = maxMs;
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) return null;
  return { minMs, maxMs };
}

export function fetchRegionalDatasetBounds(dsSpec, varName) {
  const path = `${dsSpec.productId}/${dsSpec.datasetId}`;
  const key = `${path}/${varName}`;
  if (datasetBoundsCache.has(key)) return datasetBoundsCache.get(key);

  const p = fetch(`${WMTS_BASE}/${path}?service=WMTS&request=GetCapabilities`)
    .then(async res => {
      if (!res.ok) return null;
      const xml = await res.text();
      return parseBoundsFromXml(xml, varName, dsSpec.stepMs);
    })
    .catch(() => null);

  datasetBoundsCache.set(key, p);
  return p;
}

export async function resolveRegionalDatasetForTime(region, layerKind, timeMs) {
  const entry = region?.[layerKind];
  if (!entry) return null;
  const varName =
    layerKind === 'waves' ? 'VHM0' : layerKind === 'temperature' ? 'thetao' : 'so';

  const [anfcBounds, myBounds] = await Promise.all([
    entry.anfc ? fetchRegionalDatasetBounds(entry.anfc, varName) : null,
    entry.my ? fetchRegionalDatasetBounds(entry.my, varName) : null,
  ]);

  const snap = (ms, stepMs) =>
    stepMs === DAY_MS ? Math.floor(ms / DAY_MS) * DAY_MS : Math.round(ms / stepMs) * stepMs;

  if (entry.anfc && anfcBounds) {
    const tAnfc = snap(timeMs, entry.anfc.stepMs);
    if (tAnfc >= anfcBounds.minMs && tAnfc <= anfcBounds.maxMs) {
      return {
        tier: 'ANFC',
        tierName: `${region.name} Analysis & Forecast`,
        spec: entry.anfc,
        bounds: anfcBounds,
        snappedMs: tAnfc,
      };
    }
  }

  if (entry.my && myBounds) {
    const tMy = snap(timeMs, entry.my.stepMs);
    if (tMy >= myBounds.minMs && tMy <= myBounds.maxMs) {
      return {
        tier: 'MY',
        tierName: `${region.name} Reanalysis`,
        spec: entry.my,
        bounds: myBounds,
        snappedMs: tMy,
      };
    }
  }

  // Out of regional time coverage (e.g., forecast beyond regional horizon) -> fall back to Global
  return null;
}

// Full-extent Water Level (zos / sla) model catalog for multi-model superposition at any point.
// Uses each product's real geographic coverage so overlapping regional + global models can be compared directly.
export const WATER_LEVEL_MODELS = [
  {
    id: 'nws',
    shortName: 'NWS',
    name: 'NW European Shelf',
    color: '#4ade80',
    bbox: [-16.0, 46.0, 13.0, 62.75],
    anfc: {
      productId: 'NWSHELF_ANALYSISFORECAST_PHY_004_013',
      datasetId: 'cmems_mod_nws_phy-ssh_anfc_1.5km-2D_PT1H-i_202511',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '1.5 km',
      defaultStartMs: Date.UTC(2024, 7, 4),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-041/arco/NWSHELF_ANALYSISFORECAST_PHY_004_013/cmems_mod_nws_phy-ssh_anfc_1.5km-2D_PT1H-i_202511/geoChunked.zarr',
    },
    my: {
      productId: 'NWSHELF_MULTIYEAR_PHY_004_009',
      datasetId: 'cmems_mod_nws_phy-ssh_my_7km-2D_PT1H-i_202112',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '7 km',
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-041/arco/NWSHELF_MULTIYEAR_PHY_004_009/cmems_mod_nws_phy-ssh_my_7km-2D_PT1H-i_202112/geoChunked.zarr',
    },
  },
  {
    id: 'ibi',
    shortName: 'IBI',
    name: 'Iberia–Biscay–Ireland',
    color: '#fb923c',
    bbox: [-19.08, 26.16, 5.09, 56.09],
    anfc: {
      productId: 'IBI_ANALYSISFORECAST_PHY_005_001',
      datasetId: 'cmems_mod_ibi_phy_anfc_0.027deg-2D_PT1H-m_202411',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '2.7 km',
      defaultStartMs: Date.UTC(2024, 9, 18),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/IBI_ANALYSISFORECAST_PHY_005_001/cmems_mod_ibi_phy_anfc_0.027deg-2D_PT1H-m_202411/geoChunked.zarr',
    },
    my: {
      productId: 'IBI_MULTIYEAR_PHY_005_002',
      datasetId: 'cmems_mod_ibi_phy-ssh_my_0.027deg_PT1H-m_202511',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '2.7 km',
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-032/arco/IBI_MULTIYEAR_PHY_005_002/cmems_mod_ibi_phy-ssh_my_0.027deg_PT1H-m_202511/geoChunked.zarr',
    },
  },
  {
    id: 'bal',
    shortName: 'BAL',
    name: 'Baltic Sea',
    color: '#facc15',
    bbox: [9.04, 53.0, 30.21, 65.9],
    anfc: {
      productId: 'BALTICSEA_ANALYSISFORECAST_PHY_003_006',
      datasetId: 'cmems_mod_bal_phy_anfc_PT1H-i_202611',
      varName: 'sla',
      stepMs: HOUR_MS,
      resolution: '2 km',
      defaultStartMs: Date.UTC(2024, 10, 2),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-002/arco/BALTICSEA_ANALYSISFORECAST_PHY_003_006/cmems_mod_bal_phy_anfc_PT1H-i_202611/geoChunked.zarr',
    },
    my: {
      productId: 'BALTICSEA_MULTIYEAR_PHY_003_011',
      datasetId: 'cmems_mod_bal_phy_my_P1D-m_202303',
      varName: 'sla',
      stepMs: DAY_MS,
      resolution: '2 km',
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-002/arco/BALTICSEA_MULTIYEAR_PHY_003_011/cmems_mod_bal_phy_my_P1D-m_202303/geoChunked.zarr',
    },
  },
  {
    id: 'med',
    shortName: 'MED',
    name: 'Mediterranean Sea',
    color: '#60a5fa',
    bbox: [-17.3, 30.18, 36.3, 45.98],
    anfc: {
      productId: 'MEDSEA_ANALYSISFORECAST_PHY_006_013',
      datasetId: 'cmems_mod_med_phy-ssh_anfc_4.2km-2D_PT1H-m_202611',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '4.2 km',
      defaultStartMs: Date.UTC(2024, 10, 1),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-033/arco/MEDSEA_ANALYSISFORECAST_PHY_006_013/cmems_mod_med_phy-ssh_anfc_4.2km-2D_PT1H-m_202611/geoChunked.zarr',
    },
    my: {
      productId: 'MEDSEA_MULTIYEAR_PHY_006_004',
      datasetId: 'cmems_mod_med_phy-ssh_my_4.2km_PT1H-m_202511',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '4.2 km',
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-035/arco/MEDSEA_MULTIYEAR_PHY_006_004/cmems_mod_med_phy-ssh_my_4.2km_PT1H-m_202511/geoChunked.zarr',
    },
  },
  {
    id: 'blk',
    shortName: 'BLK',
    name: 'Black Sea',
    color: '#f87171',
    bbox: [27.25, 40.5, 42.0, 47.33],
    anfc: {
      productId: 'BLKSEA_ANALYSISFORECAST_PHY_007_001',
      datasetId: 'cmems_mod_blk_phy-ssh_anfc_2.5km_PT1H-m_202611',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '2.5 km',
      defaultStartMs: Date.UTC(2024, 10, 1),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-004/arco/BLKSEA_ANALYSISFORECAST_PHY_007_001/cmems_mod_blk_phy-ssh_anfc_2.5km_PT1H-m_202611/geoChunked.zarr',
    },
    my: {
      productId: 'BLKSEA_MULTIYEAR_PHY_007_004',
      datasetId: 'cmems_mod_blk_phy-ssh_my_2.5km_P1D-m_202411',
      varName: 'zos',
      stepMs: DAY_MS,
      resolution: '2.5 km',
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-005/arco/BLKSEA_MULTIYEAR_PHY_007_004/cmems_mod_blk_phy-ssh_my_2.5km_P1D-m_202411/geoChunked.zarr',
    },
  },
  {
    id: 'arc',
    shortName: 'ARC',
    name: 'Arctic / North Atlantic',
    color: '#22d3ee',
    bbox: [-180.0, 45.0, 180.0, 90.0],
    // TOPAZ6 polar grid covers all longitudes >= 62°N plus the North Atlantic sector down to 45°N
    contains: (lat, lon) => lat >= 62.0 || (lat >= 45.0 && lon >= -75.0 && lon <= 45.0),
    anfc: {
      productId: 'ARCTIC_ANALYSISFORECAST_PHY_TIDE_002_015',
      datasetId: 'cmems_mod_arc_phy_anfc_3km-tide_PT1H-i_202611--ext--lowResolution',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '3 km',
      defaultStartMs: Date.UTC(2024, 6, 1),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-080/arco/ARCTIC_ANALYSISFORECAST_PHY_TIDE_002_015/cmems_mod_arc_phy_anfc_3km-tide_PT1H-i_202611--ext--lowResolution/geoChunked.zarr',
    },
    anfcAlt: {
      productId: 'ARCTIC_ANALYSISFORECAST_PHY_002_001',
      datasetId: 'cmems_mod_arc_phy_anfc_6km_detided_PT1H-i_202311',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '6 km',
      defaultStartMs: Date.UTC(2021, 6, 5),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-008/arco/ARCTIC_ANALYSISFORECAST_PHY_002_001/cmems_mod_arc_phy_anfc_6km_detided_PT1H-i_202311/geoChunked.zarr',
    },
    my: {
      productId: 'ARCTIC_MULTIYEAR_PHY_002_003',
      datasetId: 'cmems_mod_arc_phy_my_topaz4_P1D-m_202506',
      varName: 'zos',
      stepMs: DAY_MS,
      resolution: '12.5 km',
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-001/arco/ARCTIC_MULTIYEAR_PHY_002_003/cmems_mod_arc_phy_my_topaz4_P1D-m_202506/geoChunked.zarr',
    },
  },
  {
    id: 'glo',
    shortName: 'GLO',
    name: 'Global Physics',
    color: '#e2e8f0',
    bbox: [-180.0, -80.0, 180.0, 90.0],
    anfc: {
      productId: 'GLOBAL_ANALYSISFORECAST_PHY_001_024',
      datasetId: 'cmems_mod_glo_phy_anfc_0.083deg_PT1H-m_202406',
      varName: 'zos',
      stepMs: HOUR_MS,
      resolution: '1/12°',
      defaultStartMs: Date.UTC(2022, 5, 1),
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-014/arco/GLOBAL_ANALYSISFORECAST_PHY_001_024/cmems_mod_glo_phy_anfc_0.083deg_PT1H-m_202406/geoChunked.zarr',
    },
    my: {
      productId: 'GLOBAL_MULTIYEAR_PHY_001_030',
      datasetId: 'cmems_mod_glo_phy_my_0.083deg_P1D-m_202311',
      varName: 'zos',
      stepMs: DAY_MS,
      resolution: '1/12°',
      zarrFallback:
        'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-025/arco/GLOBAL_MULTIYEAR_PHY_001_030/cmems_mod_glo_phy_my_0.083deg_P1D-m_202311/geoChunked.zarr',
    },
  },
];

export function getOverlappingWaterLevelModels(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];
  return WATER_LEVEL_MODELS.filter(m =>
    m.contains ? m.contains(lat, lon) : pointInBbox(lat, lon, m.bbox, 0),
  );
}

export function estimateWaterLevelTier(model, timeMs) {
  if (model.anfc && timeMs >= (model.anfc.defaultStartMs ?? Infinity)) return 'anfc';
  if (model.anfcAlt && timeMs >= (model.anfcAlt.defaultStartMs ?? Infinity)) return 'anfcAlt';
  return 'my';
}

export async function resolveWaterLevelDatasetForTime(model, timeMs) {
  if (!model) return null;
  const [anfcBounds, altBounds, myBounds] = await Promise.all([
    model.anfc ? fetchRegionalDatasetBounds(model.anfc, model.anfc.varName) : null,
    model.anfcAlt ? fetchRegionalDatasetBounds(model.anfcAlt, model.anfcAlt.varName) : null,
    model.my ? fetchRegionalDatasetBounds(model.my, model.my.varName) : null,
  ]);

  if (model.anfc && anfcBounds && timeMs >= anfcBounds.minMs) {
    return {
      tier: 'ANFC',
      tierName: `${model.name} ANFC (${model.anfc.resolution})`,
      spec: model.anfc,
      bounds: anfcBounds,
    };
  }
  if (model.anfcAlt && altBounds && timeMs >= altBounds.minMs) {
    return {
      tier: 'ANFC',
      tierName: `${model.name} ANFC (${model.anfcAlt.resolution})`,
      spec: model.anfcAlt,
      bounds: altBounds,
    };
  }
  if (model.my && myBounds && timeMs >= myBounds.minMs && timeMs <= myBounds.maxMs) {
    return {
      tier: 'MY',
      tierName: `${model.name} MY (${model.my.resolution})`,
      spec: model.my,
      bounds: myBounds,
    };
  }
  // Fallback if GetCapabilities transiently failed
  const est = estimateWaterLevelTier(model, timeMs);
  const spec = model[est] || model.anfc || model.my;
  if (!spec) return null;
  return {
    tier: est === 'my' ? 'MY' : 'ANFC',
    tierName: `${model.name} (${spec.resolution})`,
    spec,
    bounds: { minMs: spec.defaultStartMs ?? null, maxMs: null },
  };
}
