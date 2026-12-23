import * as THREE from 'three';
import { isMobileDevice } from '../systems/deviceTier.js';

const ISOBAR_VERTEX_SHADER = `
precision highp float;

uniform vec3 uCameraLocalPos;

varying vec3 vPosLocal;
varying float vNdotV;

void main() {
  vPosLocal = position;
  vec3 nLocal = normalize(position);
  vNdotV = dot(nLocal, normalize(uCameraLocalPos - position));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const ISOBAR_FRAGMENT_SHADER = `
precision highp float;

const float ISO_PI = 3.141592653589793;
const float ISO_TWO_PI = 6.283185307179586;

uniform sampler2D uMeteoTex;
uniform vec2 uMeteoSize;
uniform vec2 uMslRangePa;
uniform float uIntervalHpa;
uniform float uOpacity;
uniform float uColorMode;
uniform vec3 uSunLocalDir;

varying vec3 vPosLocal;
varying float vNdotV;

vec2 sphereToMeteoUv(vec3 p) {
  float lat = asin(clamp(p.y, -1.0, 1.0));
  float u = fract(atan(p.z, -p.x) / ISO_TWO_PI);
  float v = lat / ISO_PI + 0.5;
  float texU = u + 0.5 / uMeteoSize.x;
  float texV = mix(0.5 / uMeteoSize.y, 1.0 - 0.5 / uMeteoSize.y, v);
  return vec2(texU, texV);
}

// 9-tap bilinear Gaussian filter eliminates 8-bit B-channel quantization steps (~0.55 hPa)
float sampleSmoothMslHpa(vec3 p) {
  vec2 uv = sphereToMeteoUv(p);
  vec2 stepUv = 1.35 / uMeteoSize;
  float minV = 0.5 / uMeteoSize.y;
  float maxV = 1.0 - minV;

  float vM = clamp(uv.y - stepUv.y, minV, maxV);
  float v0 = uv.y;
  float vP = clamp(uv.y + stepUv.y, minV, maxV);

  float s = 0.0;
  s += texture2D(uMeteoTex, vec2(uv.x - stepUv.x, vM)).b * 1.0;
  s += texture2D(uMeteoTex, vec2(uv.x,            vM)).b * 2.0;
  s += texture2D(uMeteoTex, vec2(uv.x + stepUv.x, vM)).b * 1.0;

  s += texture2D(uMeteoTex, vec2(uv.x - stepUv.x, v0)).b * 2.0;
  s += texture2D(uMeteoTex, vec2(uv.x,            v0)).b * 4.0;
  s += texture2D(uMeteoTex, vec2(uv.x + stepUv.x, v0)).b * 2.0;

  s += texture2D(uMeteoTex, vec2(uv.x - stepUv.x, vP)).b * 1.0;
  s += texture2D(uMeteoTex, vec2(uv.x,            vP)).b * 2.0;
  s += texture2D(uMeteoTex, vec2(uv.x + stepUv.x, vP)).b * 1.0;

  float mslNorm = s / 16.0;
  return mix(uMslRangePa.x, uMslRangePa.y, mslNorm) * 0.01;
}

// Pressure tint (zero green): cool blue lows (<1004 hPa) -> white (1013 hPa) -> warm amber highs (>1024 hPa)
vec3 pressurePalette(float hpa) {
  vec3 cDeepLow = vec3(0.45, 0.68, 1.00);
  vec3 cLow     = vec3(0.72, 0.84, 1.00);
  vec3 cNeutral = vec3(0.95, 0.96, 0.98);
  vec3 cHigh    = vec3(1.00, 0.82, 0.56);

  vec3 col = mix(cDeepLow, cLow, smoothstep(955.0, 995.0, hpa));
  col = mix(col, cNeutral, smoothstep(995.0, 1013.0, hpa));
  col = mix(col, cHigh, smoothstep(1016.0, 1034.0, hpa));
  return col;
}

float contourMask(float phase, float widthPx, float minFw) {
  float distToLine = abs(fract(phase - 0.5) - 0.5);
  float fw = max(fwidth(phase), 1e-5);
  float pxDist = distToLine / fw;
  float line = 1.0 - smoothstep(widthPx * 0.5 - 0.65, widthPx * 0.5 + 0.65, pxDist);
  float gradGuard = smoothstep(minFw, minFw * 4.0, fw);
  return line * gradGuard;
}

void main() {
  if (vNdotV <= 0.0) discard;

  vec3 p = normalize(vPosLocal);
  float poleFade = smoothstep(0.9997, 0.996, abs(p.y));
  float horizonFade = smoothstep(0.02, 0.24, vNdotV);
  if (poleFade * horizonFade < 0.01) discard;

  float mslHpa = sampleSmoothMslHpa(p);

  float minorPhase = mslHpa / uIntervalHpa;
  // Clean major contours aligned to 1000 hPa: 10 hPa for 2.5, 20 hPa for 5 and 10
  float majorInterval = uIntervalHpa > 7.5 ? 20.0 : uIntervalHpa * 4.0;
  float majorPhase = mslHpa / majorInterval;

  float minorLine = contourMask(minorPhase, 0.95, 0.0008);
  float majorLine = contourMask(majorPhase, 1.65, 0.0003);
  float minorHalo = contourMask(minorPhase, 2.25, 0.0008);
  float majorHalo = contourMask(majorPhase, 3.25, 0.0003);

  float lineMask = max(minorLine * 0.62, majorLine);
  float haloMask = max(minorHalo * 0.35, majorHalo * 0.55);
  float totalMask = max(lineMask, haloMask);
  if (totalMask < 0.01) discard;

  float sunAmt = smoothstep(-0.22, 0.25, dot(p, normalize(uSunLocalDir)));
  float lightFactor = mix(0.55, 1.0, sunAmt);

  vec3 baseColor = uColorMode > 0.5
    ? pressurePalette(mslHpa)
    : mix(vec3(0.88, 0.92, 0.97), vec3(1.0, 1.0, 1.0), majorLine);

  // Subtle dark cartographic casing behind the bright contour improves contrast over land & snow
  vec3 casingColor = vec3(0.02, 0.04, 0.08);
  float fgRatio = lineMask / max(totalMask, 1e-4);
  vec3 finalColor = mix(casingColor, baseColor * lightFactor, fgRatio);
  float alpha = clamp(totalMask * uOpacity * poleFade * horizonFade, 0.0, 1.0);

  gl_FragColor = vec4(finalColor, alpha);
}
`;

export class PressureIsobars {
  constructor({ radius, params }) {
    this.params = params;
    this.ready = false;
    this.hasMsl = false;
    this._cameraLocal = new THREE.Vector3();
    this._sunLocal = new THREE.Vector3(1, 0, 0);

    const mobile = isMobileDevice();
    this.geometry = new THREE.SphereBufferGeometry(radius, mobile ? 64 : 96, mobile ? 48 : 64);
    this.material = new THREE.ShaderMaterial({
      vertexShader: ISOBAR_VERTEX_SHADER,
      fragmentShader: ISOBAR_FRAGMENT_SHADER,
      extensions: { derivatives: true },
      uniforms: {
        uMeteoTex: { value: null },
        uMeteoSize: { value: new THREE.Vector2(1024, 512) },
        uMslRangePa: { value: new THREE.Vector2(92000, 106000) },
        uIntervalHpa: { value: Number(params.isobarInterval) || 5 },
        uOpacity: { value: params.isobarOpacity },
        uColorMode: { value: params.isobarStyle === 'pressure' ? 1 : 0 },
        uCameraLocalPos: { value: new THREE.Vector3(0, 0, 1000) },
        uSunLocalDir: { value: new THREE.Vector3(1, 0, 0) },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.FrontSide,
      blending: THREE.NormalBlending,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
  }

  setRaster(raster) {
    const { texture, width, height, metadata } = raster;
    const mslCh = metadata?.channels?.b;
    if (!mslCh) {
      this.hasMsl = false;
      this.mesh.visible = false;
      return;
    }
    const u = this.material.uniforms;
    u.uMeteoTex.value = texture;
    u.uMeteoSize.value.set(width, height);
    u.uMslRangePa.value.set(mslCh.min, mslCh.max);
    this.hasMsl = true;
    this.ready = true;
    this.mesh.visible = Boolean(this.params.showIsobars);
  }

  update(camera, sunPosition, parentGlobe) {
    if (!this.ready || !this.hasMsl) {
      this.mesh.visible = false;
      return;
    }
    const visible = Boolean(this.params.showIsobars);
    this.mesh.visible = visible;
    if (!visible) return;

    const u = this.material.uniforms;
    u.uIntervalHpa.value = Number(this.params.isobarInterval) || 5;
    u.uOpacity.value = this.params.isobarOpacity;
    u.uColorMode.value = this.params.isobarStyle === 'pressure' ? 1 : 0;

    this._cameraLocal.copy(camera.position);
    parentGlobe.worldToLocal(this._cameraLocal);
    u.uCameraLocalPos.value.copy(this._cameraLocal);

    this._sunLocal.copy(sunPosition);
    parentGlobe.worldToLocal(this._sunLocal).normalize();
    u.uSunLocalDir.value.copy(this._sunLocal);
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
