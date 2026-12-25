import * as THREE from 'three';
import {
  WAVE_CREST_COLOR,
  WAVE_CREST_CUTS,
  WAVE_HEIGHT_STOPS,
  getWaveTierConfig,
} from './waveConfig.js';

const CREST_SEGMENTS = 6; // curved 6-segment transverse wave front per crest
const BASE_LIFETIME = 3.8;
const BASE_ADVECT_RAD = 0.0155;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const HM0_STOP_COUNT = 7;

function createDummyTexture() {
  const tex = new THREE.DataTexture(new Uint8Array([128, 128, 0, 0]), 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

const SIM_VERTEX_SHADER = `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMMON_GLSL = `
precision highp float;

const float WAVE_PI = 3.141592653589793;
const float WAVE_TWO_PI = 6.283185307179586;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float fractMul(float n, float a, float a256Frac) {
  float hi = floor(n / 256.0);
  float lo = n - hi * 256.0;
  return fract(fract(hi * a256Frac) + lo * a);
}

vec3 quasirandomSpherePoint(float pid) {
  float n = pid + 1.0;
  float u1 = fract(0.5 + fractMul(n, 0.754877666, 0.248682559));
  float u2 = fract(0.5 + fractMul(n, 0.569840291, 0.879114496));
  float y = clamp(1.0 - 2.0 * u1, -0.9995, 0.9995);
  float r = sqrt(max(0.0, 1.0 - y * y));
  float theta = WAVE_TWO_PI * u2;
  return normalize(vec3(r * cos(theta), y, r * sin(theta)));
}

vec3 randomSpherePoint(float pid, float seed) {
  float u1 = hash12(vec2(pid * 0.151 + seed * 19.13, seed * 4.31 + pid * 0.083));
  float u2 = hash12(vec2(pid * 0.311 + seed * 13.47, seed * 8.19 + pid * 0.127));
  float y = clamp(2.0 * u1 - 1.0, -0.9995, 0.9995);
  float phi = WAVE_TWO_PI * u2;
  float r = sqrt(max(0.0, 1.0 - y * y));
  return normalize(vec3(r * cos(phi), y, r * sin(phi)));
}

vec3 randomCapPoint(float pid, float seed, vec3 axis, float minCos) {
  float u1 = hash12(vec2(pid * 0.151 + seed * 19.13, seed * 4.31 + pid * 0.083));
  float u2 = hash12(vec2(pid * 0.311 + seed * 13.47, seed * 8.19 + pid * 0.127));
  float cosTheta = mix(minCos, 1.0, u1);
  float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  float phi = WAVE_TWO_PI * u2;

  vec3 up = abs(axis.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(up, axis));
  vec3 t2 = cross(axis, t1);
  return normalize(axis * cosTheta + (t1 * cos(phi) + t2 * sin(phi)) * sinTheta);
}

vec4 getBandInfo(float pid, vec4 bandEnds, float maxCrests, vec4 bandWeights, vec4 bandMinCos) {
  if (pid < bandEnds.x) {
    return vec4(0.0, pid / max(bandEnds.x, 1.0), 1.0, -1.0);
  }
  if (pid < bandEnds.y) {
    return vec4(1.0, (pid - bandEnds.x) / max(bandEnds.y - bandEnds.x, 1.0), bandWeights.x, bandMinCos.x);
  }
  if (pid < bandEnds.z) {
    return vec4(2.0, (pid - bandEnds.y) / max(bandEnds.z - bandEnds.y, 1.0), bandWeights.y, bandMinCos.y);
  }
  if (pid < bandEnds.w) {
    return vec4(3.0, (pid - bandEnds.z) / max(bandEnds.w - bandEnds.z, 1.0), bandWeights.z, bandMinCos.z);
  }
  return vec4(4.0, (pid - bandEnds.w) / max(maxCrests - bandEnds.w, 1.0), bandWeights.w, bandMinCos.w);
}

vec2 sphereToGlobalUv(vec3 p) {
  float lat = asin(clamp(p.y, -1.0, 1.0));
  float u = fract(atan(p.z, -p.x) / WAVE_TWO_PI);
  float v = lat / WAVE_PI + 0.5;
  return vec2(u, v);
}

vec4 sampleWaveLayered(
  vec3 p,
  sampler2D gloTex,
  vec2 gloSize,
  sampler2D regTex,
  vec2 regSize,
  vec4 regBounds,
  vec4 regDomain,
  float regEnabled
) {
  vec2 gUv = sphereToGlobalUv(p);
  if (regEnabled > 0.5) {
    bool inDomain =
      gUv.x >= regDomain.x && gUv.x <= regDomain.z &&
      gUv.y >= regDomain.y && gUv.y <= regDomain.w;
    if (inDomain) {
      vec2 span = max(regBounds.zw - regBounds.xy, vec2(1e-5));
      vec2 rUv = (gUv - regBounds.xy) / span;
      vec2 clamped = clamp(rUv, 0.5 / regSize, 1.0 - 0.5 / regSize);
      return texture2D(regTex, clamped);
    }
  }
  vec2 texUv = vec2(gUv.x + 0.5 / gloSize.x, mix(0.5 / gloSize.y, 1.0 - 0.5 / gloSize.y, gUv.y));
  return texture2D(gloTex, texUv);
}

vec3 sphereEast(vec3 p) {
  vec3 e = vec3(p.z, 0.0, -p.x);
  float len = length(e);
  return len > 1e-4 ? (e / len) : vec3(1.0, 0.0, 0.0);
}
`;

const INIT_FRAGMENT_SHADER = `
${COMMON_GLSL}
uniform float uFboWidth;
uniform float uMaxCrests;
uniform vec4 uBandEnds;
uniform vec4 uBandWeights;
uniform vec4 uBandMinCos;
uniform vec3 uFocusDir;

void main() {
  vec2 px = floor(gl_FragCoord.xy);
  float pid = px.y * uFboWidth + px.x;

  vec4 band = getBandInfo(pid, uBandEnds, uMaxCrests, uBandWeights, uBandMinCos);
  float bandId = band.x;
  float bandWeight = band.z;
  float minCos = band.w;

  vec3 pos = bandId < 0.5
    ? quasirandomSpherePoint(pid)
    : randomCapPoint(pid, 2.71, uFocusDir, minCos);

  float initLife = fract(fractMul(pid + 1.0, 0.618033989, 0.216701120) + hash12(vec2(pid * 0.13, 5.71)) * 0.25);
  float lifeVal = (bandId < 0.5 || bandWeight > 0.01) ? max(initLife, 0.002) : 0.0;
  gl_FragColor = vec4(pos, lifeVal);
}
`;

const SIM_FRAGMENT_SHADER = `
${COMMON_GLSL}
uniform sampler2D uStateTex;
uniform sampler2D uWaveTex;
uniform sampler2D uRegWaveTex;
uniform vec2 uFboSize;
uniform vec2 uWaveSize;
uniform vec2 uRegWaveSize;
uniform vec4 uRegUvBounds;
uniform vec4 uRegDomainBounds;
uniform float uRegEnabled;
uniform float uHm0Max;
uniform float uSpeedRefHm0;
uniform float uMaxCrests;
uniform vec4 uBandEnds;
uniform vec4 uBandWeights;
uniform vec4 uBandMinCos;
uniform vec3 uFocusDir;
uniform float uDensityScale;
uniform float uDt;
uniform float uSpeedScale;
uniform float uZoomAdvect;
uniform float uSeed;

// Deep-water wave propagation velocity scales with sqrt(Hm0) (larger swells travel briskly, calm seas drift gently)
float waveCelerityFactor(float hm0) {
  return mix(0.24, 1.85, clamp(sqrt(max(hm0, 0.0) / max(uSpeedRefHm0, 0.1)), 0.0, 1.45));
}

void main() {
  vec2 px = floor(gl_FragCoord.xy);
  float pid = px.y * uFboSize.x + px.x;
  vec2 uv = (px + 0.5) / uFboSize;
  vec4 prev = texture2D(uStateTex, uv);

  if (pid >= uMaxCrests) {
    gl_FragColor = vec4(prev.xyz, 0.0);
    return;
  }

  vec4 band = getBandInfo(pid, uBandEnds, uMaxCrests, uBandWeights, uBandMinCos);
  float bandId = band.x;
  float rankInBand = band.y;
  float bandWeight = band.z;
  float minCos = band.w;

  float wakeThreshold = bandId < 0.5 ? 0.0 : rankInBand * 0.65;
  bool shouldRun = (rankInBand < uDensityScale) && (bandId < 0.5 || bandWeight > wakeThreshold + 0.005);
  if (!shouldRun) {
    gl_FragColor = vec4(prev.xyz, 0.0);
    return;
  }

  if (prev.a <= 0.0005) {
    vec3 pSpawn = bandId < 0.5
      ? randomSpherePoint(pid, uSeed)
      : randomCapPoint(pid, uSeed, uFocusDir, minCos);
    gl_FragColor = vec4(pSpawn, 0.002);
    return;
  }

  vec3 p0 = normalize(prev.xyz);
  vec4 w0 = sampleWaveLayered(p0, uWaveTex, uWaveSize, uRegWaveTex, uRegWaveSize, uRegUvBounds, uRegDomainBounds, uRegEnabled);
  float ocean0 = w0.a;
  float hm0 = (w0.b / max(ocean0, 0.001)) * uHm0Max * step(0.42, ocean0);
  vec2 dir0 = w0.rg * 2.0 - 1.0;
  float dirLen0 = length(dir0);

  float lifeRate = mix(0.75, 1.32, hash12(vec2(pid * 0.313, 11.17))) / ${BASE_LIFETIME.toFixed(2)};
  // Slightly faster lifecycle in high-energy storm cores keeps crest density uniform against flux divergence
  lifeRate *= mix(0.92, 1.75, smoothstep(2.5, 12.0, hm0));

  // Recycle dry/land crests rapidly so ocean basins stay evenly populated
  if (ocean0 < 0.45 || dirLen0 < 0.10 || hm0 < 0.05) {
    lifeRate *= 5.5;
  } else if (bandId >= 0.5) {
    float outCos = max(-1.0, minCos - 0.08 * (1.0 - minCos));
    if (dot(p0, uFocusDir) < outCos) lifeRate *= 3.5;
  }

  float nextLife = prev.a + uDt * lifeRate;
  if (nextLife >= 1.0) {
    vec3 pSpawn = bandId < 0.5
      ? randomSpherePoint(pid, uSeed)
      : randomCapPoint(pid, uSeed, uFocusDir, minCos);
    gl_FragColor = vec4(pSpawn, max(fract(nextLife), 0.002));
    return;
  }

  if (ocean0 < 0.45 || dirLen0 < 0.10 || hm0 < 0.05) {
    gl_FragColor = vec4(p0, nextLife);
    return;
  }

  // RK2 tangent-plane propagation on the unit sphere along mean wave direction
  vec2 dUnit0 = dir0 / dirLen0;
  float step0 = uDt * uSpeedScale * uZoomAdvect * waveCelerityFactor(hm0) * ${BASE_ADVECT_RAD.toFixed(6)};
  vec3 e0 = sphereEast(p0);
  vec3 n0 = cross(p0, e0);
  vec3 pMid = normalize(p0 + (dUnit0.x * e0 + dUnit0.y * n0) * (0.5 * step0));

  vec4 w1 = sampleWaveLayered(pMid, uWaveTex, uWaveSize, uRegWaveTex, uRegWaveSize, uRegUvBounds, uRegDomainBounds, uRegEnabled);
  vec2 dir1 = w1.rg * 2.0 - 1.0;
  float dirLen1 = length(dir1);
  vec2 dUnit1 = (w1.a >= 0.42 && dirLen1 > 0.10) ? (dir1 / dirLen1) : dUnit0;
  float hm1 = (w1.a >= 0.42) ? (w1.b / max(w1.a, 0.001)) * uHm0Max : hm0;
  float step1 = uDt * uSpeedScale * uZoomAdvect * waveCelerityFactor(hm1) * ${BASE_ADVECT_RAD.toFixed(6)};
  vec3 e1 = sphereEast(pMid);
  vec3 n1 = cross(pMid, e1);
  vec3 pNext = normalize(p0 + (dUnit1.x * e1 + dUnit1.y * n1) * step1);

  gl_FragColor = vec4(pNext, nextLife);
}
`;

const CREST_VERTEX_SHADER = `
${COMMON_GLSL}

attribute float aCrestU;
attribute float aFrontV;
attribute float aCrestId;

uniform sampler2D uStateTex;
uniform sampler2D uWaveTex;
uniform sampler2D uRegWaveTex;
uniform vec2 uFboSize;
uniform vec2 uWaveSize;
uniform vec2 uRegWaveSize;
uniform vec4 uRegUvBounds;
uniform vec4 uRegDomainBounds;
uniform float uRegEnabled;
uniform float uHm0Max;
uniform vec2 uSizeHm0Range;
uniform float uMaxCrests;
uniform vec4 uBandEnds;
uniform vec4 uBandWeights;
uniform vec4 uBandMinCos;
uniform vec3 uFocusDir;
uniform float uViewCullCos;
uniform float uDensityScale;
uniform float uRadius;
uniform float uCrestScalePx;
uniform float uViewportHeight;
uniform float uTanHalfFov;
uniform vec3 uCameraLocalPos;

varying float vCrestU;
varying float vFrontV;
varying float vLife;
varying float vHm0;
varying float vOcean;
varying float vNdotV;
varying float vBandAlpha;
varying vec3 vNormalLocal;

void main() {
  float pid = floor(aCrestId + 0.5);
  float rowY = floor(pid / uFboSize.x);
  float colX = pid - rowY * uFboSize.x;

  vec4 band = getBandInfo(pid, uBandEnds, uMaxCrests, uBandWeights, uBandMinCos);
  float bandId = band.x;
  float rankInBand = band.y;
  float bandWeight = band.z;

  float bandAlpha = bandId < 0.5
    ? smoothstep(rankInBand - 0.03, rankInBand + 0.03, uDensityScale)
    : smoothstep(rankInBand * 0.65 - 0.06, rankInBand * 0.65 + 0.22, bandWeight)
      * smoothstep(rankInBand - 0.03, rankInBand + 0.03, uDensityScale);

  vec2 stateUv = vec2((colX + 0.5) / uFboSize.x, (rowY + 0.5) / uFboSize.y);
  vec4 state = texture2D(uStateTex, stateUv);
  vec3 p = normalize(state.xyz);
  float life = state.a;

  vec3 centerLocal = p * uRadius;
  float ndotv = dot(p, normalize(uCameraLocalPos - centerLocal));
  float focusDot = dot(p, uFocusDir);

  vec4 w = sampleWaveLayered(p, uWaveTex, uWaveSize, uRegWaveTex, uRegWaveSize, uRegUvBounds, uRegDomainBounds, uRegEnabled);
  float ocean = w.a;
  float hm0 = (w.b / max(ocean, 0.001)) * uHm0Max * step(0.45, ocean);
  vec2 dir2 = w.rg * 2.0 - 1.0;
  float dirLen = length(dir2);

  if (
    bandAlpha < 0.005 ||
    life <= 0.0005 ||
    ndotv < -0.15 ||
    focusDot < uViewCullCos ||
    ocean < 0.48 ||
    dirLen < 0.10 ||
    hm0 < 0.08
  ) {
    vCrestU = 0.0;
    vFrontV = 0.0;
    vLife = 0.0;
    vHm0 = 0.0;
    vOcean = 0.0;
    vNdotV = -1.0;
    vBandAlpha = 0.0;
    vNormalLocal = p;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 dUnit = dir2 / dirLen;
  vec3 east = sphereEast(p);
  vec3 north = cross(p, east);
  vec3 fwd = normalize(dUnit.x * east + dUnit.y * north);
  // Wave crest ridge lies strictly perpendicular to propagation direction
  vec3 crestDir = normalize(cross(p, fwd));

  vec4 mvCenter = modelViewMatrix * vec4(centerLocal, 1.0);
  float dist = max(length(mvCenter.xyz), 0.1);
  float worldPerPixel = (2.0 * dist * uTanHalfFov) / max(uViewportHeight, 1.0);

  // Larger significant wave heights form wider, bolder transverse wave-crest fronts
  float hT = smoothstep(uSizeHm0Range.x, uSizeHm0Range.y, hm0);
  float halfCrestLen = min(mix(5.8, 12.6, hT) * uCrestScalePx * worldPerPixel, uRadius * 0.017);
  float halfThick = min(mix(1.55, 2.75, hT) * uCrestScalePx * worldPerPixel, uRadius * 0.005);

  // Subtle organic forward arc along propagation direction so each crest reads like a rolling swell front
  float forwardBow = (1.0 - aCrestU * aCrestU) * halfThick * 0.55;
  vec3 localOffset = crestDir * (aCrestU * halfCrestLen) + fwd * (aFrontV * halfThick + forwardBow);

  // Keep crest locked smoothly on the sphere surface even at close range
  vec3 surfPos = normalize(centerLocal + localOffset) * uRadius;

  vCrestU = aCrestU;
  vFrontV = aFrontV;
  vLife = life;
  vHm0 = hm0;
  vOcean = ocean;
  vNdotV = ndotv;
  vBandAlpha = bandAlpha;
  vNormalLocal = p;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(surfPos, 1.0);
}
`;

const CREST_FRAGMENT_SHADER = `
precision highp float;

uniform float uOpacity;
uniform vec3 uSunLocalDir;
uniform vec3 uCrestColorCalm;
uniform vec3 uCrestColorStorm;
uniform vec3 uCrestCasingColor;
uniform float uCasingOpacity;
uniform vec2 uColorHm0Range;
uniform vec3 uBrightCurve; // (refHm0, minBright, gamma)

varying float vCrestU;
varying float vFrontV;
varying float vLife;
varying float vHm0;
varying float vOcean;
varying float vNdotV;
varying float vBandAlpha;
varying vec3 vNormalLocal;

void main() {
  if (vNdotV <= 0.0 || vBandAlpha < 0.005 || vOcean < 0.48) discard;

  // Taper crest ends cleanly into soft rounded tips
  float alongMask = smoothstep(1.0, 0.22, abs(vCrestU));

  // Asymmetric wave profile: crisp leading crest (+vFrontV), gentler trailing wake (-vFrontV)
  float crestCore = exp(-5.8 * (vFrontV - 0.18) * (vFrontV - 0.18)) * smoothstep(1.0, 0.35, vFrontV);
  float trailingWake = exp(-2.4 * max(0.0, 0.18 - vFrontV) * max(0.0, 0.18 - vFrontV))
    * smoothstep(-1.0, -0.05, vFrontV) * smoothstep(0.65, 0.05, vFrontV) * 0.42;
  float profile = clamp(crestCore + trailingWake, 0.0, 1.0);

  // Configurable contrast casing halo keeps light or dark/black crests legible over ocean & wind
  float haloMask = smoothstep(1.0, 0.15, abs(vFrontV)) * alongMask * (1.0 - crestCore);

  float lifeFade = smoothstep(0.0, 0.18, vLife) * smoothstep(1.0, 0.70, vLife);
  float horizonFade = smoothstep(0.0, 0.14, vNdotV);
  float coastFade = smoothstep(0.48, 0.78, vOcean);

  // Brightness & opacity scale cleanly with significant wave height (Hm0)
  float hNorm = clamp(vHm0 / max(uBrightCurve.x, 0.1), 0.0, 1.0);
  float heightBright = mix(uBrightCurve.y, 1.0, pow(hNorm, uBrightCurve.z));

  float sunAmt = smoothstep(-0.22, 0.25, dot(normalize(vNormalLocal), normalize(uSunLocalDir)));
  float lightFactor = mix(0.66, 1.0, sunAmt);

  float baseAlpha = alongMask * lifeFade * horizonFade * coastFade * heightBright * uOpacity * vBandAlpha * lightFactor;
  if (baseAlpha < 0.006) discard;

  vec3 crestCol = mix(uCrestColorCalm, uCrestColorStorm, smoothstep(uColorHm0Range.x, uColorHm0Range.y, vHm0));
  float casingWeight = haloMask * uCasingOpacity;
  float coreWeight = profile / max(profile + casingWeight, 1e-4);
  vec3 color = mix(uCrestCasingColor, crestCol, coreWeight);
  float alpha = clamp(baseAlpha * (profile + casingWeight), 0.0, 1.0);

  gl_FragColor = vec4(color, alpha);
}
`;

const HEIGHT_VERTEX_SHADER = `
varying vec3 vLocalPos;
void main() {
  vLocalPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const HEIGHT_FRAGMENT_SHADER = `
precision highp float;

const float WAVE_PI = 3.141592653589793;
const float WAVE_TWO_PI = 6.283185307179586;

uniform sampler2D uWaveTex;
uniform sampler2D uRegWaveTex;
uniform vec2 uWaveSize;
uniform vec2 uRegWaveSize;
uniform vec4 uRegUvBounds;
uniform vec4 uRegDomainBounds;
uniform float uRegEnabled;
uniform float uHm0Max;
uniform float uOpacity;
uniform vec3 uSunLocalDir;
uniform float uHm0Cuts[${HM0_STOP_COUNT}];
uniform vec3 uHm0Colors[${HM0_STOP_COUNT}];

varying vec3 vLocalPos;

vec4 sampleHeightLayered(vec3 p) {
  float lat = asin(clamp(p.y, -1.0, 1.0));
  vec2 gUv = vec2(fract(atan(p.z, -p.x) / WAVE_TWO_PI), lat / WAVE_PI + 0.5);
  if (uRegEnabled > 0.5) {
    bool inDomain =
      gUv.x >= uRegDomainBounds.x && gUv.x <= uRegDomainBounds.z &&
      gUv.y >= uRegDomainBounds.y && gUv.y <= uRegDomainBounds.w;
    if (inDomain) {
      vec2 span = max(uRegUvBounds.zw - uRegUvBounds.xy, vec2(1e-5));
      vec2 rUv = (gUv - uRegUvBounds.xy) / span;
      vec2 clamped = clamp(rUv, 0.5 / uRegWaveSize, 1.0 - 0.5 / uRegWaveSize);
      return texture2D(uRegWaveTex, clamped);
    }
  }
  vec2 texUv = vec2(gUv.x + 0.5 / uWaveSize.x, mix(0.5 / uWaveSize.y, 1.0 - 0.5 / uWaveSize.y, gUv.y));
  return texture2D(uWaveTex, texUv);
}

vec3 hm0Palette(float hm0) {
  vec3 col = uHm0Colors[0];
  col = mix(col, uHm0Colors[1], smoothstep(uHm0Cuts[0], uHm0Cuts[1], hm0));
  col = mix(col, uHm0Colors[2], smoothstep(uHm0Cuts[1], uHm0Cuts[2], hm0));
  col = mix(col, uHm0Colors[3], smoothstep(uHm0Cuts[2], uHm0Cuts[3], hm0));
  col = mix(col, uHm0Colors[4], smoothstep(uHm0Cuts[3], uHm0Cuts[4], hm0));
  col = mix(col, uHm0Colors[5], smoothstep(uHm0Cuts[4], uHm0Cuts[5], hm0));
  col = mix(col, uHm0Colors[6], smoothstep(uHm0Cuts[5], uHm0Cuts[6], hm0));
  return col;
}

void main() {
  vec3 p = normalize(vLocalPos);
  vec4 w = sampleHeightLayered(p);
  float ocean = smoothstep(0.32, 0.74, w.a);
  if (ocean < 0.01) discard;

  float hm0 = (w.b / max(w.a, 0.001)) * uHm0Max;
  vec3 col = hm0Palette(hm0);

  float sunAmt = smoothstep(-0.20, 0.22, dot(p, normalize(uSunLocalDir)));
  col *= mix(0.38, 1.0, sunAmt);

  // Gently soften opacity in ultra-calm (<0.4 m) sheltered waters so satellite coasts stay crisp
  float calmSoft = mix(0.62, 1.0, smoothstep(0.05, 0.65, hm0));
  float alpha = ocean * calmSoft * uOpacity;
  gl_FragColor = vec4(col, alpha);
}
`;

function smoothstep(edge0, edge1, x) {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function visibleCapDegForCamera(camera, radius) {
  const dist = Math.max(camera.position.length(), radius * 1.0002);
  const halfFovRad = (camera.fov * 0.5) * DEG2RAD;
  const aspect = Math.max(camera.aspect || 1, 1);
  const diagHalfFov = Math.atan(Math.tan(halfFovRad) * Math.sqrt(1 + aspect * aspect));
  const sinGamma = (dist / radius) * Math.sin(diagHalfFov);
  const rad = sinGamma >= 1 ? Math.acos(Math.min(1, radius / dist)) : Math.asin(sinGamma) - diagHalfFov;
  return Math.max(0.15, rad * RAD2DEG);
}

function pickFloatRenderTargetType(renderer) {
  const gl = renderer.getContext();
  const isWebGL2 = renderer.capabilities.isWebGL2;
  const candidates = [];
  if (isWebGL2) {
    if (renderer.extensions.get('EXT_color_buffer_float')) {
      candidates.push(THREE.FloatType, THREE.HalfFloatType);
    } else if (renderer.extensions.get('EXT_color_buffer_half_float')) {
      candidates.push(THREE.HalfFloatType);
    }
  } else {
    if (renderer.extensions.get('OES_texture_float') && renderer.extensions.get('WEBGL_color_buffer_float')) {
      candidates.push(THREE.FloatType);
    }
    if (renderer.extensions.get('OES_texture_half_float') && renderer.extensions.get('EXT_color_buffer_half_float')) {
      candidates.push(THREE.HalfFloatType);
    }
  }

  for (const type of candidates) {
    const rt = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type,
      depthBuffer: false,
      stencilBuffer: false,
    });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    renderer.setRenderTarget(prev);
    rt.dispose();
    if (status === gl.FRAMEBUFFER_COMPLETE) return type;
  }
  return null;
}

function createCrestGeometry(maxCrests) {
  const cols = CREST_SEGMENTS + 1;
  const vertCount = cols * 2;
  const positions = new Float32Array(vertCount * 3);
  const crestU = new Float32Array(vertCount);
  const frontV = new Float32Array(vertCount);

  for (let i = 0; i < cols; i++) {
    const u = (i / CREST_SEGMENTS) * 2 - 1;
    crestU[i * 2] = u;
    crestU[i * 2 + 1] = u;
    frontV[i * 2] = -1;
    frontV[i * 2 + 1] = 1;
  }

  const indices = new Uint16Array(CREST_SEGMENTS * 6);
  for (let i = 0; i < CREST_SEGMENTS; i++) {
    const v0 = i * 2;
    const v1 = v0 + 1;
    const v2 = v0 + 2;
    const v3 = v0 + 3;
    const o = i * 6;
    indices[o] = v0;
    indices[o + 1] = v2;
    indices[o + 2] = v1;
    indices[o + 3] = v1;
    indices[o + 4] = v2;
    indices[o + 5] = v3;
  }

  const crestIds = new Float32Array(maxCrests);
  for (let i = 0; i < maxCrests; i++) crestIds[i] = i;

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aCrestU', new THREE.BufferAttribute(crestU, 1));
  geometry.setAttribute('aFrontV', new THREE.BufferAttribute(frontV, 1));
  geometry.setAttribute('aCrestId', new THREE.InstancedBufferAttribute(crestIds, 1));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.instanceCount = maxCrests;
  return geometry;
}

function resolveCasingColor(stormColor, casingSpec) {
  if (casingSpec && casingSpec !== 'auto') {
    return new THREE.Color(casingSpec);
  }
  const lum = 0.2126 * stormColor.r + 0.7152 * stormColor.g + 0.0722 * stormColor.b;
  // Dark casing behind bright crests, subtle light halo behind dark/black crests
  return lum < 0.35 ? new THREE.Color('#c8dce8') : new THREE.Color('#030a17');
}

export function syncWaveLegendDom(stops = WAVE_HEIGHT_STOPS) {
  const bar = document.querySelector('#ocean-legend .ocean-legend-bar');
  const ticks = document.querySelector('#ocean-legend .legend-ticks');
  if (!stops || stops.length < 2) return;

  const minVal = stops[0].hm0;
  // Display scale bar up to the second-to-last stop (e.g. 10 m) when extreme stop sits above it
  const barMax = stops.length >= 6 ? stops[stops.length - 2].hm0 : stops[stops.length - 1].hm0;
  const span = Math.max(barMax - minVal, 1e-3);

  if (bar) {
    const cssStops = stops
      .filter(s => s.hm0 <= barMax + 1e-6)
      .map(s => `${s.color} ${Math.round(((s.hm0 - minVal) / span) * 100)}%`);
    bar.style.background = `linear-gradient(90deg, ${cssStops.join(', ')})`;
  }

  if (ticks) {
    const tickValues = [
      minVal,
      stops[1].hm0,
      stops[2].hm0,
      stops[4] ? stops[4].hm0 : stops[Math.min(3, stops.length - 1)].hm0,
      barMax,
    ];
    const fmt = v => (Number.isInteger(v) ? String(v) : v.toFixed(1));
    ticks.textContent = '';
    tickValues.forEach((v, idx) => {
      const spanEl = document.createElement('span');
      spanEl.textContent = idx === tickValues.length - 1 ? `${fmt(v)}+ m` : fmt(v);
      ticks.appendChild(spanEl);
    });
  }
}

export class WaveField {
  constructor({ renderer, heightRadius, crestRadius, params }) {
    this.renderer = renderer;
    this.heightRadius = heightRadius;
    this.crestRadius = crestRadius;
    this.params = params;
    this.rasterReady = false;
    this.available = true;
    this.initialized = false;
    this.failed = false;

    this.config = getWaveTierConfig();
    this.bands = this.config.bands;
    this.maxCrests = this.config.maxCrests;
    this.fboWidth = this.config.fboWidth;
    this.fboHeight = this.config.fboHeight;

    this.bandEnds = new THREE.Vector4(
      this.bands[0].end,
      this.bands[1].end,
      this.bands[2].end,
      this.bands[3].end,
    );
    this.bandWeights = new THREE.Vector4(0, 0, 0, 0);
    this.bandMinCos = new THREE.Vector4(
      Math.cos(this.bands[1].capDeg * DEG2RAD),
      Math.cos(this.bands[2].capDeg * DEG2RAD),
      Math.cos(this.bands[3].capDeg * DEG2RAD),
      Math.cos(this.bands[4].capDeg * DEG2RAD),
    );

    this.frameCounter = 0;
    this.readIndex = 0;
    this._cameraLocal = new THREE.Vector3(0, 0, 1000);
    this._focusDir = new THREE.Vector3(0, 0, 1);
    this._sunLocal = new THREE.Vector3(1, 0, 0);

    this._dummyTex = createDummyTexture();
    // 1) Toggleable Hm0 significant wave height color layer (ocean-masked)
    const segW = this.config.mobile ? 128 : 192;
    const segH = this.config.mobile ? 96 : 128;
    const initCuts = new Array(HM0_STOP_COUNT).fill(0);
    const initColors = Array.from({ length: HM0_STOP_COUNT }, () => new THREE.Color('#ffffff'));

    this.heightGeo = new THREE.SphereBufferGeometry(heightRadius, segW, segH);
    this.heightMaterial = new THREE.ShaderMaterial({
      vertexShader: HEIGHT_VERTEX_SHADER,
      fragmentShader: HEIGHT_FRAGMENT_SHADER,
      uniforms: {
        uWaveTex: { value: this._dummyTex },
        uRegWaveTex: { value: this._dummyTex },
        uWaveSize: { value: new THREE.Vector2(1024, 512) },
        uRegWaveSize: { value: new THREE.Vector2(1, 1) },
        uRegUvBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegDomainBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegEnabled: { value: 0 },
        uHm0Max: { value: 16.0 },
        uOpacity: { value: params.waveHeightOpacity },
        uSunLocalDir: { value: new THREE.Vector3(1, 0, 0) },
        uHm0Cuts: { value: initCuts },
        uHm0Colors: { value: initColors },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      blending: THREE.NormalBlending,
    });
    this.heightMesh = new THREE.Mesh(this.heightGeo, this.heightMaterial);
    this.heightMesh.renderOrder = 1;
    this.heightMesh.visible = false;

    // 2) GPU ping-pong FBO propagating wave-crest lines
    this.fboType = pickFloatRenderTargetType(renderer);
    if (!this.fboType) {
      console.warn('WaveField: floating-point render targets unavailable; wave crests disabled.');
      this.failed = true;
      this.crestMesh = new THREE.Object3D();
      this.crestMesh.visible = false;
      this.applyStyle();
      return;
    }

    const rtOpts = {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: this.fboType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    this.targets = [
      new THREE.WebGLRenderTarget(this.fboWidth, this.fboHeight, rtOpts),
      new THREE.WebGLRenderTarget(this.fboWidth, this.fboHeight, rtOpts),
    ];

    this.simScene = new THREE.Scene();
    this.simCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadGeo = new THREE.PlaneBufferGeometry(2, 2);

    this.initMaterial = new THREE.ShaderMaterial({
      vertexShader: SIM_VERTEX_SHADER,
      fragmentShader: INIT_FRAGMENT_SHADER,
      uniforms: {
        uFboWidth: { value: this.fboWidth },
        uMaxCrests: { value: this.maxCrests },
        uBandEnds: { value: this.bandEnds },
        uBandWeights: { value: this.bandWeights },
        uBandMinCos: { value: this.bandMinCos },
        uFocusDir: { value: this._focusDir },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.simMaterial = new THREE.ShaderMaterial({
      vertexShader: SIM_VERTEX_SHADER,
      fragmentShader: SIM_FRAGMENT_SHADER,
      uniforms: {
        uStateTex: { value: null },
        uWaveTex: { value: this._dummyTex },
        uRegWaveTex: { value: this._dummyTex },
        uFboSize: { value: new THREE.Vector2(this.fboWidth, this.fboHeight) },
        uWaveSize: { value: new THREE.Vector2(1024, 512) },
        uRegWaveSize: { value: new THREE.Vector2(1, 1) },
        uRegUvBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegDomainBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegEnabled: { value: 0 },
        uHm0Max: { value: 16.0 },
        uSpeedRefHm0: { value: WAVE_CREST_CUTS.speedRefHm0 },
        uMaxCrests: { value: this.maxCrests },
        uBandEnds: { value: this.bandEnds },
        uBandWeights: { value: this.bandWeights },
        uBandMinCos: { value: this.bandMinCos },
        uFocusDir: { value: this._focusDir },
        uDensityScale: { value: params.waveDensity },
        uDt: { value: 0.016 },
        uSpeedScale: { value: params.waveSpeed },
        uZoomAdvect: { value: 1.0 },
        uSeed: { value: 1 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.simQuad = new THREE.Mesh(this.quadGeo, this.initMaterial);
    this.simScene.add(this.simQuad);

    this.crestMaterial = new THREE.ShaderMaterial({
      vertexShader: CREST_VERTEX_SHADER,
      fragmentShader: CREST_FRAGMENT_SHADER,
      uniforms: {
        uStateTex: { value: this.targets[0].texture },
        uWaveTex: { value: this._dummyTex },
        uRegWaveTex: { value: this._dummyTex },
        uFboSize: { value: new THREE.Vector2(this.fboWidth, this.fboHeight) },
        uWaveSize: { value: new THREE.Vector2(1024, 512) },
        uRegWaveSize: { value: new THREE.Vector2(1, 1) },
        uRegUvBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegDomainBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegEnabled: { value: 0 },
        uHm0Max: { value: 16.0 },
        uSizeHm0Range: { value: new THREE.Vector2(WAVE_CREST_CUTS.sizeMinHm0, WAVE_CREST_CUTS.sizeMaxHm0) },
        uMaxCrests: { value: this.maxCrests },
        uBandEnds: { value: this.bandEnds },
        uBandWeights: { value: this.bandWeights },
        uBandMinCos: { value: this.bandMinCos },
        uFocusDir: { value: this._focusDir },
        uViewCullCos: { value: -1.0 },
        uDensityScale: { value: params.waveDensity },
        uRadius: { value: crestRadius },
        uCrestScalePx: { value: this.config.crestScalePx },
        uViewportHeight: { value: window.innerHeight || 800 },
        uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(35 * 0.5)) },
        uCameraLocalPos: { value: new THREE.Vector3(0, 0, 1000) },
        uSunLocalDir: { value: new THREE.Vector3(1, 0, 0) },
        uOpacity: { value: params.waveOpacity },
        uCrestColorCalm: { value: new THREE.Color(WAVE_CREST_COLOR.calm) },
        uCrestColorStorm: { value: new THREE.Color(WAVE_CREST_COLOR.storm) },
        uCrestCasingColor: { value: new THREE.Color('#030a17') },
        uCasingOpacity: { value: WAVE_CREST_COLOR.casingOpacity },
        uColorHm0Range: { value: new THREE.Vector2(WAVE_CREST_CUTS.colorMinHm0, WAVE_CREST_CUTS.colorMaxHm0) },
        uBrightCurve: {
          value: new THREE.Vector3(
            WAVE_CREST_CUTS.brightRefHm0,
            WAVE_CREST_CUTS.brightMin,
            WAVE_CREST_CUTS.brightGamma,
          ),
        },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });

    this.crestGeometry = createCrestGeometry(this.maxCrests);
    this.crestMesh = new THREE.Mesh(this.crestGeometry, this.crestMaterial);
    this.crestMesh.frustumCulled = false;
    this.crestMesh.renderOrder = 2;
    this.crestMesh.visible = false;

    this.applyStyle();

    // Expose live globals in DevTools for quick color / cut sensitivity sweeps
    if (typeof window !== 'undefined') {
      window.WAVE_CREST_COLOR = WAVE_CREST_COLOR;
      window.WAVE_CREST_CUTS = WAVE_CREST_CUTS;
      window.WAVE_HEIGHT_STOPS = WAVE_HEIGHT_STOPS;
      window.applyWaveStyle = () => this.applyStyle();
    }
  }

  applyStyle() {
    const stops = WAVE_HEIGHT_STOPS;
    const cuts = this.heightMaterial.uniforms.uHm0Cuts.value;
    const colors = this.heightMaterial.uniforms.uHm0Colors.value;
    for (let i = 0; i < HM0_STOP_COUNT; i++) {
      const stop = stops[Math.min(i, stops.length - 1)];
      cuts[i] = stop.hm0;
      colors[i].set(stop.color);
    }
    if (this.params.oceanLayer === 'waves') syncWaveLegendDom(stops);

    if (this.failed) return;

    const calmCol = new THREE.Color(WAVE_CREST_COLOR.calm);
    const stormCol = new THREE.Color(WAVE_CREST_COLOR.storm);
    const casingCol = resolveCasingColor(stormCol, WAVE_CREST_COLOR.casing);

    const cu = this.crestMaterial.uniforms;
    cu.uCrestColorCalm.value.copy(calmCol);
    cu.uCrestColorStorm.value.copy(stormCol);
    cu.uCrestCasingColor.value.copy(casingCol);
    cu.uCasingOpacity.value = WAVE_CREST_COLOR.casingOpacity;
    cu.uColorHm0Range.value.set(WAVE_CREST_CUTS.colorMinHm0, WAVE_CREST_CUTS.colorMaxHm0);
    cu.uSizeHm0Range.value.set(WAVE_CREST_CUTS.sizeMinHm0, WAVE_CREST_CUTS.sizeMaxHm0);
    cu.uBrightCurve.value.set(
      WAVE_CREST_CUTS.brightRefHm0,
      WAVE_CREST_CUTS.brightMin,
      WAVE_CREST_CUTS.brightGamma,
    );
    this.simMaterial.uniforms.uSpeedRefHm0.value = WAVE_CREST_CUTS.speedRefHm0;
  }

  setCrestColor(hex) {
    WAVE_CREST_COLOR.calm = hex;
    WAVE_CREST_COLOR.storm = hex;
    this.applyStyle();
  }

  addTo(parent) {
    parent.add(this.heightMesh);
    parent.add(this.crestMesh);
  }

  setRaster(raster) {
    const { texture, width, height, metadata } = raster;
    const hm0Max = metadata?.hm0Max || 16.0;

    this.heightMaterial.uniforms.uWaveTex.value = texture;
    this.heightMaterial.uniforms.uWaveSize.value.set(width, height);
    this.heightMaterial.uniforms.uHm0Max.value = hm0Max;

    if (!this.failed) {
      this.simMaterial.uniforms.uWaveTex.value = texture;
      this.simMaterial.uniforms.uWaveSize.value.set(width, height);
      this.simMaterial.uniforms.uHm0Max.value = hm0Max;
      this.crestMaterial.uniforms.uWaveTex.value = texture;
      this.crestMaterial.uniforms.uWaveSize.value.set(width, height);
      this.crestMaterial.uniforms.uHm0Max.value = hm0Max;
    }

    this.rasterReady = true;
  }

  setRegionalRaster(raster) {
    if (!raster) {
      this.clearRegionalRaster();
      return;
    }
    const { texture, width, height, uvBounds, domainUvBounds } = raster;
    const dom = domainUvBounds || uvBounds;
    const mats = [this.heightMaterial];
    if (!this.failed) mats.push(this.simMaterial, this.crestMaterial);
    for (const mat of mats) {
      mat.uniforms.uRegWaveTex.value = texture;
      mat.uniforms.uRegWaveSize.value.set(width, height);
      mat.uniforms.uRegUvBounds.value.set(uvBounds[0], uvBounds[1], uvBounds[2], uvBounds[3]);
      mat.uniforms.uRegDomainBounds.value.set(dom[0], dom[1], dom[2], dom[3]);
      mat.uniforms.uRegEnabled.value = 1;
    }
  }

  clearRegionalRaster() {
    const mats = [this.heightMaterial];
    if (!this.failed) mats.push(this.simMaterial, this.crestMaterial);
    for (const mat of mats) {
      mat.uniforms.uRegWaveTex.value = this._dummyTex;
      mat.uniforms.uRegEnabled.value = 0;
    }
  }

  _runPass(material, writeRT) {
    const renderer = this.renderer;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;

    renderer.autoClear = false;
    renderer.setRenderTarget(writeRT);
    this.simQuad.material = material;
    renderer.render(this.simScene, this.simCamera);

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }

  _updateZoomState(dt, camera, parentGlobe, instant = false) {
    this._cameraLocal.copy(camera.position);
    parentGlobe.worldToLocal(this._cameraLocal);
    this._focusDir.copy(this._cameraLocal).normalize();

    const visDeg = visibleCapDegForCamera(camera, this.crestRadius);

    const targets = [
      1 - smoothstep(this.bands[1].visFull, this.bands[1].visStart, visDeg),
      1 - smoothstep(this.bands[2].visFull, this.bands[2].visStart, visDeg),
      1 - smoothstep(this.bands[3].visFull, this.bands[3].visStart, visDeg),
      1 - smoothstep(this.bands[4].visFull, this.bands[4].visStart, visDeg),
    ];

    if (instant) {
      this.bandWeights.set(targets[0], targets[1], targets[2], targets[3]);
    } else {
      const blendIn = 1 - Math.exp(-dt * 4.5);
      const blendOut = 1 - Math.exp(-dt * 6.0);
      const curr = [this.bandWeights.x, this.bandWeights.y, this.bandWeights.z, this.bandWeights.w];
      for (let i = 0; i < 4; i++) {
        const k = targets[i] >= curr[i] ? blendIn : blendOut;
        curr[i] += (targets[i] - curr[i]) * k;
        if (curr[i] < 0.002 && targets[i] === 0) curr[i] = 0;
      }
      this.bandWeights.set(curr[0], curr[1], curr[2], curr[3]);
    }

    const localCapDeg = THREE.MathUtils.clamp(visDeg * 1.65, 0.25, this.bands[4].capDeg);
    this.bandMinCos.w = Math.cos(localCapDeg * DEG2RAD);

    const cullDeg = Math.min(115, visDeg * 1.55 + 10);
    const viewCullCos = cullDeg >= 110 ? -1.0 : Math.cos(cullDeg * DEG2RAD);

    // Keep screen-space wave propagation speed calm & consistent from space down to coastal harbors
    const zoomAdvect = THREE.MathUtils.clamp(visDeg / 38.0, 0.012, 1.0);

    let drawCount = this.bands[0].end;
    if (this.bandWeights.w > 0.002) drawCount = this.bands[4].end;
    else if (this.bandWeights.z > 0.002) drawCount = this.bands[3].end;
    else if (this.bandWeights.y > 0.002) drawCount = this.bands[2].end;
    else if (this.bandWeights.x > 0.002) drawCount = this.bands[1].end;

    return { viewCullCos, zoomAdvect, drawCount };
  }

  _initializeState(camera, parentGlobe) {
    this._updateZoomState(0.016, camera, parentGlobe, true);
    this._runPass(this.initMaterial, this.targets[0]);
    this.readIndex = 0;
    this.crestMaterial.uniforms.uStateTex.value = this.targets[0].texture;
    this.initialized = true;
  }

  setAvailable(avail) {
    this.available = Boolean(avail);
    if (!this.available) {
      this.heightMesh.visible = false;
      if (this.crestMesh) this.crestMesh.visible = false;
    }
  }

  update(dt, camera, sunPosition, parentGlobe) {
    if (!this.rasterReady || !this.available) {
      this.heightMesh.visible = false;
      if (this.crestMesh) this.crestMesh.visible = false;
      return;
    }

    this._sunLocal.copy(sunPosition);
    parentGlobe.worldToLocal(this._sunLocal).normalize();

    const isWaveMode = this.params.oceanLayer === 'waves';
    const showHeight = isWaveMode && Boolean(this.params.showWaveHeight);
    this.heightMesh.visible = showHeight;
    if (showHeight) {
      this.heightMaterial.uniforms.uOpacity.value = this.params.waveHeightOpacity;
      this.heightMaterial.uniforms.uSunLocalDir.value.copy(this._sunLocal);
    }

    if (this.failed) return;
    if (!this.initialized) {
      this._initializeState(camera, parentGlobe);
    }

    const showCrests = isWaveMode && Boolean(this.params.showWaves);
    this.crestMesh.visible = showCrests;
    if (!showCrests) return;

    const clampedDt = Math.min(Math.max(dt, 0.001), 0.05);
    const zoomState = this._updateZoomState(clampedDt, camera, parentGlobe, false);

    this.frameCounter += 1;
    const writeIndex = 1 - this.readIndex;
    this.simMaterial.uniforms.uStateTex.value = this.targets[this.readIndex].texture;
    this.simMaterial.uniforms.uDensityScale.value = this.params.waveDensity;
    this.simMaterial.uniforms.uDt.value = clampedDt;
    this.simMaterial.uniforms.uSpeedScale.value = this.params.waveSpeed;
    this.simMaterial.uniforms.uZoomAdvect.value = zoomState.zoomAdvect;
    this.simMaterial.uniforms.uSeed.value = (this.frameCounter * 0.61803398875) % 97.0;
    this._runPass(this.simMaterial, this.targets[writeIndex]);
    this.readIndex = writeIndex;

    const u = this.crestMaterial.uniforms;
    u.uStateTex.value = this.targets[this.readIndex].texture;
    u.uDensityScale.value = this.params.waveDensity;
    u.uViewCullCos.value = zoomState.viewCullCos;
    u.uOpacity.value = this.params.waveOpacity;
    u.uViewportHeight.value = window.innerHeight || 800;
    u.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    u.uCameraLocalPos.value.copy(this._cameraLocal);
    u.uSunLocalDir.value.copy(this._sunLocal);

    this.crestGeometry.instanceCount = zoomState.drawCount;
  }

  dispose() {
    this.heightGeo.dispose();
    this.heightMaterial.dispose();
    if (this.failed) return;
    this.targets.forEach(rt => rt.dispose());
    this.quadGeo.dispose();
    this.initMaterial.dispose();
    this.simMaterial.dispose();
    this.crestMaterial.dispose();
    this.crestGeometry.dispose();
  }
}
