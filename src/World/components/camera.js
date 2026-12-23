import { PerspectiveCamera } from 'three';

const EARTH_R = 6.371;
const SCALE = 100;
const DISTCAM = EARTH_R * 2 * SCALE;

function createCamera(lat, lon, dist = DISTCAM) {
  // near=0.15 lets users zoom down to coastal/city altitudes without clipping wind or isobar shells
  const camera = new PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.15, 15000);
  const [x, y, z] = calcPosFromLatLonRad(lat, lon, dist);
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

export { createCamera, calcPosFromLatLonRad, DISTCAM };
