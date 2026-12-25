import * as THREE from 'three';
import { CLOUDS_SHELL_RADIUS } from './camera.js';
import { isMobileDevice } from '../systems/deviceTier.js';

const CLOUD_VERTEX_SHADER = `
varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vLocalDir;

void main() {
  vUv = uv;
  vLocalDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const CLOUD_FRAGMENT_SHADER = `
precision highp float;

uniform sampler2D uCloudMap;
uniform vec3 uSunDir;
uniform vec3 uSunLocalDir;
uniform float uOpacity;
uniform float uSunIntensity;
uniform float uPrecipMode;

varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vLocalDir;

void main() {
  vec4 tex = texture2D(uCloudMap, vUv);
  float raw = tex.r;
  float rainCore = uPrecipMode > 0.5 ? tex.g : 0.0;

  // Crisp cloud density gate: clean dry sky, billowing orbital fronts & storm towers
  float density = uPrecipMode > 0.5
    ? smoothstep(0.03, 0.88, raw)
    : smoothstep(0.06, 0.92, raw);
  if (density < 0.008) discard;

  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  float NdotL = dot(N, L);
  float NdotV = clamp(dot(N, V), 0.0, 1.0);

  // Tangent-plane self-shadowing toward sun gives thick storm decks & rain fronts 3D cloud-top relief
  vec3 p = normalize(vLocalDir);
  vec3 east = normalize(vec3(p.z, 0.0, -p.x) + vec3(0.0, 0.0, 1e-5));
  vec3 north = cross(p, east);
  vec3 sunLoc = normalize(uSunLocalDir);
  float stepLen = uPrecipMode > 0.5 ? 0.0018 : 0.0014;
  vec2 sunUvStep = vec2(dot(sunLoc, east), dot(sunLoc, north)) * stepLen;
  float sunNeighbor = texture2D(
    uCloudMap,
    vec2(fract(vUv.x + sunUvStep.x), clamp(vUv.y + sunUvStep.y, 0.002, 0.998))
  ).r;
  float relief = clamp(0.86 + (raw - sunNeighbor) * 1.55, 0.50, 1.22);

  float dayMask = smoothstep(-0.14, 0.22, NdotL);
  float diffuse = clamp(NdotL * 0.92 + 0.10, 0.0, 1.0);
  float twilight = exp(-pow((NdotL - 0.01) / 0.14, 2.0));

  // Sunlit bright cloud tops -> warm peach-amber terminator -> clean cool night slate
  vec3 sunTint = mix(vec3(1.02, 1.01, 0.99), vec3(1.38, 0.56, 0.26), twilight * 0.85);
  vec3 dayCol = sunTint * (diffuse * relief * 0.95 + 0.07) * max(0.3, uSunIntensity * 0.55);

  // Subtle limb sky-blue tint on distant clouds near Earth's horizon
  float limb = pow(1.0 - NdotV, 3.0);
  dayCol = mix(dayCol, vec3(0.42, 0.70, 1.0) * 0.72, limb * 0.26 * dayMask);

  // Clean cool moonlit night clouds (no blotchy city lights underneath)
  vec3 nightCol = vec3(0.022, 0.038, 0.074) * (0.65 + 0.55 * density);

  vec3 col = mix(nightCol, dayCol, dayMask);

  // In WeatherNext 3 precipitation-proxy mode, infuse heavy rain cores with subtle DeepMind Weather Lab
  // cyan -> sapphire -> violet storm intensity shading (also gently visible across the night side)
  if (uPrecipMode > 0.5 && rainCore > 0.01) {
    vec3 precipTint = mix(
      vec3(0.32, 0.84, 1.0),
      mix(vec3(0.18, 0.46, 1.0), vec3(0.68, 0.34, 1.0), smoothstep(0.48, 0.95, rainCore)),
      smoothstep(0.12, 0.65, rainCore)
    );
    float coreMix = smoothstep(0.04, 0.82, rainCore);
    float nightGlow = mix(0.42, 1.0, dayMask);
    col = mix(col, precipTint * (0.78 + 0.32 * relief) * nightGlow, coreMix * 0.58);
    // Gentle luminous rain-core lift on the night hemisphere so forecast storm bands stay readable
    col += precipTint * coreMix * (1.0 - dayMask) * 0.22;
  }

  // ACES-like filmic curve + sRGB encode to match main Earth pipeline
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));

  float alphaGain = uPrecipMode > 0.5 ? mix(0.88, 1.15, rainCore) : 1.0;
  float alpha = clamp(pow(density, 0.78) * uOpacity * alphaGain, 0.0, 0.94);
  gl_FragColor = vec4(col, alpha);
}
`;

export function renderPrecipLegendBar() {
  const bar = document.querySelector('#ocean-legend .ocean-legend-bar');
  const ticks = document.querySelector('#ocean-legend .legend-ticks');
  if (bar) {
    bar.style.background =
      'linear-gradient(90deg, rgba(226,238,248,0.65) 0%, #e6f3ff 22%, #38d9ff 48%, #2979ff 74%, #9b5cff 100%)';
  }
  if (ticks) {
    const labels = ['0.1', '0.5', '2', '6', '15+ mm/h'];
    ticks.textContent = '';
    for (const lbl of labels) {
      const el = document.createElement('span');
      el.textContent = lbl;
      ticks.appendChild(el);
    }
  }
}

export class CloudLayer {
  constructor(params, { cloudTexture }) {
    this.mobile = isMobileDevice();
    this.isPrecipProxy = false;
    this.uniforms = {
      uCloudMap: { value: cloudTexture },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uSunLocalDir: { value: new THREE.Vector3(1, 0, 0) },
      uOpacity: { value: 0.0 },
      uSunIntensity: { value: params.sunLight ?? 2.2 },
      uPrecipMode: { value: 0.0 },
    };

    // Match Earth tessellation so cloud deck stays strictly outside Earth + wind shell everywhere
    const geo = new THREE.SphereBufferGeometry(
      CLOUDS_SHELL_RADIUS,
      this.mobile ? 128 : 192,
      this.mobile ? 96 : 128,
    );
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: CLOUD_VERTEX_SHADER,
      fragmentShader: CLOUD_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.renderOrder = 4;
    this.currentEffectiveOpacity = 0.0;
    this._invQuat = new THREE.Quaternion();
  }

  setCloudTexture(tex, { isPrecipProxy = false } = {}) {
    if (tex) this.uniforms.uCloudMap.value = tex;
    this.isPrecipProxy = Boolean(isPrecipProxy);
    this.uniforms.uPrecipMode.value = this.isPrecipProxy ? 1.0 : 0.0;
  }

  update(params, camera, sunDirection, earthMesh) {
    if (!params.showClouds) {
      this.mesh.visible = false;
      this.currentEffectiveOpacity = 0.0;
      return;
    }

    const dist = camera ? camera.position.length() : 900;
    // Live WeatherNext 3 precipitation clouds stay visible deeper into regional storm zooms;
    // decorative static MODIS clouds fade out earlier so regional satellite imagery stays clear.
    const zoomFade = this.isPrecipProxy
      ? THREE.MathUtils.smoothstep(dist, 258, 278)
      : THREE.MathUtils.smoothstep(dist, 300, 440);
    const baseOpacity = this.isPrecipProxy
      ? Math.min(0.92, (params.cloudOpacity ?? 0.46) * 1.45)
      : (params.cloudOpacity ?? 0.46);
    const effOpacity = baseOpacity * zoomFade;
    this.currentEffectiveOpacity = effOpacity;
    this.uniforms.uOpacity.value = effOpacity;
    this.uniforms.uSunIntensity.value = params.sunLight ?? 2.2;

    this.mesh.visible = effOpacity > 0.008;
    if (!this.mesh.visible) return;

    if (this.isPrecipProxy) {
      // Strictly georeferenced to Earth so WeatherNext 3 precipitation fronts align with wind cyclones
      if (earthMesh) this.mesh.rotation.y = earthMesh.rotation.y;
    } else {
      // Gentle orbital drift for decorative static MODIS clouds
      this.mesh.rotation.y += params.earthRotation * 1.35 + 0.000012;
    }

    this.uniforms.uSunDir.value.copy(sunDirection).normalize();
    this._invQuat.copy(this.mesh.quaternion).invert();
    this.uniforms.uSunLocalDir.value.copy(sunDirection).normalize().applyQuaternion(this._invQuat);
    if (earthMesh) {
      this.mesh.position.copy(earthMesh.position);
    }
  }
}
