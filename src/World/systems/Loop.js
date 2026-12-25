import { Clock } from 'three';

const clock = new Clock();

class Loop {
  constructor(camera, scene, renderer) {
    this.camera = camera;
    this.scene = scene;
    this.renderer = renderer;
    this.updatables = [];
  }

  start(stats, orbitControls, sun, earth, params, zoomControl, pointInspector, godRaysPass) {
    this.renderer.setAnimationLoop(() => {
      const delta = this.tick();
      if (stats) stats.update();
      orbitControls.update();
      if (zoomControl) zoomControl.tick();
      earth.updateTextures(params, this.camera);
      earth.updateTiles();
      earth.updateRegionalFocus(this.camera);
      earth.updateSunDirection(sun.spotLight.position, this.camera);
      sun.update(params, this.camera);

      if (params.earthRotation !== 0) {
        earth.sphereMesh.rotation.y += params.earthRotation;
        earth.sphereMesh.updateMatrixWorld();
      }
      earth.updateMeteo(delta, this.camera, sun.spotLight.position);
      earth.updateClouds(params, this.camera);
      if (pointInspector) pointInspector.updateLeader();

      this.renderer.render(this.scene, this.camera);
      if (godRaysPass) godRaysPass.render(this.camera, sun, params);
    });
  }

  stop() {
    this.renderer.setAnimationLoop(null);
  }

  tick() {
    const delta = clock.getDelta();
    for (const object of this.updatables) {
      object.tick(delta);
    }
    return delta;
  }
}

export { Loop };
