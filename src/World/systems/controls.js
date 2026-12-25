import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GUI } from 'three/examples/jsm/libs/dat.gui.module.js';
import { getWindTierConfig } from '../components/windConfig.js';
import { WAVE_CREST_COLOR } from '../components/waveConfig.js';
import {
  EARTH_RADIUS,
  MAX_DISTANCE,
  MIN_ALTITUDE,
  MIN_DISTANCE,
} from '../components/camera.js';

const VALID_OCEAN_LAYERS = new Set(['waves', 'temperature', 'salinity', 'none']);

function createControls(camera, canvas, rotation) {
  const controls = new OrbitControls(camera, canvas);

  controls.enableDamping = true;
  controls.autoRotate = false;
  controls.autoRotateSpeed = rotation;
  controls.enablePan = false;
  controls.enableKeys = false;
  controls.minDistance = MIN_DISTANCE;
  controls.maxDistance = MAX_DISTANCE;
  controls.zoomSpeed = 0.85;

  const updateCameraDynamics = () => {
    const distance = camera.position.distanceTo(controls.target);
    const altitude = Math.max(MIN_ALTITUDE, distance - EARTH_RADIUS);

    // Keep camera near-plane strictly below 15% of surface altitude so it never slices the globe
    const targetNear = THREE.MathUtils.clamp(altitude * 0.15, 0.015, 2.0);
    if (Math.abs(targetNear - camera.near) / camera.near > 0.02) {
      camera.near = targetNear;
      camera.updateProjectionMatrix();
    }

    // Scale zoom speed by altitude/distance so wheel & pinch glide smoothly instead of jumping into the surface
    controls.zoomSpeed = THREE.MathUtils.clamp((altitude / distance) * 3.5, 0.0025, 1.0);

    // 1:1 surface-locked dragging up close, lively orbit from deep space
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    const surface1to1 = (altitude * tanHalfFov) / (Math.PI * EARTH_RADIUS);
    const farT = THREE.MathUtils.smoothstep(altitude, 140, 950);
    controls.rotateSpeed = THREE.MathUtils.clamp(surface1to1 * 1.15 + 0.55 * farT, 0.00012, 0.82);
  };

  updateCameraDynamics();
  controls.tick = () => {
    updateCameraDynamics();
    controls.update();
  };
  return controls;
}

function initParams() {
  const windCfg = getWindTierConfig();
  const q = new URLSearchParams(window.location.search);
  const flag = (key, def) => {
    const v = q.get(key);
    if (v === '0' || v === 'false') return false;
    if (v === '1' || v === 'true') return true;
    return def;
  };
  const qOcean = (q.get('ocean') || '').toLowerCase();
  const oceanLayer = VALID_OCEAN_LAYERS.has(qOcean) ? qOcean : 'waves';
  const qClouds = (q.get('clouds') || '').toLowerCase();
  const showClouds = qClouds === '0' || qClouds === 'false' ? false : true;
  const cloudMode =
    qClouds === 'precip' ? 'precip' : qClouds === 'static' ? 'static' : 'auto';

  return {
    sunLight: 2.2,
    sunRays: 1.0,
    atmosphereIntensity: 1.0,
    earthRotation: 0,
    showClouds,
    cloudMode,
    cloudOpacity: 0.46,

    oceanLayer,
    oceanOpacity: 0.72,

    showWind: flag('wind', true),
    windSpeed: windCfg.defaultSpeed,
    windOpacity: 0.92,
    windDensity: windCfg.defaultDensity,
    windStyle: 'speed',

    showWaves: flag('waves', true),
    showWaveHeight: flag('waveHeight', true),
    waveColor: WAVE_CREST_COLOR.storm,
    waveHeightOpacity: 0.55,
    waveOpacity: 0.90,
    waveSpeed: 0.25,
    waveDensity: 0.85,

    mapHeight: 2,
    dynamicTiles: true,
    satelliteMix: 1.0,
  };
}

function syncLegends(params, earth) {
  if (earth) {
    earth.syncLayerUi();
    return;
  }
  const windEl = document.getElementById('wind-legend');
  if (windEl) windEl.hidden = !params.showWind || params.windStyle !== 'speed';
}

function initGui(params, earth) {
  const gui = new GUI({ width: 270 });
  gui.close();

  let waveFolder = null;
  let physicsFolder = null;
  const syncFolderVisibility = layer => {
    if (waveFolder) waveFolder.domElement.style.display = layer === 'waves' ? '' : 'none';
    if (physicsFolder) {
      physicsFolder.domElement.style.display =
        layer === 'temperature' || layer === 'salinity' ? '' : 'none';
    }
  };

  gui
    .add(params, 'oceanLayer', {
      Waves: 'waves',
      'Temperature (SST)': 'temperature',
      'Salinity (SSS)': 'salinity',
      None: 'none',
    })
    .name('Ocean layer')
    .onChange(layer => {
      syncFolderVisibility(layer);
      if (earth) earth.setOceanLayer(layer);
    });
  gui.add(params, 'earthRotation', 0, 0.0006).name('Rotation speed');
  gui
    .add(params, 'showClouds')
    .name('Show clouds')
    .onChange(() => {
      if (earth) earth.refreshCloudsMode();
    });
  gui
    .add(params, 'cloudMode', {
      'Auto (FC Precip)': 'auto',
      'WN3 Precip (0.1°)': 'precip',
      'Static MODIS': 'static',
    })
    .name('Cloud source')
    .onChange(() => {
      if (earth) earth.refreshCloudsMode();
    });
  gui.add(params, 'satelliteMix', 0, 1, 0.01).name('Satellite blend');

  const windFolder = gui.addFolder('Wind (top)');
  windFolder
    .add(params, 'showWind')
    .name('Show wind')
    .onChange(() => {
      if (earth) earth.refreshWindVisibility();
      else syncLegends(params, earth);
    });
  windFolder
    .add(params, 'windStyle', { Speed: 'speed', White: 'white' })
    .name('Style')
    .onChange(() => syncLegends(params, earth));
  windFolder.add(params, 'windOpacity', 0.1, 1.0, 0.02).name('Opacity');
  windFolder.add(params, 'windSpeed', 0.1, 2.0, 0.02).name('Speed');
  windFolder.add(params, 'windDensity', 0.2, 1.0, 0.05).name('Field density');
  windFolder.open();

  waveFolder = gui.addFolder('Waves');
  waveFolder.add(params, 'showWaves').name('Show waves').onChange(() => syncLegends(params, earth));
  waveFolder
    .addColor(params, 'waveColor')
    .name('Crest color')
    .onChange(hex => {
      if (earth && earth.waveField) earth.waveField.setCrestColor(hex);
    });
  waveFolder
    .add(params, 'showWaveHeight')
    .name('Show wave height')
    .onChange(() => syncLegends(params, earth));
  waveFolder.add(params, 'waveHeightOpacity', 0.15, 0.9, 0.02).name('Height opacity');
  waveFolder.add(params, 'waveOpacity', 0.15, 1.0, 0.02).name('Crest opacity');
  waveFolder.add(params, 'waveSpeed', 0.2, 2.0, 0.05).name('Speed');
  waveFolder.add(params, 'waveDensity', 0.2, 1.0, 0.05).name('Density');
  waveFolder.open();

  physicsFolder = gui.addFolder('Ocean (SST / SSS)');
  physicsFolder.add(params, 'oceanOpacity', 0.15, 0.95, 0.02).name('Layer opacity');
  physicsFolder.open();

  const spaceFolder = gui.addFolder('Space & lighting');
  spaceFolder.add(params, 'sunLight', 0.5, 3.5, 0.05).name('Sun intensity');
  spaceFolder.add(params, 'sunRays', 0.0, 1.5, 0.05).name('Sun rays');
  spaceFolder.add(params, 'atmosphereIntensity', 0.0, 2.0, 0.05).name('Atmosphere');
  spaceFolder.add(params, 'cloudOpacity', 0.1, 1.0, 0.02).name('Cloud opacity');

  syncFolderVisibility(params.oceanLayer);
  syncLegends(params, earth);
  return gui;
}

export { createControls, initParams, initGui };
