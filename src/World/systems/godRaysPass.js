import * as THREE from 'three';
import { EARTH_RADIUS } from '../components/camera.js';
import { isMobileDevice } from './deviceTier.js';

const OCCLUDER_EARTH_VERT = `
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Solid black Earth silhouette that also emits a razor-thin warm-gold backlit eclipse crescent
// right along the horizon when the Sun peeks from behind Earth's curvature.
const OCCLUDER_EARTH_FRAG = `
precision highp float;
uniform vec3 uSunDir;
uniform float uBacklit;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uSunDir);

  float NdotV = clamp(dot(N, V), 0.0, 1.0);
  float limb = pow(1.0 - NdotV, 9.5);
  float sunSide = smoothstep(-0.22, 0.35, dot(N, L));

  // Subtle diamond-ring refractive rim on the backlit limb to feed crepuscular sunrise shafts
  vec3 rim = mix(vec3(1.0, 0.68, 0.32), vec3(0.62, 0.84, 1.0), 0.22) * limb * sunSide * uBacklit * 1.35;
  gl_FragColor = vec4(rim, 1.0);
}
`;

const OCCLUDER_SUN_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const OCCLUDER_SUN_FRAG = `
precision highp float;
uniform float uIntensity;
varying vec2 vUv;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float disc = smoothstep(0.18, 0.06, r);
  float corona = exp(-r * 5.2) * 0.72 + pow(max(0.0, 1.0 - r), 3.4) * 0.25;
  vec3 col = vec3(1.0, 0.96, 0.86) * disc + vec3(1.0, 0.82, 0.56) * corona;
  gl_FragColor = vec4(col * uIntensity, 1.0);
}
`;

const GODRAYS_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

function createGodRaysFrag(samples) {
  return `
precision highp float;

const int SAMPLES = ${samples};
const float INV_SAMPLES = ${(1 / samples).toFixed(6)};

uniform sampler2D uOcclusionTex;
uniform vec2 uSunUv;
uniform float uAspect;
uniform float uIntensity;
uniform float uFacingFade;
uniform float uDecay;
uniform float uDensity;

varying vec2 vUv;

// Interleaved gradient noise eliminates radial banding even at low sample counts
float ign(vec2 px) {
  return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
}

void main() {
  if (uIntensity * uFacingFade <= 0.001) discard;

  vec2 delta = (vUv - uSunUv) * (uDensity * INV_SAMPLES);
  float jitter = ign(gl_FragCoord.xy);
  vec2 coord = vUv - delta * jitter;

  vec3 accum = vec3(0.0);
  float illumDecay = 1.0;

  for (int i = 0; i < SAMPLES; i++) {
    coord -= delta;
    // Soft bounds guard so off-screen sun rays don't smear border pixels
    vec2 inside = step(vec2(0.001), coord) * step(coord, vec2(0.999));
    float mask = inside.x * inside.y;
    vec3 samp = texture2D(uOcclusionTex, clamp(coord, 0.001, 0.999)).rgb * mask;
    accum += samp * illumDecay;
    illumDecay *= uDecay;
  }

  // Normalize energy across desktop/mobile sample counts & add subtle warm->cool radial tint
  vec2 d = (vUv - uSunUv) * vec2(uAspect, 1.0);
  float dist = length(d);
  vec3 rayTint = mix(vec3(1.0, 0.94, 0.82), vec3(0.96, 0.78, 0.56), clamp(dist * 1.15, 0.0, 1.0));
  vec3 shafts = accum * INV_SAMPLES * 2.15 * rayTint;

  // Probe live unoccluded Sun visibility right at uSunUv (drops cleanly to 0 when Earth eclipses Sun)
  float sunVis = 0.0;
  if (uSunUv.x > -0.15 && uSunUv.x < 1.15 && uSunUv.y > -0.15 && uSunUv.y < 1.15) {
    vec2 cUv = clamp(uSunUv, 0.005, 0.995);
    vec2 ox = vec2(0.012, 0.0);
    vec2 oy = vec2(0.0, 0.012);
    float s0 = dot(texture2D(uOcclusionTex, cUv).rgb, vec3(0.333));
    float s1 = dot(texture2D(uOcclusionTex, clamp(cUv + ox, 0.005, 0.995)).rgb, vec3(0.333));
    float s2 = dot(texture2D(uOcclusionTex, clamp(cUv - ox, 0.005, 0.995)).rgb, vec3(0.333));
    float s3 = dot(texture2D(uOcclusionTex, clamp(cUv + oy, 0.005, 0.995)).rgb, vec3(0.333));
    float s4 = dot(texture2D(uOcclusionTex, clamp(cUv - oy, 0.005, 0.995)).rgb, vec3(0.333));
    sunVis = clamp((s0 * 2.0 + s1 + s2 + s3 + s4) / 4.2, 0.0, 1.0);
  }

  // Crisp optical diffraction starburst + restrained horizontal anamorphic orbital streak
  vec3 flare = vec3(0.0);
  if (sunVis > 0.01) {
    float angle = atan(d.y, d.x);
    // Razor-thin natural 6-blade optical aperture diffraction spikes
    float spike6 = pow(abs(cos(angle * 3.0 + 0.42)), 140.0) * exp(-dist * 5.8);
    float spikeDiag = pow(abs(cos(angle * 3.0 - 0.55)), 220.0) * exp(-dist * 9.5) * 0.35;
    // Delicate horizontal anamorphic orbital camera flare
    float anamorphic = exp(-abs(d.y) * 72.0) * exp(-abs(d.x) * 2.5) * 0.26;
    vec3 anaCol = mix(vec3(1.0, 0.92, 0.78), vec3(0.50, 0.78, 1.0), clamp(abs(d.x) * 1.8, 0.0, 1.0));
    // Soft warm inner halo around unoccluded solar core
    float coreBloom = exp(-dist * 7.2) * 0.42;

    // Subtle secondary optical lens ghost on opposite side of frame center
    vec2 ghostPos = vec2(0.5) - (uSunUv - vec2(0.5)) * 0.52;
    float gDist = length((vUv - ghostPos) * vec2(uAspect, 1.0));
    float ghostRing = exp(-pow((gDist - 0.075) / 0.012, 2.0)) * 0.045;
    vec2 ghostPos2 = vec2(0.5) - (uSunUv - vec2(0.5)) * 0.95;
    float gDist2 = length((vUv - ghostPos2) * vec2(uAspect, 1.0));
    float ghostDisc = smoothstep(0.030, 0.0, gDist2) * 0.035;

    flare =
      vec3(1.0, 0.95, 0.85) * (spike6 * 0.58 + spikeDiag + coreBloom)
      + anaCol * anamorphic
      + vec3(0.45, 0.78, 1.0) * ghostRing
      + vec3(1.0, 0.76, 0.45) * ghostDisc;
    flare *= sunVis;
  }

  vec3 col = (shafts + flare) * uIntensity * uFacingFade;
  // Soft filmic shoulder so overlapping shafts and flare stay silky without harsh clipping
  col = col / (1.0 + col * 0.48);

  gl_FragColor = vec4(col, 1.0);
}
`;
}

export class GodRaysPass {
  constructor(renderer) {
    this.renderer = renderer;
    this.mobile = isMobileDevice();
    this.scale = this.mobile ? 0.34 : 0.5;
    this._sunNdc = new THREE.Vector3();
    this._camDir = new THREE.Vector3();
    this._toEarth = new THREE.Vector3();

    const w = Math.max(64, Math.floor(window.innerWidth * this.scale));
    const h = Math.max(64, Math.floor(window.innerHeight * this.scale));
    this.occlusionRT = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
    });

    this.occlusionScene = new THREE.Scene();
    this.occlusionScene.background = new THREE.Color(0x000000);

    this.earthUniforms = {
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uBacklit: { value: 0.0 },
    };
    const earthGeo = new THREE.SphereBufferGeometry(EARTH_RADIUS * 0.999, 64, 48);
    const earthMat = new THREE.ShaderMaterial({
      uniforms: this.earthUniforms,
      vertexShader: OCCLUDER_EARTH_VERT,
      fragmentShader: OCCLUDER_EARTH_FRAG,
    });
    this.earthOccluder = new THREE.Mesh(earthGeo, earthMat);
    this.occlusionScene.add(this.earthOccluder);

    this.sunUniforms = {
      uIntensity: { value: 1.0 },
    };
    const sunGeo = new THREE.PlaneBufferGeometry(2200, 2200);
    const sunMat = new THREE.ShaderMaterial({
      uniforms: this.sunUniforms,
      vertexShader: OCCLUDER_SUN_VERT,
      fragmentShader: OCCLUDER_SUN_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.sunOccluder = new THREE.Mesh(sunGeo, sunMat);
    this.occlusionScene.add(this.sunOccluder);

    const samples = this.mobile ? 36 : 64;
    this.postUniforms = {
      uOcclusionTex: { value: this.occlusionRT.texture },
      uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: window.innerWidth / Math.max(1, window.innerHeight) },
      uIntensity: { value: 1.0 },
      uFacingFade: { value: 0.0 },
      uDecay: { value: this.mobile ? 0.945 : 0.962 },
      uDensity: { value: 0.94 },
    };

    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.postScene = new THREE.Scene();
    const quad = new THREE.Mesh(
      new THREE.PlaneBufferGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: this.postUniforms,
        vertexShader: GODRAYS_VERT,
        fragmentShader: createGodRaysFrag(samples),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
      }),
    );
    quad.frustumCulled = false;
    this.postScene.add(quad);
  }

  resize(width, height) {
    const w = Math.max(64, Math.floor(width * this.scale));
    const h = Math.max(64, Math.floor(height * this.scale));
    this.occlusionRT.setSize(w, h);
    this.postUniforms.uAspect.value = width / Math.max(1, height);
  }

  render(camera, sun, params) {
    const strength = (params.sunRays ?? 1.0) * Math.min(1.4, (params.sunLight ?? 2.2) * 0.5);
    if (strength <= 0.005) return;

    camera.getWorldDirection(this._camDir);
    const sunDotCam = this._camDir.dot(sun.direction);
    if (sunDotCam < -0.05) return;

    this._sunNdc.copy(sun.source.position).project(camera);
    const offscreenDist = Math.hypot(this._sunNdc.x, this._sunNdc.y);
    const edgeFade = THREE.MathUtils.clamp(1.0 - (offscreenDist - 0.85) / 1.45, 0, 1);
    const facingFade = THREE.MathUtils.smoothstep(sunDotCam, -0.05, 0.28) * edgeFade;
    if (facingFade <= 0.002) return;

    // Backlit eclipse factor peaks when Earth sits between camera and Sun
    this._toEarth.copy(camera.position).negate().normalize();
    const backlit = THREE.MathUtils.smoothstep(this._toEarth.dot(sun.direction), 0.35, 0.96);

    this.earthUniforms.uSunDir.value.copy(sun.direction);
    this.earthUniforms.uBacklit.value = backlit;
    this.sunUniforms.uIntensity.value = Math.min(1.5, (params.sunLight ?? 2.2) * 0.6);
    this.sunOccluder.position.copy(sun.source.position);
    this.sunOccluder.quaternion.copy(camera.quaternion);

    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    const prevToneMapping = this.renderer.toneMapping;

    // 1) Fast half-res occlusion silhouette pass (linear, no tone mapping)
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.autoClear = true;
    this.renderer.setRenderTarget(this.occlusionRT);
    this.renderer.render(this.occlusionScene, camera);

    // 2) Additive volumetric God Rays + optical flare composite directly onto MSAA screen buffer
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = false;
    this.postUniforms.uSunUv.value.set(this._sunNdc.x * 0.5 + 0.5, this._sunNdc.y * 0.5 + 0.5);
    this.postUniforms.uIntensity.value = strength;
    this.postUniforms.uFacingFade.value = facingFade;
    this.renderer.render(this.postScene, this.postCamera);

    this.renderer.autoClear = prevAutoClear;
    this.renderer.toneMapping = prevToneMapping;
  }
}
