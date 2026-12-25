import * as THREE from 'three';
import { isMobileDevice } from './deviceTier.js';

function createRenderer() {
  const mobile = isMobileDevice();
  const renderer = new THREE.WebGLRenderer({
    antialias: !mobile,
    powerPreference: mobile ? 'default' : 'high-performance',
    stencil: false,
  });

  // Cap DPR to keep mobile fill-rate and VRAM well within smartphone limits
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.5 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = false;
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.autoClear = true;
  renderer.setClearColor(0x020408, 1);
  renderer.physicallyCorrectLights = true;

  return renderer;
}

export { createRenderer };
