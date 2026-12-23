# the.earth.meteo

Interactive 3D Earth meteorology viewer built with Three.js and custom WebGL/GLSL shaders, featuring GPU-advected 10 m wind streamlines and real-time shader-drawn mean sea-level pressure isobars locked directly to the globe surface.

## Features

- **Globe-locked 3D GPU wind streamlines** (`src/World/components/windParticles.js`):
  - Power-of-2 ping-pong floating-point FBO running RK2 tangent-plane advection directly on the unit sphere (`R2` progressive quasirandom seeding covers both hemispheres uniformly at any particle count).
  - Instanced 3D ribbons attached to the globe mesh — rotating or zooming never resets, blurs, or smears the trails.
  - **Zoom-adaptive 5-band particle pyramid** (`src/World/components/windConfig.js`): 50,000 global particles plus 50,000 focus-cap detail particles (desktop; 8,192 + 8,192 on mobile) across overlapping regional/basin/coastal/local bands. Zooming in spawns additional streamlines smoothly inside the viewport without resetting the field; zooming out fades detail bands progressively with zero blobs.
  - Gentle zoom-adaptive advection speed (`0.42` global default, subtly calmer at coastal zoom for readability) and zero-green speed palette (`white → blue → yellow → orange → red`).
- **Real-time astronomical Sun & terminator** (`src/World/components/sun.js`):
  - Computes the exact subsolar `(lat, lon)` from UTC Julian Date, solar ecliptic longitude, obliquity, right ascension, declination, and GMST (`< 0.01°` accuracy) so sunrise and sunset match real-world time on reload (`?time=ISO` supported for testing).
- **Shader pressure isobars** (`src/World/components/pressureIsobars.js`):
  - Reads mean sea-level pressure (`msl`) from the shared meteo raster's `B` channel with a 9-tap bilinear Gaussian filter to eliminate 8-bit quantization steps.
  - Constant screen-space pixel width via `fwidth()` in 3D sphere coordinates (zero antimeridian seam, zero polar pinching), with configurable interval (`2.5 / 5 / 10 hPa`), bold major contours (`10` or `20 hPa`, always aligned on `1000 hPa`), dark cartographic casing, and `Classic` / `Pressure` styles.
- **Live Copernicus Marine (CMEMS) NRT wind source toggle** (`src/World/systems/cmemsRaster.js`):
  - Zero-backend live hourly global 10 m wind directly from Copernicus Marine `teroWmts` (`WIND_GLO_PHY_L4_NRT_012_004/cmems_obs-wind_glo_phy_nrt_l4_0.125deg_PT1H_202207`) via `EPSG:4326@2x` (`1024×512` desktop) / `EPSG:4326` (`512×256` mobile) `STYLE=cmap:gray,range:-25/25`, inverted through a calibrated CIELAB `L*` LUT (`< 0.15 m/s` accuracy) into the same `THREE.DataTexture` pipeline.
- **Compact 4-channel RGBA meteorological raster** (`scripts/meteo-to-rgba.py`, `src/World/systems/meteoRaster.js`):
  - Packs `R = u10`, `G = v10`, `B = msl`, `A = precip` into one lossless Paeth-filtered 8-bit RGBA PNG (~715 KiB at `1024×512`) with exact quantization metadata stored in an embedded PNG `tEXt` chunk (`meteo` key).
  - Pure-JS PNG decoder (`DecompressionStream('deflate')`) builds a raw non-premultiplied `THREE.DataTexture` so dry pixels (`A = 0`) never corrupt `R/G/B`.
- **Dynamic Esri satellite imagery & mobile-ready renderer**:
  - Zoom-dependent Esri World Imagery + terrain hillshade atlas, direct single-pass WebGL rendering, procedural GLSL starfield on mobile, and lazy-loaded clouds.

## Development

```bash
npm install
npm run dev
```

Build and preview:

```bash
npm run build
npm run preview
```

## Generating a meteo RGBA raster from ERA5

```bash
python scripts/meteo-to-rgba.py \
  --instant era5_instant.nc \
  --precip era5_precip.grib \
  --time 2020-02-09T12:00:00 \
  --width 1024 --height 512 \
  -o public/textures/meteo/era5_20200209_12z_uvpp.png
```

Or download 1 day directly via `meteo` / CDS:

```bash
python scripts/meteo-to-rgba.py --download-era5 20200209 --hour 12 \
  -o public/textures/meteo/era5_20200209_12z_uvpp.png
```

## URL query overrides

- `?source=cmems` / `?source=era5` — start directly on live Copernicus Marine NRT wind or ERA5 Storm Ciara
- `?lat=40&lon=14&dist=340` — initial camera latitude, longitude, and distance
- `?time=2026-06-21T18:00:00Z` — override UTC timestamp for Sun / sunrise-sunset terminator (defaults to live UTC clock)
- `?density=0.5` — initial wind field density scale (`0.2`–`1.0`)
- `?mobile=1` / `?mobile=0` — force mobile or desktop tier
