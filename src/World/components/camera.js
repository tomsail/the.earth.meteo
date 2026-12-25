import { PerspectiveCamera } from 'three';

export const EARTH_R = 6.371; // in thousands of km
export const EARTH_SCALE = 40;
export const EARTH_RADIUS = EARTH_R * EARTH_SCALE; // 254.84 world units (1 unit = 25 km)
export const WAVE_HEIGHT_RADIUS = EARTH_RADIUS * 1.00010; // 254.865 (Hm0 color field, ocean-masked)
export const WAVE_CREST_RADIUS = EARTH_RADIUS * 1.00018; // 254.886 (propagating white wave crests)
export const WIND_SHELL_RADIUS = EARTH_RADIUS * 1.00025; // 254.904 (+1.6 km, strictly outside surface)
export const CLOUDS_SHELL_RADIUS = EARTH_RADIUS * 1.0022; // 255.40 (~14 km tropopause height, fades out near surface)

// Hard camera bounds: MIN_ALTITUDE stays cleanly above both Earth surface and wind shell (~5.5 km, Esri z15-z17)
export const MIN_ALTITUDE = 0.22;
export const MIN_DISTANCE = EARTH_RADIUS + MIN_ALTITUDE; // 255.06
export const MAX_DISTANCE = 2200;
export const MAX_ALTITUDE = MAX_DISTANCE - EARTH_RADIUS;
export const DISTCAM = EARTH_R * 2 * 100; // 1274.2 default global view

export function clampCameraDistance(distance) {
  return Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, distance));
}

// Logarithmic altitude mapping: progress t in [0, 1] maps linearly to map zoom levels
export function distanceToZoomProgress(distance) {
  const alt = Math.min(MAX_ALTITUDE, Math.max(MIN_ALTITUDE, distance - EARTH_RADIUS));
  return Math.log(alt / MAX_ALTITUDE) / Math.log(MIN_ALTITUDE / MAX_ALTITUDE);
}

export function zoomProgressToDistance(progress) {
  const t = Math.min(1, Math.max(0, progress));
  return EARTH_RADIUS + MAX_ALTITUDE * Math.pow(MIN_ALTITUDE / MAX_ALTITUDE, t);
}

function createCamera(lat, lon, dist = DISTCAM) {
  const safeDist = clampCameraDistance(dist);
  const alt = safeDist - EARTH_RADIUS;
  const near = Math.min(2.0, Math.max(0.015, alt * 0.15));
  const camera = new PerspectiveCamera(35, window.innerWidth / window.innerHeight, near, 15000);
  const [x, y, z] = calcPosFromLatLonRad(lat, lon, safeDist);
  camera.position.set(x, y, z);
  return camera;
}

function calcPosFromLatLonRad(lat, lon, radius) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  const x = -(radius * Math.sin(phi) * Math.cos(theta));
  const z = radius * Math.sin(phi) * Math.sin(theta);
  const y = radius * Math.cos(phi);
  return [x, y, z];
}

export { createCamera, calcPosFromLatLonRad };
