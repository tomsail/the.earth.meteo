import { createCamera, calcPosFromLatLonRad, DISTCAM } from './components/camera.js';
import { createScene } from './components/scene.js';
import { Earth } from './components/earth.js';
import { Sun } from './components/sun.js';

import { Resizer } from './systems/Resizer.js';
import { Loop } from './systems/Loop.js';
import { createRenderer } from './systems/renderer.js';
import { createControls, initGui, initParams } from './systems/controls.js';
import { isMobileDevice } from './systems/deviceTier.js';
import Stats from 'three/examples/jsm/libs/stats.module.js';

const camRotation = 0.2;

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
    this.stats = !mobile && window.innerWidth > 600 ? new Stats() : null;
    if (this.stats) container.appendChild(this.stats.dom);

    this.orbitControls = createControls(this.camera, this.renderer.domElement, camRotation);
    this.orbitControls.addEventListener('start', () => {
      this.userInteracted = true;
    });

    this.resizer = new Resizer(container, this.camera, this.renderer);

    this.gui = initGui(this.params, this.earth);
    if (!mobile && window.innerWidth > 600) this.gui.open();
  }

  setLocation(lat, lon, dist = DISTCAM) {
    if (this.userInteracted) return;
    const [x, y, z] = calcPosFromLatLonRad(lat, lon, dist);
    this.camera.position.set(x, y, z);
    this.orbitControls.update();
  }

  init() {
    this.sun.initLight();
    this.sun.addToScene(this.scene);

    this.earth.addToScene(this.scene);
    this.earth.initializeTiles(this.camera);

    this.loop = new Loop(this.camera, this.scene, this.renderer);
    this.loop.updatables.push(this.orbitControls);
  }

  start() {
    this.loop.start(this.stats, this.orbitControls, this.sun, this.earth, this.params);
  }

  stop() {
    this.loop.stop();
  }
}

export { World };
