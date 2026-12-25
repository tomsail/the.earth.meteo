import * as THREE from 'three';

function createStarfieldDome() {
  const geo = new THREE.IcosahedronBufferGeometry(14200, 3);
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

      vec3 hash33(vec3 p) {
        p = fract(p * vec3(0.1031, 0.1030, 0.0973));
        p += dot(p, p.yxz + 33.33);
        return fract((p.xxy + p.yxx) * p.zyx);
      }

      float noise3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash31(i + vec3(0, 0, 0));
        float n100 = hash31(i + vec3(1, 0, 0));
        float n010 = hash31(i + vec3(0, 1, 0));
        float n110 = hash31(i + vec3(1, 1, 0));
        float n001 = hash31(i + vec3(0, 0, 1));
        float n101 = hash31(i + vec3(1, 0, 1));
        float n011 = hash31(i + vec3(0, 1, 1));
        float n111 = hash31(i + vec3(1, 1, 1));
        return mix(
          mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
          mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
          f.z
        );
      }

      float fbm(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise3(p);
          p = p * 2.07 + vec3(13.1, 7.7, 5.3);
          a *= 0.5;
        }
        return v;
      }

      vec3 starTint(float temp) {
        // Authentic O/B blue-white -> A/F pure white -> G warm -> K/M amber-orange spectral tints
        if (temp < 0.25) return mix(vec3(0.66, 0.80, 1.0), vec3(0.86, 0.92, 1.0), temp * 4.0);
        if (temp < 0.65) return mix(vec3(0.92, 0.95, 1.0), vec3(1.0, 0.97, 0.90), (temp - 0.25) * 2.5);
        return mix(vec3(1.0, 0.92, 0.78), vec3(1.0, 0.74, 0.52), (temp - 0.65) / 0.35);
      }

      vec3 starLayer(vec3 d, float scale, float threshold, float size, float gain) {
        vec3 p = d * scale;
        vec3 cell = floor(p);
        vec3 rnd = hash33(cell);
        if (rnd.x < threshold) return vec3(0.0);

        vec3 starDir = normalize(cell + 0.18 + 0.64 * rnd);
        float dist = length(d - starDir) * scale;
        float mag = (rnd.x - threshold) / (1.0 - threshold);
        float lum = pow(mag, 2.2) * gain;
        float core = exp(-dist * dist / (size * size));
        float halo = exp(-dist / (size * 2.6)) * 0.18 * mag;
        return starTint(rnd.y) * (core + halo) * lum;
      }

      void main() {
        vec3 d = normalize(vDir);

        // Ink-black deep space base
        vec3 col = vec3(0.004, 0.006, 0.012);

        // Subtle Milky Way galactic band tilted ~60 deg to Earth's equatorial plane
        vec3 galNorth = normalize(vec3(0.42, 0.68, -0.60));
        float galLat = abs(dot(d, galNorth));
        float band = exp(-pow(galLat * 4.2, 2.0));
        float coreDir = max(0.0, dot(d, normalize(vec3(-0.62, 0.12, -0.77))));
        float bulge = exp(-pow(galLat * 2.6, 2.0)) * pow(coreDir, 2.2);

        float cloud = fbm(d * 5.2 + vec3(1.4, -0.8, 2.1));
        float dustRift = smoothstep(0.44, 0.68, fbm(d * 9.5 + vec3(4.2, 1.7, -3.3)));
        float mw = (band * 0.75 + bulge * 0.9) * smoothstep(0.28, 0.78, cloud) * (1.0 - dustRift * 0.68);
        col += mix(vec3(0.016, 0.022, 0.040), vec3(0.036, 0.032, 0.044), bulge) * mw;

        // Three crisp pinpoint magnitude strata (no blurry magnified cubemap blobs)
        col += starLayer(d, 130.0, 0.9925, 0.055, 1.35);
        col += starLayer(d, 260.0, 0.9860, 0.075, 0.75);
        float fineThresh = mix(0.985, 0.962, band * (1.0 - dustRift * 0.4));
        col += starLayer(d, 480.0, fineThresh, 0.11, 0.36);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = -10;
  return mesh;
}

function createScene() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x020408);
  scene.add(createStarfieldDome());
  return scene;
}

export { createScene };
