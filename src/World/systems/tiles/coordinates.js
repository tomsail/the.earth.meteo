import * as THREE from 'three';
import { MAX_ATLAS_TILES, TILE_SIZE } from './config.js';

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const worldPoint = new THREE.Vector3();
const worldCenter = new THREE.Vector3();
const worldScale = new THREE.Vector3();

function latitudeToY(latitude, zoom) {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, latitude));
  const radians = THREE.MathUtils.degToRad(clamped);
  const mercator = 0.5 - Math.log(Math.tan(Math.PI / 4 + radians / 2)) / (2 * Math.PI);
  return mercator * 2 ** zoom;
}

function pointToTile(point, globe, zoom) {
  const local = globe.worldToLocal(point.clone()).normalize();
  const latitude = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(local.y, -1, 1)));
  let u = Math.atan2(local.z, -local.x) / (2 * Math.PI);
  if (u < 0) u += 1;

  return {
    x: u * 2 ** zoom,
    y: latitudeToY(latitude, zoom),
  };
}

export function zoomForCamera(camera, globe, viewportHeight, source, mobile = false) {
  globe.getWorldPosition(worldCenter);
  globe.getWorldScale(worldScale);
  const radius = globe.geometry.parameters.radius * worldScale.x;
  const distance = camera.position.distanceTo(worldCenter);
  const altitude = Math.max(distance - radius, radius * 0.0001);
  const visibleSpan = Math.min(
    2 * radius,
    2 * altitude * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)),
  );

  // Desktop uses HiDPI-aware full resolution without the -1 penalty for crisp coastal/city detail
  const dpr = mobile ? 1 : Math.min(window.devicePixelRatio || 1, 2);
  const detail = mobile ? Math.min(viewportHeight, 960) : Math.min(viewportHeight * dpr, 2200);
  const rawZoom = Math.log2((2 * Math.PI * radius * detail) / (TILE_SIZE * visibleSpan));
  const zoom = mobile ? Math.round(rawZoom) - 1 : Math.round(rawZoom);

  return THREE.MathUtils.clamp(zoom, source.minZoom, source.maxZoom);
}

export function visibleRegion(
  camera,
  globe,
  zoom,
  viewport,
  maxTiles = MAX_ATLAS_TILES,
  { padding = 0.35, maxTextureSize = 4096, tileSize = TILE_SIZE } = {},
) {
  globe.updateWorldMatrix(true, false);
  globe.getWorldPosition(worldCenter);
  globe.getWorldScale(worldScale);
  const radius = globe.geometry.parameters.radius * worldScale.x;
  const sphere = new THREE.Sphere(worldCenter, radius);
  const count = 2 ** zoom;
  const samples = [];
  const grid = [-1, -0.5, 0, 0.5, 1];

  for (const y of grid) {
    for (const x of grid) {
      ndc.set(x, y);
      raycaster.setFromCamera(ndc, camera);
      if (raycaster.ray.intersectSphere(sphere, worldPoint)) {
        samples.push(pointToTile(worldPoint, globe, zoom));
      }
    }
  }

  if (!samples.length) return null;

  const center = samples.reduce((closest, sample) => {
    const distance = Math.abs(sample.x - count / 2) + Math.abs(sample.y - count / 2);
    return !closest || distance < closest.distance ? { sample, distance } : closest;
  }, null).sample;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const sample of samples) {
    const wrappedX = center.x + THREE.MathUtils.euclideanModulo(sample.x - center.x + count / 2, count) - count / 2;
    minX = Math.min(minX, wrappedX);
    maxX = Math.max(maxX, wrappedX);
    minY = Math.min(minY, sample.y);
    maxY = Math.max(maxY, sample.y);
  }

  const x = Math.floor(minX - padding);
  let width = Math.min(count, Math.ceil(maxX + padding) - x);
  const y = Math.max(0, Math.floor(minY - padding));
  const maxYTile = Math.min(count - 1, Math.ceil(maxY + padding));
  let height = maxYTile - y + 1;

  const exceedsAtlas = width * height > maxTiles
    || width * tileSize > maxTextureSize
    || height * tileSize > maxTextureSize;

  if (exceedsAtlas && zoom > 0) {
    return visibleRegion(camera, globe, zoom - 1, viewport, maxTiles, {
      padding,
      maxTextureSize,
      tileSize,
    });
  }

  width = Math.max(1, width);
  height = Math.max(1, height);
  return { z: zoom, x, y, width, height, key: `${zoom}/${x}/${y}/${width}/${height}` };
}

export function wrappedTileX(x, zoom) {
  return THREE.MathUtils.euclideanModulo(x, 2 ** zoom);
}
