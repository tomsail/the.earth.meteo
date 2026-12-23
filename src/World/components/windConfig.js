import { isMobileDevice } from '../systems/deviceTier.js';

export const WIND_TRAIL_LEN = 16; // exact power of 2 for bit-exact GPU indexing
export const WIND_DEFAULT_SPEED = 0.42; // global target speed (0.40 - 0.45)

// Single source of truth for desktop & mobile zoom-adaptive particle pyramid, FBO layout, and ribbon widths
const WIND_TIERS = {
  desktop: {
    particlesPerRow: 128, // 128 * 16 = 2048 px power-of-2 FBO width
    fboRows: 1024,        // 128 * 1024 = 131,072 FBO slots (>= maxParticles)
    // 5 overlapping mip-like zoom bands (sum = 100,000):
    // Band 0 always covers the full globe (50k); Bands 1-4 activate only when their cap edge is off-screen
    bands: [
      { name: 'global',   count: 50000, capDeg: 180, visStart: 999, visFull: 999 },
      { name: 'regional', count: 18000, capDeg: 48,  visStart: 46,  visFull: 26  },
      { name: 'basin',    count: 14000, capDeg: 21,  visStart: 20,  visFull: 11  },
      { name: 'coastal',  count: 10000, capDeg: 9.0, visStart: 8.5, visFull: 4.5 },
      { name: 'local',    count:  8000, capDeg: 3.6, visStart: 3.4, visFull: 1.5 },
    ],
    baseLineWidthPx: 4.3, // desktop ~2x crisp anti-aliased filaments
    minLineWidthPx: 3.5,
  },
  mobile: {
    particlesPerRow: 64,  // 64 * 16 = 1024 px power-of-2 FBO width
    fboRows: 256,         // 64 * 256 = 16,384 FBO slots
    bands: [
      { name: 'global',   count: 8192, capDeg: 180, visStart: 999, visFull: 999 },
      { name: 'regional', count: 3072, capDeg: 48,  visStart: 46,  visFull: 26  },
      { name: 'basin',    count: 2304, capDeg: 21,  visStart: 20,  visFull: 11  },
      { name: 'coastal',  count: 1536, capDeg: 9.0, visStart: 8.5, visFull: 4.5 },
      { name: 'local',    count: 1280, capDeg: 3.6, visStart: 3.4, visFull: 1.5 },
    ],
    baseLineWidthPx: 2.6, // mobile unchanged to preserve fill-rate
    minLineWidthPx: 2.1,
  },
};

let cachedConfig = null;

export function getWindTierConfig() {
  if (cachedConfig) return cachedConfig;

  const mobile = isMobileDevice();
  const base = mobile ? WIND_TIERS.mobile : WIND_TIERS.desktop;

  let offset = 0;
  const bands = base.bands.map(b => {
    const start = offset;
    offset += b.count;
    return Object.freeze({ ...b, start, end: offset });
  });
  const maxParticles = offset;

  let defaultDensity = 1.0;
  const qDensity = new URLSearchParams(window.location.search).get('density');
  if (qDensity !== null) {
    const parsed = Number(qDensity);
    if (Number.isFinite(parsed) && parsed > 0) {
      defaultDensity = Math.min(1.0, Math.max(0.2, parsed));
    }
  }

  cachedConfig = Object.freeze({
    ...base,
    mobile,
    bands: Object.freeze(bands),
    maxParticles,
    defaultDensity,
    defaultSpeed: WIND_DEFAULT_SPEED,
    trailLen: WIND_TRAIL_LEN,
    fboWidth: base.particlesPerRow * WIND_TRAIL_LEN,
    fboHeight: base.fboRows,
  });
  return cachedConfig;
}
