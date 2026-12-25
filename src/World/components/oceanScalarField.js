import * as THREE from 'three';
import { isMobileDevice } from '../systems/deviceTier.js';

const STOP_COUNT = 7;

export const OCEAN_SCALAR_PALETTES = {
  temperature: {
    units: '°C',
    min: -2.0,
    max: 34.0,
    stops: [
      { v: -2.0, color: '#1b1464' },
      { v:  4.0, color: '#1948b8' },
      { v: 10.0, color: '#1896c9' },
      { v: 16.0, color: '#38b878' },
      { v: 22.0, color: '#f2c424' },
      { v: 28.0, color: '#e64d19' },
      { v: 33.0, color: '#940b24' },
    ],
    ticks: [-2, 6, 14, 22, 32],
  },
  salinity: {
    units: 'PSU',
    min: 30.0,
    max: 39.0,
    stops: [
      { v: 30.0, color: '#1b1854' },
      { v: 32.0, color: '#22469c' },
      { v: 33.5, color: '#1c7ea6' },
      { v: 35.0, color: '#2aa88b' },
      { v: 36.5, color: '#86c957' },
      { v: 38.0, color: '#e6d845' },
      { v: 39.0, color: '#fff2a8' },
    ],
    ticks: [30, 32.5, 35, 37, 39],
  },
};

export function getPaletteForOcean(kind, region = null) {
  const base = OCEAN_SCALAR_PALETTES[kind];
  if (!base) return null;
  if (kind === 'salinity' && region && region.salinityRange) {
    const [rMin, rMax] = region.salinityRange;
    const baseColors = base.stops.map(s => s.color);
    const stops = baseColors.map((color, idx) => ({
      v: rMin + ((rMax - rMin) * idx) / (baseColors.length - 1),
      color,
    }));
    return {
      units: base.units,
      min: rMin,
      max: rMax,
      stops,
      ticks: region.salinityTicks || [rMin, (rMin + rMax) * 0.5, rMax],
    };
  }
  return base;
}

const VERTEX_SHADER = `
varying vec3 vLocalPos;
void main() {
  vLocalPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;

const float OCEAN_PI = 3.141592653589793;
const float OCEAN_TWO_PI = 6.283185307179586;

uniform sampler2D uScalarTex;
uniform sampler2D uRegScalarTex;
uniform vec2 uTexSize;
uniform vec2 uRegTexSize;
uniform vec4 uRegUvBounds;
uniform vec4 uRegDomainBounds;
uniform float uRegEnabled;
uniform vec2 uValueRange;    // global (min, max)
uniform vec2 uRegValueRange; // regional (min, max)
uniform float uOpacity;
uniform vec3 uSunLocalDir;
uniform float uStops[${STOP_COUNT}];
uniform vec3 uColors[${STOP_COUNT}];

varying vec3 vLocalPos;

vec3 samplePalette(float val) {
  vec3 col = uColors[0];
  col = mix(col, uColors[1], smoothstep(uStops[0], uStops[1], val));
  col = mix(col, uColors[2], smoothstep(uStops[1], uStops[2], val));
  col = mix(col, uColors[3], smoothstep(uStops[2], uStops[3], val));
  col = mix(col, uColors[4], smoothstep(uStops[3], uStops[4], val));
  col = mix(col, uColors[5], smoothstep(uStops[4], uStops[5], val));
  col = mix(col, uColors[6], smoothstep(uStops[5], uStops[6], val));
  return col;
}

void main() {
  vec3 p = normalize(vLocalPos);
  float lat = asin(clamp(p.y, -1.0, 1.0));
  vec2 gUv = vec2(fract(atan(p.z, -p.x) / OCEAN_TWO_PI), lat / OCEAN_PI + 0.5);

  vec4 s;
  vec2 range = uValueRange;
  bool usedReg = false;

  if (uRegEnabled > 0.5) {
    bool inDomain =
      gUv.x >= uRegDomainBounds.x && gUv.x <= uRegDomainBounds.z &&
      gUv.y >= uRegDomainBounds.y && gUv.y <= uRegDomainBounds.w;
    if (inDomain) {
      vec2 span = max(uRegUvBounds.zw - uRegUvBounds.xy, vec2(1e-5));
      vec2 rUv = (gUv - uRegUvBounds.xy) / span;
      vec2 clamped = clamp(rUv, 0.5 / uRegTexSize, 1.0 - 0.5 / uRegTexSize);
      s = texture2D(uRegScalarTex, clamped);
      range = uRegValueRange;
      usedReg = true;
    }
  }

  if (!usedReg) {
    vec2 texUv = vec2(gUv.x + 0.5 / uTexSize.x, mix(0.5 / uTexSize.y, 1.0 - 0.5 / uTexSize.y, gUv.y));
    s = texture2D(uScalarTex, texUv);
  }

  float ocean = smoothstep(0.32, 0.74, s.a);
  if (ocean < 0.01) discard;

  float normVal = clamp(s.r / max(s.a, 0.001), 0.0, 1.0);
  float val = mix(range.x, range.y, normVal);
  vec3 col = samplePalette(val);

  float sunAmt = smoothstep(-0.20, 0.22, dot(p, normalize(uSunLocalDir)));
  col *= mix(0.42, 1.0, sunAmt);

  gl_FragColor = vec4(col, ocean * uOpacity);
}
`;

export function renderOceanLegendBar(palette) {
  const bar = document.querySelector('#ocean-legend .ocean-legend-bar');
  const ticks = document.querySelector('#ocean-legend .legend-ticks');
  if (!palette) return;

  const { stops, ticks: tickVals, units } = palette;
  const minV = stops[0].v;
  const maxV = stops[stops.length - 1].v;
  const span = Math.max(maxV - minV, 1e-4);

  if (bar) {
    const css = stops.map(s => `${s.color} ${Math.round(((s.v - minV) / span) * 100)}%`);
    bar.style.background = `linear-gradient(90deg, ${css.join(', ')})`;
  }
  if (ticks) {
    const fmt = v => (Number.isInteger(v) ? String(v) : v.toFixed(1));
    ticks.textContent = '';
    tickVals.forEach((v, idx) => {
      const el = document.createElement('span');
      el.textContent = idx === tickVals.length - 1 ? `${fmt(v)} ${units}` : fmt(v);
      ticks.appendChild(el);
    });
  }
}

export class OceanScalarField {
  constructor({ radius, params }) {
    this.params = params;
    this.activeKind = null;
    this.rasterReady = false;
    this._sunLocal = new THREE.Vector3(1, 0, 0);
    this._dummyTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
    this._dummyTex.needsUpdate = true;

    const mobile = isMobileDevice();
    const segW = mobile ? 128 : 192;
    const segH = mobile ? 96 : 128;

    this.geometry = new THREE.SphereBufferGeometry(radius, segW, segH);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uScalarTex: { value: this._dummyTex },
        uRegScalarTex: { value: this._dummyTex },
        uTexSize: { value: new THREE.Vector2(1024, 512) },
        uRegTexSize: { value: new THREE.Vector2(1, 1) },
        uRegUvBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegDomainBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
        uRegEnabled: { value: 0 },
        uValueRange: { value: new THREE.Vector2(-2, 34) },
        uRegValueRange: { value: new THREE.Vector2(-2, 34) },
        uOpacity: { value: params.oceanOpacity },
        uSunLocalDir: { value: new THREE.Vector3(1, 0, 0) },
        uStops: { value: new Array(STOP_COUNT).fill(0) },
        uColors: { value: Array.from({ length: STOP_COUNT }, () => new THREE.Color('#ffffff')) },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      blending: THREE.NormalBlending,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;

    if (typeof window !== 'undefined') {
      window.OCEAN_SCALAR_PALETTES = OCEAN_SCALAR_PALETTES;
    }
  }

  _applyPalette(pal) {
    if (!pal) return;
    const stopsU = this.material.uniforms.uStops.value;
    const colsU = this.material.uniforms.uColors.value;
    for (let i = 0; i < STOP_COUNT; i++) {
      const s = pal.stops[Math.min(i, pal.stops.length - 1)];
      stopsU[i] = s.v;
      colsU[i].set(s.color);
    }
  }

  setRaster(raster, region = null) {
    const { texture, width, height, metadata } = raster;
    const kind = metadata.kind;
    const pal = getPaletteForOcean(kind, region);
    if (!pal) return;

    this.activeKind = kind;
    this.material.uniforms.uScalarTex.value = texture;
    this.material.uniforms.uTexSize.value.set(width, height);
    this.material.uniforms.uValueRange.value.set(metadata.min, metadata.max);
    this._applyPalette(pal);
    this.rasterReady = true;
  }

  setRegionalRaster(raster, region = null) {
    if (!raster) {
      this.clearRegionalRaster();
      return;
    }
    const { texture, width, height, uvBounds, domainUvBounds, metadata } = raster;
    const dom = domainUvBounds || uvBounds;
    this.material.uniforms.uRegScalarTex.value = texture;
    this.material.uniforms.uRegTexSize.value.set(width, height);
    this.material.uniforms.uRegUvBounds.value.set(uvBounds[0], uvBounds[1], uvBounds[2], uvBounds[3]);
    this.material.uniforms.uRegDomainBounds.value.set(dom[0], dom[1], dom[2], dom[3]);
    this.material.uniforms.uRegValueRange.value.set(metadata.min, metadata.max);
    this.material.uniforms.uRegEnabled.value = 1;
    this._applyPalette(getPaletteForOcean(metadata.kind, region));
  }

  clearRegionalRaster() {
    this.material.uniforms.uRegScalarTex.value = this._dummyTex;
    this.material.uniforms.uRegEnabled.value = 0;
    if (this.activeKind) {
      this._applyPalette(getPaletteForOcean(this.activeKind, null));
    }
  }

  update(sunPosition, parentGlobe) {
    const shouldShow =
      this.rasterReady &&
      (this.params.oceanLayer === 'temperature' || this.params.oceanLayer === 'salinity') &&
      this.activeKind === this.params.oceanLayer;

    this.mesh.visible = shouldShow;
    if (!shouldShow) return;

    this._sunLocal.copy(sunPosition);
    parentGlobe.worldToLocal(this._sunLocal).normalize();
    this.material.uniforms.uSunLocalDir.value.copy(this._sunLocal);
    this.material.uniforms.uOpacity.value = this.params.oceanOpacity;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this._dummyTex.dispose();
  }
}
