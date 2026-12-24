import * as THREE from 'three';
import { calcPosFromLatLonRad } from './camera.js';

const SUN_DISTANCE = 9000;
const SUN_CORONA_SIZE = 1800;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// Exact USNO / NOAA Astronomical Almanac subsolar (lat, lon) in degrees for any UTC Date (<0.01 deg)
export function computeSubsolarLatLon(date) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0; // days since J2000.0 (2000-01-01 12:00:00 UTC)

  const L = (((280.460 + 0.9856474 * n) % 360) + 360) % 360;
  const g = (((357.528 + 0.9856003 * n) % 360) + 360) % 360;
  const lambda = (L + 1.915 * Math.sin(g * DEG2RAD) + 0.020 * Math.sin(2 * g * DEG2RAD)) * DEG2RAD;
  const eps = (23.4393 - 0.0000004 * n) * DEG2RAD;

  const alpha = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) * RAD2DEG;
  const delta = Math.asin(Math.sin(eps) * Math.sin(lambda)) * RAD2DEG;
  const gmst = (((280.46061837 + 360.98564736629 * n) % 360) + 360) % 360;
  const lon = ((((alpha - gmst) % 360) + 540) % 360) - 180;

  return { lat: delta, lon };
}

function parseQueryTime() {
  const raw = new URLSearchParams(window.location.search).get('time');
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function createSunCoronaMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uIntensity: { value: 1.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        if (r > 1.0) discard;
        float core = exp(-r * r * 58.0);
        float innerGlow = exp(-r * 6.5) * 0.65;
        float outerHalo = pow(max(0.0, 1.0 - r), 3.2) * 0.28;
        vec3 col = vec3(1.0, 0.98, 0.92) * core
          + vec3(1.0, 0.88, 0.68) * innerGlow
          + vec3(0.65, 0.82, 1.0) * outerHalo;
        float alpha = clamp((core + innerGlow + outerHalo) * uIntensity, 0.0, 1.0);
        gl_FragColor = vec4(col * uIntensity, alpha);
      }
    `,
  });
}

class Sun {
  constructor(params) {
    this.params = params;
    this.ambient = new THREE.AmbientLight(0x333333);
    this.spotLight = new THREE.DirectionalLight(0xffffff, params.sunLight);
    this.direction = new THREE.Vector3(1, 0, 0);
    this.fixedTime = parseQueryTime();
    this.lastSyncMs = 0;

    this.coronaMaterial = createSunCoronaMaterial();
    this.source = new THREE.Mesh(
      new THREE.PlaneBufferGeometry(SUN_CORONA_SIZE, SUN_CORONA_SIZE),
      this.coronaMaterial,
    );

    this.syncToDate(this.fixedTime || new Date());
  }

  setDate(date) {
    if (!date || Number.isNaN(date.getTime())) return;
    this.fixedTime = date;
    this.syncToDate(date);
  }

  syncToDate(date) {
    const { lat, lon } = computeSubsolarLatLon(date);
    const [x, y, z] = calcPosFromLatLonRad(lat, lon, 1);
    this.subsolar = { lat, lon };
    this.direction.set(x, y, z).normalize();
    this.spotLight.position.copy(this.direction).multiplyScalar(4000);
    this.source.position.copy(this.direction).multiplyScalar(SUN_DISTANCE);
    this.lastSyncMs = performance.now();
  }

  initLight() {
    this.spotLight.castShadow = false;
    this.syncToDate(this.fixedTime || new Date());
  }

  addToScene(scene) {
    scene.add(this.ambient);
    scene.add(this.spotLight);
    scene.add(this.source);
  }

  update(params, camera) {
    if (!this.fixedTime && performance.now() - this.lastSyncMs > 15000) {
      this.syncToDate(new Date());
    }
    this.spotLight.intensity = params.sunLight;
    this.coronaMaterial.uniforms.uIntensity.value = Math.min(1.2, params.sunLight * 0.55);
    if (camera) this.source.quaternion.copy(camera.quaternion);
  }
}

export { Sun };
