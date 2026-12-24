# the.earth.meteo

Interactive 3D Earth meteorology & ocean-wave viewer built with Three.js and custom WebGL/GLSL shaders, streaming Copernicus Marine global 10 m wind and ocean wave fields directly via WMTS with a date/hour navigator and synced astronomical solar terminator.

## Features

- **Globe-locked 3D GPU wind streamlines** (`src/World/components/windParticles.js`):
  - Power-of-2 ping-pong floating-point FBO running RK2 tangent-plane advection directly on the unit sphere (`R2` progressive quasirandom seeding covers both hemispheres uniformly at any particle count).
  - Instanced 3D ribbons attached to the globe mesh — rotating, zooming, or stepping timestamps never resets, blurs, or smears the trails.
  - **Zoom-adaptive 5-band particle pyramid** (`src/World/components/windConfig.js`): 50,000 global particles plus 50,000 focus-cap detail particles (desktop; 8,192 + 8,192 on mobile) across overlapping regional/basin/coastal/local bands.
  - Gentle zoom-adaptive advection speed (`0.3` global default, `0.8` default field density) and zero-green speed palette (`white → blue → yellow → orange → red`).
- **Interchangeable ocean layers with Wind always on top** (`src/World/components/waveField.js`, `src/World/components/oceanScalarField.js`, `src/World/systems/cmemsPhysicsRaster.js`):
  - **Waves** (default): GPU-advected transverse wave-crest fronts (`#00f000` default) + `Hm0` significant wave height layer from `GLOBAL_ANALYSISFORECAST_WAV_001_027` (`Nov 2022 → 10-day forecast`) / `GLOBAL_MULTIYEAR_WAV_001_032` (`1980 → 2026`).
  - **Temperature (SST, `thetao`)** & **Salinity (SSS, `so`)**: daily surface ocean-masked color fields from `GLOBAL_ANALYSISFORECAST_PHY_001_024` (`Jun 2022 → 10-day forecast`) with automatic fallback to `GLOBAL_MULTIYEAR_PHY_001_030` (GLORYS12V1 reanalysis, `1993 → 2026`).
  - Switching `Ocean layer` swaps the ocean field, updates the `#ocean-legend` colorbar, and keeps Wind streamlines rendered cleanly on top.
- **Zoom-gated regional CMEMS model priority** (`src/World/systems/regionalModels.js`, `src/World/systems/regionalWmts.js`):
  - Zooming into a covered sea automatically prioritizes the highest-resolution regional Copernicus Marine model over Global for ocean shaders, GPU wave-crest advection, native `0.125°` wind particles, and ARCO Zarr point time series (falling back seamlessly to Global outside the domain or when zoomed out):
    - **Black Sea (`BLK`, 2.5 km)** — `BLKSEA_ANALYSISFORECAST_{WAV_007_003,PHY_007_001}` / `BLKSEA_MULTIYEAR_{WAV_007_006,PHY_007_004}` (auto-adapts brackish salinity scale `12–20 PSU`)
    - **NW European Shelf (`NWS`, 1.5 km)** — `NWSHELF_ANALYSISFORECAST_{WAV_004_014,PHY_004_013}` / `NWSHELF_MULTIYEAR_{WAV_004_015,PHY_004_009}`
    - **Baltic Sea (`BAL`, 2 km)** — `BALTICSEA_ANALYSISFORECAST_{WAV_003_010,PHY_003_006}` / `BALTICSEA_MULTIYEAR_{WAV_003_015,PHY_003_011}` (auto-adapts brackish salinity scale `2–22 PSU`)
    - **Iberia–Biscay–Ireland (`IBI`, 2.7 km)** — `IBI_ANALYSISFORECAST_{WAV_005_005,PHY_005_001}` / `IBI_MULTIYEAR_{WAV_005_006,PHY_005_002}`
    - **Mediterranean Sea (`MED`, 4.2 km)** — `MEDSEA_ANALYSISFORECAST_{WAV_006_017,PHY_006_013}` / `MEDSEA_MULTIYEAR_{WAV_006_012,PHY_006_004}`
    - **Arctic Ocean (`ARC`, 3–6 km)** — `ARCTIC_ANALYSIS_FORECAST_WAV_002_014` / `ARCTIC_ANALYSISFORECAST_PHY_002_001` / `ARCTIC_MULTIYEAR_{WAV_002_013,PHY_002_003}`
- **Tap-to-inspect full-dataset point time series & persistent map pin** (`src/World/systems/zarrClient.js`, `src/World/systems/timeseriesService.js`, `src/World/systems/pointInspector.js`):
  - Tapping/clicking any ocean point pins a high-contrast 3D-tracked target reticle connected by a slim SVG leader line to a draggable MyOcean-style chart popup streaming full ARCO `geoChunked.zarr` time series matching the active Wind + Waves/SST/SSS layers and forecast/hindcast tier.
  - Minimizing (`−`) collapses the popup while keeping the clickable pin + coordinate tag on the globe; switching ocean layers updates the extracted chart live in place.
- **Time navigator & UTC calendar** (`src/World/systems/timeControl.js`):
  - Touch- and keyboard-friendly `‹` / `›` arrows step by **1 hour** (tap, press-and-hold repeat, or keyboard `←` / `→`; `Shift+←/→` steps ±1 day; `End` jumps to latest NRT).
  - Clicking the date opens a dark UTC calendar popover with year/month selectors and a 00Z–23Z hour slider, dynamically clamped to the available CMEMS range.
- **Zoom slider & surface-safe max zoom** (`src/World/systems/zoomControl.js`, `src/World/components/camera.js`, `src/World/systems/controls.js`):
  - Left-side vertical zoom rail with `+` / `−` buttons (tap, press-and-hold, or `+` / `-` keys), draggable progress thumb, and live `z` zoom readout synced bidirectionally with mouse wheel and pinch zoom.
  - Altitude-proportional wheel zoom, 1:1 surface-locked dragging up close, dynamic `camera.near`, and a hard minimum altitude (`~5.5 km`, Esri `z15–z17` with automatic `z13` parent fallback over open ocean) strictly above both the Earth mesh and wind shell so the camera can never cross the surface.
- **Synced astronomical Sun & terminator** (`src/World/components/sun.js`):
  - Computes the exact subsolar `(lat, lon)` from UTC Julian Date (`< 0.01°` accuracy) locked to the selected wind timestamp so day/night lighting moves in sync with the wind field.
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

## URL query overrides

- `?time=2026-12-24T00:00:00Z` — start directly at a specific UTC date/hour (clamped to the available CMEMS range; syncs wind, waves, and solar terminator)
- `?ocean=waves|temperature|salinity|none` — initial ocean layer beneath Wind
- `?wind=0` / `?waves=0` / `?waveHeight=0` — initial toggles for wind streamlines, wave crests, and Hm0 magnitude layer
- `?lat=40&lon=14&dist=340` — initial camera latitude, longitude, and distance
- `?density=0.5` — initial wind field density scale (`0.2`–`1.0`)
- `?mobile=1` / `?mobile=0` — force mobile or desktop tier
