import { World } from './World/World.js';

const DEFAULT_LOCATION = { lat: 38, lon: -12 };

function parseQueryLocation() {
  const query = new URLSearchParams(window.location.search);
  const qLat = parseFloat(query.get('lat'));
  const qLon = parseFloat(query.get('lon'));
  const qDist = parseFloat(query.get('dist'));
  if (Number.isFinite(qLat) && Number.isFinite(qLon)) {
    return {
      lat: qLat,
      lon: qLon,
      dist: Number.isFinite(qDist) ? qDist : undefined,
      explicit: true,
    };
  }
  return { ...DEFAULT_LOCATION, dist: undefined, explicit: false };
}

function main() {
  const initial = parseQueryLocation();
  const container = document.getElementById('scene-container');
  const world = new World(container, initial.lat, initial.lon, initial.dist);
  world.init();
  world.start();

  // Never block first render on geolocation; recenter asynchronously if user hasn't dragged yet
  if (!initial.explicit && navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      position => world.setLocation(position.coords.latitude, position.coords.longitude),
      () => {},
      { timeout: 4000, maximumAge: 300000 },
    );
  }
}

try {
  main();
} catch (error) {
  console.error(error);
  const status = document.getElementById('tile-status');
  status.textContent = 'WebGL could not start on this device.';
  status.dataset.state = 'error';
}
