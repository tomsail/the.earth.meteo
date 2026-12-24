import { isMobileDevice } from '../systems/deviceTier.js';

// Global wave crest colors — change to e.g. '#00f000' (green), '#000000' (black), '#7a7a7a' (gray), or '#ffffff' (white)
export const WAVE_CREST_COLOR = {
  calm: '#00f000',    // crest color in calm seas (low Hm0)
  storm: '#00f000',   // crest color in rough/storm seas (high Hm0)
  casing: 'auto',     // 'auto' (dark halo for light crests, soft light halo for dark/black crests) or '#rrggbb'
  casingOpacity: 0.32,
};

// Hm0 (meters) cutoffs controlling wave crest color blend, size, brightness, and propagation speed
export const WAVE_CREST_CUTS = {
  colorMinHm0: 0.6,
  colorMaxHm0: 5.5,
  sizeMinHm0: 0.25,
  sizeMaxHm0: 8.5,
  brightRefHm0: 6.5,
  brightMin: 0.16,
  brightGamma: 0.80,
  speedRefHm0: 7.5,
};

// 7-stop Hm0 significant wave height colormap & cuts (meters) — drives BOTH the 3D shader and #wave-legend
export const WAVE_HEIGHT_STOPS = [
  { hm0: 0.0,  color: '#241466' },
  { hm0: 1.0,  color: '#1a52d6' },
  { hm0: 2.5,  color: '#12b3a8' },
  { hm0: 4.5,  color: '#4dcc40' },
  { hm0: 7.0,  color: '#f5bd1a' },
  { hm0: 10.0, color: '#db1f24' },
  { hm0: 14.0, color: '#b81fa8' },
];

const WAVE_TIERS = {
  desktop: {
    fboWidth: 256,
    fboHeight: 256, // exact power-of-2 FBO (65,536 slots; 49,152 active across 5 zoom bands)
    bands: [
      { name: 'global',   count: 24576, capDeg: 180, visStart: 999, visFull: 999 },
      { name: 'regional', count:  9216, capDeg: 48,  visStart: 46,  visFull: 26  },
      { name: 'basin',    count:  6912, capDeg: 21,  visStart: 20,  visFull: 11  },
      { name: 'coastal',  count:  4608, capDeg: 9.0, visStart: 8.5, visFull: 4.5 },
      { name: 'local',    count:  3840, capDeg: 3.6, visStart: 3.4, visFull: 1.5 },
    ],
    crestScalePx: 1.0,
  },
  mobile: {
    fboWidth: 128,
    fboHeight: 128, // exact power-of-2 FBO (16,384 slots; 12,288 active across 5 zoom bands)
    bands: [
      { name: 'global',   count: 6144, capDeg: 180, visStart: 999, visFull: 999 },
      { name: 'regional', count: 2304, capDeg: 48,  visStart: 46,  visFull: 26  },
      { name: 'basin',    count: 1728, capDeg: 21,  visStart: 20,  visFull: 11  },
      { name: 'coastal',  count: 1152, capDeg: 9.0, visStart: 8.5, visFull: 4.5 },
      { name: 'local',    count:  960, capDeg: 3.6, visStart: 3.4, visFull: 1.5 },
    ],
    crestScalePx: 0.82,
  },
};

export function getWaveTierConfig() {
  const mobile = isMobileDevice();
  const base = mobile ? WAVE_TIERS.mobile : WAVE_TIERS.desktop;
  let offset = 0;
  const bands = base.bands.map(b => {
    const start = offset;
    offset += b.count;
    return { ...b, start, end: offset };
  });
  return { ...base, mobile, bands, maxCrests: offset };
}
