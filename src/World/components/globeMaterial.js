import * as THREE from 'three';

function createBlackPixelTexture() {
  const data = new Uint8Array([0, 0, 0, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

export function createGlobeMaterial(params) {
  const blackTex = createBlackPixelTexture();

  const uniforms = {
    uDayAtlas: { value: null },
    uBaseDayAtlas: { value: null },
    uBaseDayEnabled: { value: 0 },
    uDayBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
    uDayZoom: { value: 0 },
    uDayEnabled: { value: 0 },
    uDayOpacity: { value: params.satelliteMix },
    uDayMap: { value: null },
    uCloudMap: { value: blackTex },
    uCloudShadowOpacity: { value: 0 },
    uCloudUvOffsetX: { value: 0 },
    uTerrainAtlas: { value: null },
    uTerrainBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
    uTerrainZoom: { value: 0 },
    uTerrainEnabled: { value: 0 },
    uTerrainStrength: { value: 1 },
    uSunDirectionView: { value: new THREE.Vector3(1, 0, 0) },
    uSunDirectionLocal: { value: new THREE.Vector3(1, 0, 0) },
    uSunIntensity: { value: params.sunLight ?? 2.2 },
    uAtmosphereIntensity: { value: params.atmosphereIntensity ?? 1.0 },
    uZoomOrbitalFactor: { value: 1.0 },
    uOceanMaskEnabled: { value: 0 },
  };

  // Disable built-in plastic Phong specular; custom physically-based lighting runs below
  const material = new THREE.MeshPhongMaterial({
    color: 0xffffff,
    specular: 0x000000,
    shininess: 1,
  });

  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader =
      `varying vec3 vLocalDir;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>\n  vLocalDir = normalize(position);`,
      );

    const helpers = `
      uniform sampler2D uDayAtlas;
      uniform sampler2D uBaseDayAtlas;
      uniform float uBaseDayEnabled;
      uniform vec4 uDayBounds;
      uniform float uDayZoom;
      uniform float uDayEnabled;
      uniform float uDayOpacity;
      uniform sampler2D uDayMap;
      uniform sampler2D uCloudMap;
      uniform float uCloudShadowOpacity;
      uniform float uCloudUvOffsetX;
      uniform sampler2D uTerrainAtlas;
      uniform vec4 uTerrainBounds;
      uniform float uTerrainZoom;
      uniform float uTerrainEnabled;
      uniform float uTerrainStrength;
      uniform vec3 uSunDirectionView;
      uniform vec3 uSunDirectionLocal;
      uniform float uSunIntensity;
      uniform float uAtmosphereIntensity;
      uniform float uZoomOrbitalFactor;
      uniform float uOceanMaskEnabled;

      varying vec3 vLocalDir;

      vec2 globeToAtlasUv(vec2 globeUv, vec4 bounds, float zoom) {
        float latitude = (globeUv.y - 0.5) * 3.141592653589793;
        float mercatorY = 0.5 - log(tan(0.7853981633974483 + latitude * 0.5)) / 6.283185307179586;
        float tileCount = exp2(zoom);
        vec2 globalTile = vec2(globeUv.x, mercatorY) * tileCount;
        float atlasCenterX = bounds.x + bounds.z * 0.5;
        globalTile.x = atlasCenterX + mod(
          globalTile.x - atlasCenterX + tileCount * 0.5,
          tileCount
        ) - tileCount * 0.5;
        vec2 atlasUv = (globalTile - bounds.xy) / bounds.zw;
        return vec2(atlasUv.x, 1.0 - atlasUv.y);
      }

      vec4 sampleAtlas(sampler2D atlas, vec2 globeUv, vec4 bounds, float zoom, float enabled) {
        vec2 atlasUv = globeToAtlasUv(globeUv, bounds, zoom);
        float inside = step(0.0, atlasUv.x) * step(atlasUv.x, 1.0)
          * step(0.0, atlasUv.y) * step(atlasUv.y, 1.0);
        vec4 tile = texture2D(atlas, atlasUv);
        tile.a *= inside * enabled;
        return tile;
      }
    `;

    shader.fragmentShader = helpers + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `
        vec4 staticDayTexel = mapTexelToLinear(vec4(texture2D(uDayMap, vUv).rgb, 1.0));
        diffuseColor.rgb = staticDayTexel.rgb;
        diffuseColor.a = 1.0;

        vec4 baseSatelliteTile = sampleAtlas(
          uBaseDayAtlas,
          vUv,
          vec4(0.0, 0.0, 1.0, 1.0),
          0.0,
          uBaseDayEnabled
        );
        vec4 satelliteTile = sampleAtlas(uDayAtlas, vUv, uDayBounds, uDayZoom, uDayEnabled);
        float detailedCoverage = satelliteTile.a;
        satelliteTile = mix(baseSatelliteTile, satelliteTile, detailedCoverage);
        satelliteTile.a = max(baseSatelliteTile.a, detailedCoverage);
        satelliteTile = mapTexelToLinear(satelliteTile);
        diffuseColor.rgb = mix(diffuseColor.rgb, satelliteTile.rgb, satelliteTile.a * uDayOpacity);

        vec4 terrainTile = sampleAtlas(uTerrainAtlas, vUv, uTerrainBounds, uTerrainZoom, uTerrainEnabled);
        float terrainShade = mix(0.56, 1.34, terrainTile.r);
        diffuseColor.rgb *= mix(1.0, terrainShade, terrainTile.a * clamp(uTerrainStrength, 0.0, 1.0));
      `,
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      'gl_FragColor = vec4( outgoingLight, diffuseColor.a );',
      `
        vec3 L = normalize(uSunDirectionView);
        vec3 V = normalize(vViewPosition);
        vec3 N_geo = normalize(vNormal);
        vec3 N_bump = normalize(normal);

        float oceanMask = specularStrength * uOceanMaskEnabled;
        // Keep ocean surface optically smooth while continents retain crisp mountain relief
        vec3 N = normalize(mix(N_bump, N_geo, oceanMask * 0.94));

        float NdotL_geo = dot(N_geo, L);
        float NdotL = dot(N, L);
        float NdotV = clamp(dot(N_geo, V), 0.0, 1.0);

        float sunVis = smoothstep(-0.14, 0.16, NdotL_geo);
        float dayDiff = max(NdotL, 0.0);
        float softTerminator = clamp((NdotL_geo + 0.12) / 1.12, 0.0, 1.0);

        // Rayleigh atmospheric path reddening along sunset/sunrise terminator
        float twilightBand = exp(-pow((NdotL_geo - 0.025) / 0.16, 2.0));
        vec3 sunColor = mix(vec3(1.03, 1.00, 0.96), vec3(1.48, 0.58, 0.22), twilightBand * 0.85);

        // Projected soft 3D cloud drop shadows onto oceans & continents below
        float cloudShadow = 1.0;
        if (uCloudShadowOpacity > 0.004) {
          vec3 pLoc = normalize(vLocalDir);
          vec3 east = normalize(vec3(pLoc.z, 0.0, -pLoc.x) + vec3(0.0, 0.0, 1e-5));
          vec3 north = cross(pLoc, east);
          vec3 sunLoc = normalize(uSunDirectionLocal);
          float shadowScale = 0.0020 / max(0.32, NdotL_geo + 0.24);
          vec2 uvHere = vec2(fract(vUv.x + uCloudUvOffsetX), vUv.y);
          vec2 uvShad = vec2(
            fract(uvHere.x + dot(sunLoc, east) * shadowScale),
            clamp(uvHere.y + dot(sunLoc, north) * shadowScale, 0.002, 0.998)
          );
          // Blue channel carries soft skirt in WeatherNext 3 precip clouds and equals R in grayscale MODIS clouds
          float cShad = smoothstep(0.10, 0.78, texture2D(uCloudMap, uvShad).b);
          cloudShadow = 1.0 - cShad * uCloudShadowOpacity * 0.58 * sunVis;
        }

        // Physical sunlit albedo + subtle sky-bounce ambient + clean cool moonlit night side
        float solarIrr = max(0.25, uSunIntensity) * 0.54;
        vec3 direct = diffuseColor.rgb * sunColor * (dayDiff * 0.94 + softTerminator * 0.08) * solarIrr * cloudShadow;
        vec3 daySkyBounce = diffuseColor.rgb * vec3(0.026, 0.052, 0.105) * sunVis * mix(0.35, 1.0, uAtmosphereIntensity);
        vec3 nightAmbient = diffuseColor.rgb * vec3(0.015, 0.025, 0.050) * (1.0 - sunVis * 0.82);

        // Two-lobe Fresnel ocean sun-glint (silky liquid sheen + tight sparkling core)
        vec3 H = normalize(L + V);
        float NdotH = max(dot(N_geo, H), 0.0);
        float fresnel = 0.025 + 0.975 * pow(1.0 - NdotV, 4.5);
        float glintCore = pow(NdotH, 240.0) * 1.05;
        float glintSheen = pow(NdotH, 28.0) * (0.045 + 0.17 * fresnel);
        vec3 glintTint = mix(vec3(1.0, 0.96, 0.89), vec3(1.0, 0.54, 0.18), twilightBand * 0.9);
        vec3 oceanSpecular = glintTint * (glintCore + glintSheen)
          * oceanMask * sunVis * cloudShadow * solarIrr * 0.36 * mix(0.22, 1.0, uZoomOrbitalFactor);

        // Subtle sunlit ocean Fresnel sky reflection (gives liquid depth across grazing seas)
        vec3 oceanSkyRefl = vec3(0.05, 0.14, 0.30) * fresnel * oceanMask * sunVis * uAtmosphereIntensity * 0.30;

        // Subtle surface aerial perspective near the limb (blends seamlessly into outer Atmosphere)
        float limbScat = pow(1.0 - NdotV, 3.4) * sunVis * uAtmosphereIntensity * uZoomOrbitalFactor;
        vec3 surfaceHazeCol = mix(vec3(0.12, 0.38, 0.86), vec3(0.95, 0.42, 0.16), twilightBand * 0.65);
        vec3 surfaceHaze = surfaceHazeCol * limbScat * 0.22 * solarIrr;

        outgoingLight = direct + daySkyBounce + nightAmbient + oceanSpecular + oceanSkyRefl + surfaceHaze;
        gl_FragColor = vec4( outgoingLight, diffuseColor.a );
      `,
    );
  };

  material.customProgramCacheKey = () => 'earth-meteo-orbital-v3';
  return { material, uniforms };
}
