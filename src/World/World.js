import {
  createCamera,
  calcPosFromLatLonRad,
  clampCameraDistance,
  DISTCAM,
} from './components/camera.js';
import { createScene } from './components/scene.js';
import { Earth } from './components/earth.js';
import { Sun } from './components/sun.js';

import { Resizer } from './systems/Resizer.js';
import { Loop } from './systems/Loop.js';
import { createRenderer } from './systems/renderer.js';
import { createControls, initGui, initParams } from './systems/controls.js';
import { isMobileDevice } from './systems/deviceTier.js';
import { snapToHourMs } from './systems/cmemsRaster.js';
import { TimeControl } from './systems/timeControl.js';
import { ZoomControl } from './systems/zoomControl.js';
import { PointInspector } from './systems/pointInspector.js';
import { GodRaysPass } from './systems/godRaysPass.js';
import Stats from 'three/examples/jsm/libs/stats.module.js';

const camRotation = 0.2;

function parseRequestedTimeMs() {
  const raw = new URLSearchParams(window.location.search).get('time');
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? snapToHourMs(ms) : null;
}

class World {
  constructor(container, lat, lon, dist) {
    this.renderer = createRenderer();
    this.params = initParams();
    this.sun = new Sun(this.params);
    this.earth = new Earth(this.params, this.renderer);
    this.camera = createCamera(lat, lon, dist);
    this.scene = createScene();
    this.userInteracted = false;

    container.appendChild(this.renderer.domElement);

    const mobile = isMobileDevice();
    document.body.classList.toggle('is-mobile', mobile);
    this.stats = !mobile && window.innerWidth > 600 ? new Stats() : null;
    if (this.stats) {
      this.stats.dom.classList.add('fps-stats');
      this.stats.dom.style.top = '46px';
      this.stats.dom.style.left = '12px';
      container.appendChild(this.stats.dom);
    }

    this.orbitControls = createControls(this.camera, this.renderer.domElement, camRotation);
    this.orbitControls.addEventListener('start', () => {
      this.userInteracted = true;
    });

    this.resizer = new Resizer(container, this.camera, this.renderer);
    this.godRaysPass = new GodRaysPass(this.renderer);
    this.resizer.onResize = () => {
      this.godRaysPass.resize(window.innerWidth, window.innerHeight);
    };

    this.gui = initGui(this.params, this.earth);
    if (!mobile && window.innerWidth > 600) this.gui.open();

    this.timeControl = new TimeControl({
      onChange: (timeMs, { isRapid } = {}) => {
        this.sun.setDate(new Date(timeMs));
        this.earth.setTime(timeMs, { isRapid });
        if (this.pointInspector) this.pointInspector.onTimelineOrLayerChange();
      },
    });

    this.zoomControl = mobile
      ? null
      : new ZoomControl({
          camera: this.camera,
          orbitControls: this.orbitControls,
          globe: this.earth.sphereMesh,
          onUserInteract: () => {
            this.userInteracted = true;
          },
        });

    this.pointInspector = new PointInspector({
      camera: this.camera,
      domElement: this.renderer.domElement,
      earth: this.earth,
      params: this.params,
      onSeekTime: timeMs => {
        this.timeControl.setTimeMs(timeMs, { emit: true });
      },
    });
    this.earth.onLayerVisibilityChange = () => {
      this.pointInspector.onTimelineOrLayerChange();
    };
  }

  setLocation(lat, lon, dist = DISTCAM) {
    if (this.userInteracted) return;
    const [x, y, z] = calcPosFromLatLonRad(lat, lon, clampCameraDistance(dist));
    this.camera.position.set(x, y, z);
    this.orbitControls.tick();
    if (this.zoomControl) this.zoomControl.sync(true);
  }

  init() {
    this.sun.initLight();
    this.sun.addToScene(this.scene);

    this.earth.addToScene(this.scene);
    this.earth.initializeTiles(this.camera);
    this.earth.initMeteo({
      requestedMs: parseRequestedTimeMs(),
      onReady: (caps, activeMs) => {
        this.sun.setDate(new Date(activeMs));
        this.timeControl.configure(caps, activeMs);
      },
      onCapsUpdate: (caps, activeMs) => {
        this.timeControl.configure(caps, activeMs);
      },
      onLoadingChange: loading => {
        this.timeControl.setLoading(loading);
      },
    });

    this.loop = new Loop(this.camera, this.scene, this.renderer);
    this.loop.updatables.push(this.orbitControls);
  }

  start() {
    this.loop.start(
      this.stats,
      this.orbitControls,
      this.sun,
      this.earth,
      this.params,
      this.zoomControl,
      this.pointInspector,
      this.godRaysPass,
    );
  }

  stop() {
    this.loop.stop();
  }
}

export { World };
