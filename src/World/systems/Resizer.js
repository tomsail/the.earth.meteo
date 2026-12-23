import { isMobileDevice } from './deviceTier.js';

const setSize = (camera, renderer) => {
  const mobile = isMobileDevice();
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();

  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.5 : 2));
};

class Resizer {
  constructor(container, camera, renderer) {
    setSize(camera, renderer);

    window.addEventListener('resize', () => {
      setSize(camera, renderer);
      this.onResize();
    });
  }
  onResize() {}
}

export { Resizer };
