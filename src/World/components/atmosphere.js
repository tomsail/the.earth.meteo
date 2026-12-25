import * as THREE from 'three';
import { EARTH_RADIUS } from './camera.js';
import { isMobileDevice } from '../systems/deviceTier.js';

export const ATMO_OUTER_RADIUS = EARTH_RADIUS * 1.074;
export const ATMO_INNER_RADIUS = EARTH_RADIUS * 1.0036;

const OUTER_VERTEX_SHADER = `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

function createOuterFragmentShader(viewSteps, sunSteps) {
  return `
precision highp float;

const float R_E = 1.0;
const float R_A = 1.074;
const float H_R = 0.0118;
const float H_M = 0.0042;
const vec3 BETA_R = vec3(3.8, 9.6, 23.8);
const vec3 BETA_M = vec3(3.1);
const float MIE_G = 0.79;
const int VIEW_STEPS = ${viewSteps};
const int SUN_STEPS = ${sunSteps};

uniform vec3 uSunDir;
uniform float uEarthRadius;
uniform float uIntensity;
uniform float uSunIntensity;

varying vec3 vWorldPos;

vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float disc = b * b - c;
  if (disc < 0.0) return vec2(1e5, -1e5);
  float s = sqrt(disc);
  return vec2(-b - s, -b + s);
}

void main() {
  vec3 ro = cameraPosition / uEarthRadius;
  vec3 rd = normalize(vWorldPos - cameraPosition);
  vec3 sunDir = normalize(uSunDir);

  vec2 hitA = raySphere(ro, rd, R_A);
  if (hitA.y < 0.0) discard;

  float t0 = max(0.0, hitA.x);
  float t1 = hitA.y;

  // Clip ray at Earth surface if camera ray intersects planet (safety guard on top of depth test)
  vec2 hitE = raySphere(ro, rd, R_E * 0.9992);
  if (hitE.x > 0.0 && hitE.x < t1) {
    t1 = hitE.x;
  }

  float chord = t1 - t0;
  if (chord <= 1e-5) discard;

  float dt = chord / float(VIEW_STEPS);
  vec3 sumR = vec3(0.0);
  vec3 sumM = vec3(0.0);
  float optR = 0.0;
  float optM = 0.0;
  float airglowAcc = 0.0;

  for (int i = 0; i < VIEW_STEPS; i++) {
    float t = t0 + (float(i) + 0.5) * dt;
    vec3 p = ro + rd * t;
    float r = length(p);
    float h = max(0.0, r - R_E);

    float dR = exp(-h / H_R) * dt;
    float dM = exp(-h / H_M) * dt;
    optR += dR;
    optM += dM;

    // Razor-thin ISS night airglow shell near ~95 km (whisper-subtle on the dark limb)
    float agBand = exp(-pow((h - 0.0105) / 0.0022, 2.0));
    airglowAcc += agBand * dt;

    // Soft Earth umbra / penumbra shadow along sun ray
    float mu = dot(p / r, sunDir);
    float shadow = 1.0;
    if (mu < 0.0) {
      float dMin = r * sqrt(max(0.0, 1.0 - mu * mu));
      shadow = smoothstep(0.990, 1.003, dMin);
    }

    if (shadow > 0.002) {
      vec2 sunHit = raySphere(p, sunDir, R_A);
      float sLen = max(0.0, sunHit.y);
      float sdt = sLen / float(SUN_STEPS);
      float sOptR = 0.0;
      float sOptM = 0.0;
      for (int j = 0; j < SUN_STEPS; j++) {
        vec3 sp = p + sunDir * ((float(j) + 0.5) * sdt);
        float sh = max(0.0, length(sp) - R_E);
        sOptR += exp(-sh / H_R) * sdt;
        sOptM += exp(-sh / H_M) * sdt;
      }
      vec3 tau = BETA_R * (optR + sOptR) + BETA_M * 1.15 * (optM + sOptM);
      vec3 atten = exp(-tau) * shadow;
      sumR += dR * atten;
      sumM += dM * atten;
    }
  }

  float cosTheta = dot(rd, sunDir);
  float phaseR = 0.0596831 * (1.0 + cosTheta * cosTheta);
  float g2 = MIE_G * MIE_G;
  float phaseM = 0.0795775 * (1.0 - g2) / pow(max(0.05, 1.0 + g2 - 2.0 * MIE_G * cosTheta), 1.5);

  float solarScale = 14.5 * max(0.25, uSunIntensity * 0.50);
  vec3 col = (sumR * BETA_R * phaseR + sumM * BETA_M * phaseM * 1.25) * solarScale;

  // Ultra-delicate ISS nighttime airglow hairline on the dark limb
  vec3 midP = normalize(ro + rd * ((t0 + t1) * 0.5));
  float nightMask = smoothstep(0.10, -0.28, dot(midP, sunDir));
  col += vec3(0.03, 0.16, 0.22) * airglowAcc * 0.34 * nightMask;

  // Velvety fade to zero well before the outer atmosphere sphere boundary (zero shell seam)
  float edgeFade = pow(smoothstep(0.0, 0.36, chord), 1.85);
  col *= uIntensity * edgeFade;

  // Filmic shoulder + sRGB gamma so bright limb stays luminous white-cyan -> rich azure -> deep cobalt
  col = 1.0 - exp(-col * 1.15);
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));

  gl_FragColor = vec4(col, 1.0);
}
`;
}

const INNER_VERTEX_SHADER = `
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const INNER_FRAGMENT_SHADER = `
precision highp float;

uniform vec3 uSunDir;
uniform float uIntensity;
uniform float uSunIntensity;
uniform float uOrbitalFactor;
uniform float uInnerFade;

varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  float NdotV = clamp(dot(N, V), 0.0, 1.0);
  float NdotL = dot(N, L);

  // Thin luminous blue orbital horizon veil — near-invisible at nadir, crisp glowing limb at grazing angles
  float rim = pow(1.0 - NdotV, 3.6);
  float horizonEdge = pow(1.0 - NdotV, 7.5);

  float dayMask = smoothstep(-0.18, 0.28, NdotL);
  float twilight = exp(-pow((NdotL - 0.02) / 0.16, 2.0));

  // Forward-scatter boost when looking toward the sun across Earth's limb
  float forwardScatter = pow(max(0.0, dot(-V, L)), 4.0) * smoothstep(-0.35, 0.22, NdotL);

  vec3 rayleighDay = mix(vec3(0.14, 0.44, 0.96), vec3(0.50, 0.80, 1.0), horizonEdge);
  vec3 sunsetCol = vec3(1.0, 0.44, 0.14);
  vec3 scatterCol = mix(rayleighDay, sunsetCol, twilight * 0.68);

  vec3 col = scatterCol * (rim * 0.32 + horizonEdge * 0.40) * dayMask;
  // Subtle nadir sky depth only from deep orbital view (fades completely on regional/coastal zoom)
  col += vec3(0.08, 0.24, 0.58) * (0.032 * uOrbitalFactor) * smoothstep(0.0, 0.65, NdotL);
  // Warm golden-cyan backlit eclipse crescent near the horizon
  col += mix(vec3(0.45, 0.78, 1.0), vec3(1.0, 0.72, 0.38), 0.58) * horizonEdge * forwardScatter * 0.90;

  col *= uIntensity * clamp(uSunIntensity * 0.46, 0.2, 1.4) * mix(0.20, 1.0, uOrbitalFactor) * uInnerFade;
  col = 1.0 - exp(-col * 1.10);
  col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.2));

  gl_FragColor = vec4(col, 1.0);
}
`;

export class Atmosphere {
  constructor(params) {
    this.mobile = isMobileDevice();
    this.uniforms = {
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uEarthRadius: { value: EARTH_RADIUS },
      uIntensity: { value: params.atmosphereIntensity ?? 1.0 },
      uSunIntensity: { value: params.sunLight ?? 2.2 },
      uOrbitalFactor: { value: 1.0 },
      uInnerFade: { value: 1.0 },
    };

    const outerGeo = new THREE.SphereBufferGeometry(
      ATMO_OUTER_RADIUS,
      this.mobile ? 72 : 96,
      this.mobile ? 54 : 64,
    );
    const outerMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: OUTER_VERTEX_SHADER,
      fragmentShader: createOuterFragmentShader(this.mobile ? 6 : 10, this.mobile ? 3 : 4),
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    this.outerMesh = new THREE.Mesh(outerGeo, outerMat);
    this.outerMesh.renderOrder = 6;

    // Match Earth sphere tessellation so inner shell never dips below Earth's chords (zero mobile Z-fighting)
    const innerGeo = new THREE.SphereBufferGeometry(
      ATMO_INNER_RADIUS,
      this.mobile ? 128 : 192,
      this.mobile ? 96 : 128,
    );
    const innerMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: INNER_VERTEX_SHADER,
      fragmentShader: INNER_FRAGMENT_SHADER,
      side: THREE.FrontSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.innerMesh = new THREE.Mesh(innerGeo, innerMat);
    this.innerMesh.renderOrder = 5;
  }

  addToScene(scene) {
    scene.add(this.innerMesh);
    scene.add(this.outerMesh);
  }

  update(sunDirection, camera, params) {
    this.uniforms.uSunDir.value.copy(sunDirection).normalize();
    this.uniforms.uIntensity.value = params.atmosphereIntensity ?? 1.0;
    this.uniforms.uSunIntensity.value = params.sunLight ?? 2.2;

    const dist = camera ? camera.position.length() : 900;
    const alt = Math.max(0, dist - EARTH_RADIUS);
    this.uniforms.uOrbitalFactor.value = THREE.MathUtils.smoothstep(alt, 35, 320);
    // Fade inner shell smoothly before camera descends inside ATMO_INNER_RADIUS
    const innerFade = THREE.MathUtils.smoothstep(dist, 257.5, 290.0);
    this.uniforms.uInnerFade.value = innerFade;

    const visible = (params.atmosphereIntensity ?? 1.0) > 0.005;
    this.outerMesh.visible = visible;
    this.innerMesh.visible = visible && innerFade > 0.005;
  }
}
