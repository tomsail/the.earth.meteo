import * as THREE from 'three';
import { isMobileDevice } from '../systems/deviceTier.js';

function createStarfieldDome() {
  const geo = new THREE.IcosahedronBufferGeometry(14000, 2);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec3 vDir;

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      void main() {
        vec3 d = normalize(vDir);
        vec3 col = vec3(0.012, 0.018, 0.032);
        // Subtle galactic band
        float band = exp(-pow(dot(d, normalize(vec3(0.35, 0.72, -0.58))) * 3.8, 2.0));
        col += vec3(0.018, 0.025, 0.048) * band;

        // Crisp procedural stars (zero texture VRAM)
        vec3 cell = floor(d * 190.0);
        float h = hash31(cell);
        if (h > 0.992) {
          vec3 center = (cell + 0.5) / 190.0;
          float dist = length(d - normalize(center)) * 190.0;
          float star = smoothstep(0.32, 0.04, dist) * ((h - 0.992) / 0.008);
          vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.94, 0.82), hash31(cell + 17.0));
          col += tint * star * 0.95;
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  return new THREE.Mesh(geo, mat);
}

function createScene() {
  const scene = new THREE.Scene();

  if (isMobileDevice()) {
    scene.background = new THREE.Color(0x05080c);
    scene.add(createStarfieldDome());
  } else {
    const r = './textures/cube/MilkyWay/';
    const urls = [
      `${r}dark-s_px.jpg`,
      `${r}dark-s_nx.jpg`,
      `${r}dark-s_py.jpg`,
      `${r}dark-s_ny.jpg`,
      `${r}dark-s_pz.jpg`,
      `${r}dark-s_nz.jpg`,
    ];
    const textureCube = new THREE.CubeTextureLoader().load(urls);
    textureCube.encoding = THREE.sRGBEncoding;
    scene.background = textureCube;
  }

  return scene;
}

export { createScene };
