import * as THREE from 'three';
import { getWindTierConfig } from './windConfig.js';

const BASE_TRAIL_DT = 1 / 22; // 15 segments * 1/22s = ~0.68s curved filaments at 1x speed
const BASE_LIFETIME = 4.6;
const BASE_ADVECT_RAD_PER_MPS = 0.0046;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

const SIM_VERTEX_SHADER = `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMMON_GLSL = `
precision highp float;

const float WIND_PI = 3.141592653589793;
const float WIND_TWO_PI = 6.283185307179586;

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

// R2 plastic-constant quasirandom sequence: any prefix 0..N-1 covers BOTH hemispheres uniformly
vec3 quasirandomSpherePoint(float pid) {
  float n = pid + 1.0;
  float u1 = fract(0.5 + fractMul(n, 0.754877666, 0.248682559));
  float u2 = fract(0.5 + fractMul(n, 0.569840291, 0.879114496));
  float y = clamp(1.0 - 2.0 * u1, -0.9995, 0.9995);
  float r = sqrt(max(0.0, 1.0 - y * y));
  float theta = WIND_TWO_PI * u2;
  return normalize(vec3(r * cos(theta), y, r * sin(theta)));
}

vec3 randomSpherePoint(float pid, float seed) {
  float u1 = hash12(vec2(pid * 0.137 + seed * 17.31, seed * 3.17 + pid * 0.071));
  float u2 = hash12(vec2(pid * 0.293 + seed * 11.73, seed * 7.53 + pid * 0.119));
  float y = clamp(2.0 * u1 - 1.0, -0.9995, 0.9995);
  float phi = WIND_TWO_PI * u2;
  float r = sqrt(max(0.0, 1.0 - y * y));
  return normalize(vec3(r * cos(phi), y, r * sin(phi)));
}

// Uniform-area sampling inside the spherical cap { p : dot(p, axis) >= minCos }
vec3 randomCapPoint(float pid, float seed, vec3 axis, float minCos) {
  float u1 = hash12(vec2(pid * 0.137 + seed * 17.31, seed * 3.17 + pid * 0.071));
  float u2 = hash12(vec2(pid * 0.293 + seed * 11.73, seed * 7.53 + pid * 0.119));
  float cosTheta = mix(minCos, 1.0, u1);
  float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  float phi = WIND_TWO_PI * u2;

  vec3 up = abs(axis.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(up, axis));
  vec3 t2 = cross(axis, t1);
  return normalize(axis * cosTheta + (t1 * cos(phi) + t2 * sin(phi)) * sinTheta);
}

// Returns vec4(bandId [0..4], rankInBand [0..1], bandWeight [0..1], bandMinCos [-1..1])
vec4 getBandInfo(float pid, vec4 bandEnds, float maxParticles, vec4 bandWeights, vec4 bandMinCos) {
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
  return vec4(4.0, (pid - bandEnds.w) / max(maxParticles - bandEnds.w, 1.0), bandWeights.w, bandMinCos.w);
}

vec2 sphereToGlobalUv(vec3 p) {
  float lat = asin(clamp(p.y, -1.0, 1.0));
  float u = fract(atan(p.z, -p.x) / WIND_TWO_PI);
  float v = lat / WIND_PI + 0.5;
  return vec2(u, v);
}

vec2 sphereToWindUv(vec3 p, vec2 windSize) {
  vec2 gUv = sphereToGlobalUv(p);
  float texU = gUv.x + 0.5 / windSize.x;
  float texV = mix(0.5 / windSize.y, 1.0 - 0.5 / windSize.y, gUv.y);
  return vec2(texU, texV);
}

vec2 sampleWindMpsLayered(
  sampler2D windTex,
  vec2 windSize,
  sampler2D regTex,
  vec2 regSize,
  vec4 regBounds,
  float regEnabled,
  vec3 p,
  vec2 uRange,
  vec2 vRange
) {
  vec2 gUv = sphereToGlobalUv(p);
  if (regEnabled > 0.5) {
    vec2 span = max(regBounds.zw - regBounds.xy, vec2(1e-5));
    vec2 rUv = (gUv - regBounds.xy) / span;
    if (rUv.x > 0.002 && rUv.x < 0.998 && rUv.y > 0.002 && rUv.y < 0.998) {
      vec2 clamped = clamp(rUv, 0.5 / regSize, 1.0 - 0.5 / regSize);
      vec4 reg = texture2D(regTex, clamped);
      if (reg.a > 0.45) {
        return vec2(mix(uRange.x, uRange.y, reg.x), mix(vRange.x, vRange.y, reg.y));
      }
    }
  }
  vec2 rg = texture2D(windTex, sphereToWindUv(p, windSize)).rg;
  return vec2(mix(uRange.x, uRange.y, rg.x), mix(vRange.x, vRange.y, rg.y));
}

vec3 sphereEast(vec3 p) {
  vec3 e = vec3(p.z, 0.0, -p.x);
  float len = length(e);
  return len > 1e-4 ? (e / len) : vec3(1.0, 0.0, 0.0);
}
`;

const INIT_FRAGMENT_SHADER = `
${COMMON_GLSL}
uniform float uTrailLen;
uniform float uParticlesPerRow;
uniform float uMaxParticles;
uniform vec4 uBandEnds;
uniform vec4 uBandWeights;
uniform vec4 uBandMinCos;
uniform vec3 uFocusDir;

void main() {
  vec2 px = floor(gl_FragCoord.xy);
  float blockX = floor(px.x / uTrailLen);
  float k = px.x - blockX * uTrailLen;
  float pid = px.y * uParticlesPerRow + blockX;

  vec4 band = getBandInfo(pid, uBandEnds, uMaxParticles, uBandWeights, uBandMinCos);
  float bandId = band.x;
  float bandWeight = band.z;
  float minCos = band.w;

  vec3 pos = bandId < 0.5
    ? quasirandomSpherePoint(pid)
    : randomCapPoint(pid, 1.37, uFocusDir, minCos);

  float initLife = fract(fractMul(pid + 1.0, 0.618033989, 0.216701120) + hash12(vec2(pid * 0.11, 7.13)) * 0.2);
  // Inactive zoom bands start dormant (life = 0) so they spawn & fade in cleanly when user zooms in
  float lifeVal = (bandId < 0.5 || bandWeight > 0.01) ? max(initLife, 0.002) : 0.0;
  gl_FragColor = vec4(pos, k < 0.5 ? lifeVal : 0.0);
}
`;

const SIM_FRAGMENT_SHADER = `
${COMMON_GLSL}
uniform sampler2D uStateTex;
uniform sampler2D uWindTex;
uniform sampler2D uRegWindTex;
uniform vec2 uFboSize;
uniform vec2 uWindSize;
uniform vec2 uRegWindSize;
uniform vec4 uRegUvBounds;
uniform float uRegEnabled;
uniform vec2 uURange;
uniform vec2 uVRange;
uniform float uTrailLen;
uniform float uParticlesPerRow;
uniform float uMaxParticles;
uniform vec4 uBandEnds;
uniform vec4 uBandWeights;
uniform vec4 uBandMinCos;
uniform vec3 uFocusDir;
uniform float uDensityScale;
uniform float uDt;
uniform float uShift;
uniform float uSpeedScale;
uniform float uSeed;

vec4 fetchNode(float blockX, float rowY, float k) {
  vec2 uv = vec2((blockX * uTrailLen + k + 0.5) / uFboSize.x, (rowY + 0.5) / uFboSize.y);
  return texture2D(uStateTex, uv);
}

void main() {
  vec2 px = floor(gl_FragCoord.xy);
  float blockX = floor(px.x / uTrailLen);
  float k = px.x - blockX * uTrailLen;
  float rowY = px.y;
  float pid = rowY * uParticlesPerRow + blockX;

  vec4 headPrev = fetchNode(blockX, rowY, 0.0);

  if (pid >= uMaxParticles) {
    gl_FragColor = vec4(headPrev.xyz, 0.0);
    return;
  }

  vec4 band = getBandInfo(pid, uBandEnds, uMaxParticles, uBandWeights, uBandMinCos);
  float bandId = band.x;
  float rankInBand = band.y;
  float bandWeight = band.z;
  float minCos = band.w;

  // Progressive rank-based density & smooth staggered zoom-band activation
  float wakeThreshold = bandId < 0.5 ? 0.0 : rankInBand * 0.65;
  bool shouldRun = (rankInBand < uDensityScale) && (bandId < 0.5 || bandWeight > wakeThreshold + 0.005);

  if (!shouldRun) {
    // Park dormant with life = 0 so future wake-up spawns cleanly inside the new camera view
    gl_FragColor = vec4(headPrev.xyz, 0.0);
    return;
  }

  // Newly awakened zoom-detail particle: spawn smoothly inside camera cap at life = 0.002
  if (headPrev.a <= 0.0005) {
    vec3 pSpawn = bandId < 0.5
      ? randomSpherePoint(pid, uSeed)
      : randomCapPoint(pid, uSeed, uFocusDir, minCos);
    gl_FragColor = vec4(pSpawn, k < 0.5 ? 0.002 : 0.0);
    return;
  }

  vec3 pHead0 = normalize(headPrev.xyz);
  float lifeRate = mix(0.68, 1.42, hash12(vec2(pid * 0.271, 9.41))) / ${BASE_LIFETIME.toFixed(2)};

  // When panning while zoomed in, detail particles that drift outside the cap recycle smoothly off-screen
  if (bandId >= 0.5) {
    float outCos = max(-1.0, minCos - 0.08 * (1.0 - minCos));
    if (dot(pHead0, uFocusDir) < outCos) {
      lifeRate *= 3.6;
    }
  }

  float nextLife = headPrev.a + uDt * lifeRate;

  // All 16 trail slots respawn together on the exact same tick -> zero stray lines
  if (nextLife >= 1.0) {
    vec3 pSpawn = bandId < 0.5
      ? randomSpherePoint(pid, uSeed)
      : randomCapPoint(pid, uSeed, uFocusDir, minCos);
    gl_FragColor = vec4(pSpawn, k < 0.5 ? max(fract(nextLife), 0.002) : 0.0);
    return;
  }

  if (k < 0.5) {
    float stepScale = uDt * uSpeedScale * ${BASE_ADVECT_RAD_PER_MPS.toFixed(6)};

    vec2 w0 = sampleWindMpsLayered(uWindTex, uWindSize, uRegWindTex, uRegWindSize, uRegUvBounds, uRegEnabled, pHead0, uURange, uVRange);
    vec3 e0 = sphereEast(pHead0);
    vec3 n0 = cross(pHead0, e0);
    vec3 pMid = normalize(pHead0 + (w0.x * e0 + w0.y * n0) * (0.5 * stepScale));

    vec2 w1 = sampleWindMpsLayered(uWindTex, uWindSize, uRegWindTex, uRegWindSize, uRegUvBounds, uRegEnabled, pMid, uURange, uVRange);
    vec3 e1 = sphereEast(pMid);
    vec3 n1 = cross(pMid, e1);
    vec3 pNext = normalize(pHead0 + (w1.x * e1 + w1.y * n1) * stepScale);

    gl_FragColor = vec4(pNext, nextLife);
  } else if (uShift > 0.5) {
    if (k < 1.5) {
      float spd = length(sampleWindMpsLayered(uWindTex, uWindSize, uRegWindTex, uRegWindSize, uRegUvBounds, uRegEnabled, pHead0, uURange, uVRange));
      gl_FragColor = vec4(pHead0, spd);
    } else {
      vec4 prevSlot = fetchNode(blockX, rowY, k - 1.0);
      gl_FragColor = vec4(normalize(prevSlot.xyz), prevSlot.a);
    }
  } else {
    gl_FragColor = fetchNode(blockX, rowY, k);
  }
}
`;

const RENDER_VERTEX_SHADER = `
precision highp float;

attribute float aNodeIndex;
attribute float aSide;
attribute float aParticleId;

uniform sampler2D uStateTex;
uniform vec2 uFboSize;
uniform float uTrailLen;
uniform float uParticlesPerRow;
uniform float uMaxParticles;
uniform vec4 uBandEnds;
uniform vec4 uBandWeights;
uniform vec4 uBandMinCos;
uniform vec3 uFocusDir;
uniform float uViewCullCos;
uniform float uDensityScale;
uniform float uZoomT;
uniform float uRadius;
uniform float uSubStep;
uniform float uLineWidthPx;
uniform float uViewportHeight;
uniform float uTanHalfFov;
uniform vec3 uCameraLocalPos;

varying float vTrailT;
varying float vSide;
varying float vLife;
varying float vSpeed;
varying float vNdotV;
varying float vSegOk;
varying float vBandAlpha;
varying vec3 vNormalLocal;

vec4 fetchNode(float blockX, float rowY, float k) {
  vec2 uv = vec2((blockX * uTrailLen + k + 0.5) / uFboSize.x, (rowY + 0.5) / uFboSize.y);
  return texture2D(uStateTex, uv);
}

vec4 getBandInfo(float pid) {
  if (pid < uBandEnds.x) {
    return vec4(0.0, pid / max(uBandEnds.x, 1.0), 1.0, -1.0);
  }
  if (pid < uBandEnds.y) {
    return vec4(1.0, (pid - uBandEnds.x) / max(uBandEnds.y - uBandEnds.x, 1.0), uBandWeights.x, uBandMinCos.x);
  }
  if (pid < uBandEnds.z) {
    return vec4(2.0, (pid - uBandEnds.y) / max(uBandEnds.z - uBandEnds.y, 1.0), uBandWeights.y, uBandMinCos.y);
  }
  if (pid < uBandEnds.w) {
    return vec4(3.0, (pid - uBandEnds.z) / max(uBandEnds.w - uBandEnds.z, 1.0), uBandWeights.z, uBandMinCos.z);
  }
  return vec4(4.0, (pid - uBandEnds.w) / max(uMaxParticles - uBandEnds.w, 1.0), uBandWeights.w, uBandMinCos.w);
}

void main() {
  float pid = floor(aParticleId + 0.5);
  float rowY = floor(pid / uParticlesPerRow);
  float blockX = pid - rowY * uParticlesPerRow;

  vec4 band = getBandInfo(pid);
  float bandId = band.x;
  float rankInBand = band.y;
  float bandWeight = band.z;

  // Smooth zoom-out fade per particle rank (no popping or zoom-out blobs!)
  float bandAlpha = bandId < 0.5
    ? smoothstep(rankInBand - 0.03, rankInBand + 0.03, uDensityScale)
    : smoothstep(rankInBand * 0.65 - 0.06, rankInBand * 0.65 + 0.22, bandWeight)
      * smoothstep(rankInBand - 0.03, rankInBand + 0.03, uDensityScale);

  vec4 headNode = fetchNode(blockX, rowY, 0.0);
  vec3 pHead = normalize(headNode.xyz);
  float life = headNode.a;
  float headNdotV = dot(pHead, normalize(uCameraLocalPos - pHead * uRadius));
  float headFocusDot = dot(pHead, uFocusDir);

  // Speed-aware thinning on zoom-detail bands: keeps 100% of detail particles in light winds (<4.5 m/s)
  // while smoothly thinning moderate-to-gale winds (4.5 -> 15 m/s) down to ~14% so zoomed storms stay readable
  float headSpeed = fetchNode(blockX, rowY, 1.0).a;
  float highWindT = smoothstep(4.5, 15.0, headSpeed);
  float speedKeep = mix(1.0, 0.14, highWindT);
  float speedRank = fract(rankInBand * 7.618033989 + bandId * 0.371);
  float speedThinFade = bandId < 0.5
    ? 1.0
    : smoothstep(speedRank - 0.14, speedRank + 0.14, speedKeep);
  // Subtle opacity relief for high-wind filaments when zoomed in close so coastlines stay crisp beneath
  float zoomHighWindRelief = mix(1.0, 0.76, highWindT * (1.0 - uZoomT));
  bandAlpha *= speedThinFade * zoomHighWindRelief;

  if (bandAlpha < 0.005 || life <= 0.0005 || headNdotV < -0.25 || headFocusDot < uViewCullCos) {
    vTrailT = 1.0;
    vSide = aSide;
    vLife = 0.0;
    vSpeed = 0.0;
    vNdotV = -1.0;
    vSegOk = 0.0;
    vBandAlpha = 0.0;
    vNormalLocal = pHead;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  bool isHead = aNodeIndex < 0.5;
  bool isTail = aNodeIndex > uTrailLen - 1.5;

  vec4 currNode = isHead ? headNode : fetchNode(blockX, rowY, aNodeIndex);
  vec4 prevNode = isHead ? currNode : fetchNode(blockX, rowY, aNodeIndex - 1.0);
  vec4 nextNode = isTail ? currNode : fetchNode(blockX, rowY, aNodeIndex + 1.0);

  vec3 pCurr = normalize(currNode.xyz);
  vec3 pPrev = normalize(prevNode.xyz);
  vec3 pNext = normalize(nextNode.xyz);

  // Smoothly retract tail tip every frame for seamless native-FPS motion
  if (isTail) {
    pCurr = normalize(mix(pCurr, pPrev, uSubStep));
  }

  float speed = isHead ? nextNode.a : currNode.a;
  float trailT = isHead
    ? 0.0
    : (isTail ? 1.0 : clamp((aNodeIndex - 1.0 + uSubStep) / max(uTrailLen - 2.0, 1.0), 0.0, 1.0));

  // C1-smooth tangent that never snaps or degenerates right after a shift tick or in light winds
  vec3 delta;
  if (isHead) {
    vec3 d01 = pCurr - pNext;
    vec3 pNode2 = normalize(fetchNode(blockX, rowY, 2.0).xyz);
    vec3 d02 = pCurr - pNode2;
    delta = mix(d02, d01, smoothstep(0.0, 3e-4, length(d01)));
  } else if (isTail) {
    vec3 dTail = pPrev - pCurr;
    vec3 pNodePrev2 = normalize(fetchNode(blockX, rowY, uTrailLen - 3.0).xyz);
    vec3 dFallback = pNodePrev2 - pPrev;
    delta = mix(dFallback, dTail, smoothstep(0.0, 3e-4, length(dTail)));
  } else {
    delta = pPrev - pNext;
  }

  float distPrev = isHead ? length(pCurr - pNext) : length(pPrev - pCurr);
  float distNext = isTail ? distPrev : length(pCurr - pNext);
  float segOk = step(distPrev, 0.18) * step(distNext, 0.18);

  vec3 tangent = delta - pCurr * dot(delta, pCurr);
  float tLen = length(tangent);
  tangent = tLen > 1e-7 ? (tangent / tLen) : vec3(0.0, 1.0, 0.0);
  vec3 sideDir = normalize(cross(pCurr, tangent));

  vec3 centerLocal = pCurr * uRadius;
  vec4 mvCenter = modelViewMatrix * vec4(centerLocal, 1.0);
  float dist = max(length(mvCenter.xyz), 0.1);
  float worldPerPixel = (2.0 * dist * uTanHalfFov) / max(uViewportHeight, 1.0);

  float taper = mix(1.0, 0.28, pow(trailT, 0.85));
  float speedBoost = mix(0.90, 1.12, smoothstep(2.0, 18.0, speed));
  float halfWidth = min(uLineWidthPx * 0.5 * worldPerPixel * taper * speedBoost, uRadius * 0.014);
  halfWidth *= segOk;

  vec3 mvFinal = mvCenter.xyz + mat3(modelViewMatrix) * (sideDir * (aSide * halfWidth));

  vTrailT = trailT;
  vSide = aSide;
  vLife = life;
  vSpeed = speed;
  vNormalLocal = pCurr;
  vNdotV = dot(pCurr, normalize(uCameraLocalPos - centerLocal));
  vSegOk = segOk;
  vBandAlpha = bandAlpha;

  gl_Position = projectionMatrix * vec4(mvFinal, 1.0);
}
`;

const RENDER_FRAGMENT_SHADER = `
precision highp float;

uniform float uOpacity;
uniform float uDensityAlpha;
uniform float uColorMode;
uniform vec3 uSunLocalDir;

varying float vTrailT;
varying float vSide;
varying float vLife;
varying float vSpeed;
varying float vNdotV;
varying float vSegOk;
varying float vBandAlpha;
varying vec3 vNormalLocal;

// Strictly zero-green palette: White -> Blue -> Warm Pearl Pivot -> Yellow -> Orange -> Red
vec3 speedPalette(float speed) {
  vec3 cCalm   = vec3(0.96, 0.98, 1.00);
  vec3 cBlue   = vec3(0.32, 0.56, 1.00);
  vec3 cPivot  = vec3(0.95, 0.87, 0.90);
  vec3 cYellow = vec3(1.00, 0.80, 0.20);
  vec3 cOrange = vec3(1.00, 0.46, 0.10);
  vec3 cRed    = vec3(0.94, 0.14, 0.16);

  vec3 col = mix(cCalm, cBlue, smoothstep(1.5, 6.5, speed));
  col = mix(col, cPivot,  smoothstep(6.5, 10.5, speed));
  col = mix(col, cYellow, smoothstep(10.5, 14.5, speed));
  col = mix(col, cOrange, smoothstep(14.5, 19.0, speed));
  col = mix(col, cRed,    smoothstep(19.0, 24.5, speed));
  return col;
}

void main() {
  if (vNdotV <= 0.0 || vSegOk < 0.99 || vBandAlpha < 0.005) discard;

  float absSide = abs(vSide);
  float core = exp(-2.5 * absSide * absSide) * smoothstep(0.96, 0.20, absSide);
  float halo = smoothstep(1.0, 0.28, absSide) * (1.0 - core);

  float headSoft = smoothstep(0.0, 0.075, vTrailT);
  float tailFade = pow(max(0.0, 1.0 - vTrailT), 1.55);
  float trailMask = headSoft * tailFade;
  float lifeFade = smoothstep(0.0, 0.14, vLife) * smoothstep(1.0, 0.72, vLife);
  float horizonFade = smoothstep(0.0, 0.14, vNdotV);
  float speedAlpha = mix(0.26, 1.0, smoothstep(0.6, 11.0, vSpeed));

  float sunAmt = smoothstep(-0.22, 0.25, dot(normalize(vNormalLocal), normalize(uSunLocalDir)));
  float lightFactor = mix(0.68, 1.0, sunAmt);

  vec3 filamentColor = uColorMode > 0.5
    ? vec3(0.97, 0.99, 1.00)
    : speedPalette(vSpeed);

  float headGlow = exp(-vTrailT * 9.0) * 0.22;
  filamentColor = min(filamentColor + vec3(headGlow), vec3(1.0));

  float baseAlpha = trailMask * lifeFade * horizonFade * speedAlpha
    * uOpacity * uDensityAlpha * vBandAlpha * lightFactor;
  if (baseAlpha < 0.004) discard;

  vec3 color = mix(vec3(0.02, 0.04, 0.09), filamentColor, core / max(core + halo * 0.28, 1e-4));
  float alpha = clamp(baseAlpha * (core + halo * 0.26), 0.0, 1.0);

  gl_FragColor = vec4(color, alpha);
}
`;

function smoothstep(edge0, edge1, x) {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Analytical half-angle (degrees) of the spherical cap visible inside the camera viewport
function visibleCapDegForCamera(camera, radius) {
  const dist = Math.max(camera.position.length(), radius * 1.0005);
  const halfFovRad = (camera.fov * 0.5) * DEG2RAD;
  const aspect = Math.max(camera.aspect || 1, 1);
  const diagHalfFov = Math.atan(Math.tan(halfFovRad) * Math.sqrt(1 + aspect * aspect));
  const sinGamma = (dist / radius) * Math.sin(diagHalfFov);
  const rad = sinGamma >= 1 ? Math.acos(Math.min(1, radius / dist)) : Math.asin(sinGamma) - diagHalfFov;
  return Math.max(0.25, rad * RAD2DEG);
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

function createRibbonGeometry(maxParticles, trailLen) {
  const nodeIndices = new Float32Array(trailLen * 2);
  const sides = new Float32Array(trailLen * 2);
  const positions = new Float32Array(trailLen * 2 * 3);

  for (let k = 0; k < trailLen; k++) {
    nodeIndices[k * 2] = k;
    nodeIndices[k * 2 + 1] = k;
    sides[k * 2] = -1;
    sides[k * 2 + 1] = 1;
  }

  const indices = new Uint16Array((trailLen - 1) * 6);
  for (let k = 0; k < trailLen - 1; k++) {
    const v0 = k * 2;
    const v1 = v0 + 1;
    const v2 = v0 + 2;
    const v3 = v0 + 3;
    const i = k * 6;
    indices[i] = v0;
    indices[i + 1] = v2;
    indices[i + 2] = v1;
    indices[i + 3] = v1;
    indices[i + 4] = v2;
    indices[i + 5] = v3;
  }

  const particleIds = new Float32Array(maxParticles);
  for (let i = 0; i < maxParticles; i++) particleIds[i] = i;

  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aNodeIndex', new THREE.BufferAttribute(nodeIndices, 1));
  geometry.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  geometry.setAttribute('aParticleId', new THREE.InstancedBufferAttribute(particleIds, 1));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.instanceCount = maxParticles;
  return geometry;
}

export class WindParticles {
  constructor({ renderer, radius, params }) {
    this.renderer = renderer;
    this.radius = radius;
    this.params = params;
    this.rasterReady = false;
    this.initialized = false;
    this.failed = false;
    this.available = true;

    this.config = getWindTierConfig();
    this.bands = this.config.bands;
    this.trailLen = this.config.trailLen;
    this.particlesPerRow = this.config.particlesPerRow;
    this.maxParticles = this.config.maxParticles;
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

    this.trailAccum = 0;
    this.frameCounter = 0;
    this.readIndex = 0;
    this._cameraLocal = new THREE.Vector3(0, 0, 1000);
    this._focusDir = new THREE.Vector3(0, 0, 1);
    this._sunLocal = new THREE.Vector3(1, 0, 0);

    this.fboType = pickFloatRenderTargetType(renderer);
    if (!this.fboType) {
      console.warn('WindParticles: floating-point render targets unavailable on this GPU.');
      this.failed = true;
      this.mesh = new THREE.Object3D();
      this.mesh.visible = false;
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
        uTrailLen: { value: this.trailLen },
        uParticlesPerRow: { value: this.particlesPerRow },
        uMaxParticles: { value: this.maxParticles },
        uBandEnds: { value: this.bandEnds },
        uBandWeights: { value: this.bandWeights },
        uBandMinCos: { value: this.bandMinCos },
        uFocusDir: { value: this._focusDir },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this._dummyTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 0]), 1, 1, THREE.RGBAFormat);
    this._dummyTex.needsUpdate = true;

    this.simMaterial = new THREE.ShaderMaterial({
      vertexShader: SIM_VERTEX_SHADER,
      fragmentShader: SIM_FRAGMENT_SHADER,
      uniforms: {
        uStateTex: { value: null },
        uWindTex: { value: this._dummyTex },
        uRegWindTex: { value: this._dummyTex },
        uFboSize: { value: new THREE.Vector2(this.fboWidth, this.fboHeight) },
        uWindSize: { value: new THREE.Vector2(1024, 512) },
        uRegWindSize: { value: new THREE.Vector2(1, 1) },
        uRegUvBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegEnabled: { value: 0 },
        uURange: { value: new THREE.Vector2(-25, 25) },
        uVRange: { value: new THREE.Vector2(-25, 25) },
        uTrailLen: { value: this.trailLen },
        uParticlesPerRow: { value: this.particlesPerRow },
        uMaxParticles: { value: this.maxParticles },
        uBandEnds: { value: this.bandEnds },
        uBandWeights: { value: this.bandWeights },
        uBandMinCos: { value: this.bandMinCos },
        uFocusDir: { value: this._focusDir },
        uDensityScale: { value: params.windDensity },
        uDt: { value: BASE_TRAIL_DT },
        uShift: { value: 1 },
        uSpeedScale: { value: params.windSpeed },
        uSeed: { value: 1 },
      },
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });

    this.simQuad = new THREE.Mesh(this.quadGeo, this.initMaterial);
    this.simScene.add(this.simQuad);

    this.renderMaterial = new THREE.ShaderMaterial({
      vertexShader: RENDER_VERTEX_SHADER,
      fragmentShader: RENDER_FRAGMENT_SHADER,
      uniforms: {
        uStateTex: { value: this.targets[0].texture },
        uFboSize: { value: new THREE.Vector2(this.fboWidth, this.fboHeight) },
        uTrailLen: { value: this.trailLen },
        uParticlesPerRow: { value: this.particlesPerRow },
        uMaxParticles: { value: this.maxParticles },
        uBandEnds: { value: this.bandEnds },
        uBandWeights: { value: this.bandWeights },
        uBandMinCos: { value: this.bandMinCos },
        uFocusDir: { value: this._focusDir },
        uViewCullCos: { value: -1.0 },
        uDensityScale: { value: params.windDensity },
        uZoomT: { value: 1.0 },
        uRadius: { value: radius },
        uSubStep: { value: 0 },
        uLineWidthPx: { value: this.config.baseLineWidthPx },
        uViewportHeight: { value: window.innerHeight || 800 },
        uTanHalfFov: { value: Math.tan(THREE.MathUtils.degToRad(35 * 0.5)) },
        uCameraLocalPos: { value: new THREE.Vector3(0, 0, 1000) },
        uSunLocalDir: { value: new THREE.Vector3(1, 0, 0) },
        uOpacity: { value: params.windOpacity },
        uDensityAlpha: { value: 0.85 },
        uColorMode: { value: params.windStyle === 'white' ? 1 : 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });

    this.geometry = createRibbonGeometry(this.maxParticles, this.trailLen);
    this.mesh = new THREE.Mesh(this.geometry, this.renderMaterial);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
  }

  setRaster(raster) {
    if (this.failed) return;
    const { texture, width, height, metadata } = raster;
    const uCh = metadata.channels.r;
    const vCh = metadata.channels.g;

    this.simMaterial.uniforms.uWindTex.value = texture;
    this.simMaterial.uniforms.uWindSize.value.set(width, height);
    this.simMaterial.uniforms.uURange.value.set(uCh.min, uCh.max);
    this.simMaterial.uniforms.uVRange.value.set(vCh.min, vCh.max);
    this.rasterReady = true;
  }

  setRegionalRaster(raster) {
    if (this.failed) return;
    if (!raster) {
      this.clearRegionalRaster();
      return;
    }
    const u = this.simMaterial.uniforms;
    u.uRegWindTex.value = raster.texture;
    u.uRegWindSize.value.set(raster.width, raster.height);
    u.uRegUvBounds.value.set(
      raster.uvBounds[0],
      raster.uvBounds[1],
      raster.uvBounds[2],
      raster.uvBounds[3],
    );
    u.uRegEnabled.value = 1;
  }

  clearRegionalRaster() {
    if (this.failed) return;
    this.simMaterial.uniforms.uRegWindTex.value = this._dummyTex;
    this.simMaterial.uniforms.uRegEnabled.value = 0;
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

    const visDeg = visibleCapDegForCamera(camera, this.radius);

    // Target activation weights for detail bands 1..4 (band edge is always strictly off-screen)
    const targets = [
      1 - smoothstep(this.bands[1].visFull, this.bands[1].visStart, visDeg),
      1 - smoothstep(this.bands[2].visFull, this.bands[2].visStart, visDeg),
      1 - smoothstep(this.bands[3].visFull, this.bands[3].visStart, visDeg),
      1 - smoothstep(this.bands[4].visFull, this.bands[4].visStart, visDeg),
    ];

    if (instant) {
      this.bandWeights.set(targets[0], targets[1], targets[2], targets[3]);
    } else {
      // Gentle smoothing prevents any visual flash while zooming in or out rapidly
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

    // Tighten the innermost Local band cap gracefully at ultra-close coastal/port zooms (<2.5 deg)
    const localCapDeg = THREE.MathUtils.clamp(visDeg * 1.65, 0.25, this.bands[4].capDeg);
    this.bandMinCos.w = Math.cos(localCapDeg * DEG2RAD);

    // Off-screen cone cull with generous widescreen corner margin
    const cullDeg = Math.min(115, visDeg * 1.55 + 10);
    const viewCullCos = cullDeg >= 110 ? -1.0 : Math.cos(cullDeg * DEG2RAD);

    // Gentle zoom speed slowdown: conserves global speed (~0.42), ~28% calmer at very close zoom
    const dist = this._cameraLocal.length();
    const zoomT = THREE.MathUtils.clamp((dist - this.radius) / (760 - this.radius), 0, 1);
    const zoomSpeedFactor = THREE.MathUtils.lerp(0.70, 1.0, Math.pow(zoomT, 0.55));
    // Scale trail angular duration with visible cap so zoomed-in storm ribbons stay crisp instead of spanning the screen
    const visNorm = THREE.MathUtils.clamp((visDeg - 1.5) / (55 - 1.5), 0, 1);
    const trailZoomFactor = THREE.MathUtils.lerp(0.18, 1.0, Math.pow(visNorm, 0.62));

    // Only draw up to the highest currently active band
    let drawCount = this.bands[0].end;
    if (this.bandWeights.w > 0.002) drawCount = this.bands[4].end;
    else if (this.bandWeights.z > 0.002) drawCount = this.bands[3].end;
    else if (this.bandWeights.y > 0.002) drawCount = this.bands[2].end;
    else if (this.bandWeights.x > 0.002) drawCount = this.bands[1].end;

    return { visDeg, zoomT, zoomSpeedFactor, trailZoomFactor, viewCullCos, drawCount };
  }

  _initializeState(camera, parentGlobe) {
    const zoomState = this._updateZoomState(0.016, camera, parentGlobe, true);
    const effectiveSpeed = this.params.windSpeed * zoomState.zoomSpeedFactor;
    const effectiveTrailDt =
      (BASE_TRAIL_DT * zoomState.trailZoomFactor) / Math.max(0.25, Math.min(effectiveSpeed, 1.6));

    this._runPass(this.initMaterial, this.targets[0]);
    this.readIndex = 0;

    this.simMaterial.uniforms.uDensityScale.value = this.params.windDensity;
    this.simMaterial.uniforms.uDt.value = effectiveTrailDt;
    this.simMaterial.uniforms.uShift.value = 1;
    this.simMaterial.uniforms.uSpeedScale.value = effectiveSpeed;
    for (let i = 0; i < this.trailLen + 2; i++) {
      this.frameCounter += 1;
      const writeIndex = 1 - this.readIndex;
      this.simMaterial.uniforms.uStateTex.value = this.targets[this.readIndex].texture;
      this.simMaterial.uniforms.uSeed.value = (this.frameCounter * 0.61803398875) % 97.0;
      this._runPass(this.simMaterial, this.targets[writeIndex]);
      this.readIndex = writeIndex;
    }
    this.renderMaterial.uniforms.uStateTex.value = this.targets[this.readIndex].texture;
    this.initialized = true;
    this.mesh.visible = Boolean(this.params.showWind);
  }

  setAvailable(available) {
    this.available = Boolean(available);
    if (!this.available && this.mesh) this.mesh.visible = false;
  }

  update(dt, camera, sunPosition, parentGlobe) {
    if (!this.rasterReady || this.failed) return;

    if (!this.initialized) {
      this._initializeState(camera, parentGlobe);
    }

    const visible = this.available && Boolean(this.params.showWind);
    this.mesh.visible = visible;
    if (!visible) return;

    const clampedDt = Math.min(Math.max(dt, 0.001), 0.05);
    const zoomState = this._updateZoomState(clampedDt, camera, parentGlobe, false);

    const effectiveSpeed = this.params.windSpeed * zoomState.zoomSpeedFactor;
    const effectiveTrailDt =
      (BASE_TRAIL_DT * zoomState.trailZoomFactor) / Math.max(0.25, Math.min(effectiveSpeed, 1.6));

    this.trailAccum += clampedDt;
    let shift = 0;
    if (this.trailAccum >= effectiveTrailDt) {
      shift = 1;
      this.trailAccum = this.trailAccum % effectiveTrailDt;
    }

    this.frameCounter += 1;
    const writeIndex = 1 - this.readIndex;
    this.simMaterial.uniforms.uStateTex.value = this.targets[this.readIndex].texture;
    this.simMaterial.uniforms.uDensityScale.value = this.params.windDensity;
    this.simMaterial.uniforms.uDt.value = clampedDt;
    this.simMaterial.uniforms.uShift.value = shift;
    this.simMaterial.uniforms.uSpeedScale.value = effectiveSpeed;
    this.simMaterial.uniforms.uSeed.value = (this.frameCounter * 0.61803398875) % 97.0;
    this._runPass(this.simMaterial, this.targets[writeIndex]);
    this.readIndex = writeIndex;

    const u = this.renderMaterial.uniforms;
    u.uStateTex.value = this.targets[this.readIndex].texture;
    u.uSubStep.value = Math.min(1, this.trailAccum / effectiveTrailDt);
    u.uDensityScale.value = this.params.windDensity;
    u.uZoomT.value = zoomState.zoomT;
    u.uViewCullCos.value = zoomState.viewCullCos;
    u.uLineWidthPx.value = THREE.MathUtils.lerp(
      this.config.minLineWidthPx,
      this.config.baseLineWidthPx,
      1 - zoomState.zoomT,
    );
    u.uDensityAlpha.value = THREE.MathUtils.lerp(0.92, this.config.mobile ? 0.85 : 0.80, this.params.windDensity);
    u.uOpacity.value = this.params.windOpacity;
    u.uColorMode.value = this.params.windStyle === 'white' ? 1 : 0;
    u.uViewportHeight.value = window.innerHeight || 800;
    u.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    u.uCameraLocalPos.value.copy(this._cameraLocal);

    this._sunLocal.copy(sunPosition);
    parentGlobe.worldToLocal(this._sunLocal).normalize();
    u.uSunLocalDir.value.copy(this._sunLocal);

    this.geometry.instanceCount = zoomState.drawCount;
  }

  dispose() {
    if (this.failed) return;
    this.targets.forEach(rt => rt.dispose());
    this.quadGeo.dispose();
    this.initMaterial.dispose();
    this.simMaterial.dispose();
    this.renderMaterial.dispose();
    this.geometry.dispose();
  }
}
