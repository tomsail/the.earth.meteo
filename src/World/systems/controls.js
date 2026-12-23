import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GUI } from 'three/examples/jsm/libs/dat.gui.module.js';
import { getWindTierConfig } from '../components/windConfig.js';

function createControls(camera, canvas, rotation) {
  const controls = new OrbitControls(camera, canvas);

  controls.enableDamping = true;
  controls.autoRotate = false;
  controls.autoRotateSpeed = rotation;
  controls.enablePan = false;
  controls.minDistance = 255.8;
  controls.maxDistance = 2200;
  controls.zoomSpeed = 0.85;

  const updateRotateSpeed = () => {
    const distance = camera.position.distanceTo(controls.target);
    const zoomRange = controls.maxDistance - controls.minDistance;
    const normalizedDistance = Math.min(
      1,
      Math.max(0, (distance - controls.minDistance) / zoomRange),
    );
    controls.rotateSpeed = 0.08 + 0.77 * Math.sqrt(normalizedDistance);
  };

  updateRotateSpeed();
  controls.tick = () => {
    updateRotateSpeed();
    controls.update();
  };
  return controls;
}

function initParams() {
  const windCfg = getWindTierConfig();
  const qSource = new URLSearchParams(window.location.search).get('source');
  const meteoSource = qSource === 'cmems' ? 'cmems' : 'era5';
  return {
    meteoSource,
    sunLight: 2,
    earthRotation: 0,
    showClouds: false,

    showWind: true,
    windSpeed: windCfg.defaultSpeed,
    windOpacity: 0.92,
    windDensity: windCfg.defaultDensity,
    windStyle: 'speed',

    showIsobars: true,
    isobarInterval: 5,
    isobarOpacity: 0.55,
    isobarStyle: 'classic',

    mapHeight: 2,
    dynamicTiles: true,
    satelliteMix: 1.0,
  };
}

function syncWindLegend(params) {
  const el = document.getElementById('wind-legend');
  if (!el) return;
  el.hidden = !params.showWind || params.windStyle !== 'speed';
}

function initGui(params, earth) {
  const gui = new GUI({ width: 270 });
  gui.close();

  gui
    .add(params, 'meteoSource', {
      'ERA5 · Storm Ciara': 'era5',
      'CMEMS · Live NRT': 'cmems',
    })
    .name('Data source')
    .onChange(source => {
      if (earth) earth.setMeteoSource(source);
    });
  gui.add(params, 'earthRotation', 0, 0.0006).name('Rotation speed');
  gui.add(params, 'showClouds').name('Show clouds');
  gui.add(params, 'satelliteMix', 0, 1, 0.01).name('Satellite blend');

  const windFolder = gui.addFolder('Wind');
  windFolder.add(params, 'showWind').name('Show wind').onChange(() => syncWindLegend(params));
  windFolder
    .add(params, 'windStyle', { Speed: 'speed', White: 'white' })
    .name('Style')
    .onChange(() => syncWindLegend(params));
  windFolder.add(params, 'windOpacity', 0.1, 1.0, 0.02).name('Opacity');
  windFolder.add(params, 'windSpeed', 0.1, 2.0, 0.02).name('Speed');
  windFolder.add(params, 'windDensity', 0.2, 1.0, 0.05).name('Field density');
  windFolder.open();

  const isobarFolder = gui.addFolder('Pressure isobars');
  isobarFolder.add(params, 'showIsobars').name('Show isobars');
  isobarFolder
    .add(params, 'isobarInterval', { '2.5 hPa': 2.5, '5 hPa': 5, '10 hPa': 10 })
    .name('Interval');
  isobarFolder
    .add(params, 'isobarStyle', { Classic: 'classic', Pressure: 'pressure' })
    .name('Style');
  isobarFolder.add(params, 'isobarOpacity', 0.1, 1.0, 0.02).name('Opacity');
  isobarFolder.open();

  syncWindLegend(params);
  return gui;
}

export { createControls, initParams, initGui };
