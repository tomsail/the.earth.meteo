import * as THREE from 'three';
import { TileManager } from '../systems/tiles/TileManager.js';
import { createGlobeMaterial } from './globeMaterial.js';
import { isMobileDevice } from '../systems/deviceTier.js';
import { loadMeteoRaster } from '../systems/meteoRaster.js';
import { WindParticles } from './windParticles.js';
import { PressureIsobars } from './pressureIsobars.js';

const EARTH_R = 6.371; // in thousands of km
const SCALE = 40;
const METEO_RASTER_URL = 'textures/meteo/era5_20200209_12z_uvpp.png';
const textureLoader = new THREE.TextureLoader();

class Earth {
  constructor(params, renderer) {
    this.params = params;
    this.renderer = renderer;
    this.mobile = isMobileDevice();
    this.cloudsLoaded = false;
    this.sphereCloudsMesh = null;

    const atmoShader = {
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      lights: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.common,
        THREE.UniformsLib.lights,
      ]),
      vertexShader: [
        'varying vec3 vViewPosition;',
        'varying vec3 vNormal;',
        'void main() {',
        THREE.ShaderChunk.beginnormal_vertex,
        THREE.ShaderChunk.defaultnormal_vertex,
        '  vNormal = normalize( transformedNormal );',
        '  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );',
        '  vViewPosition = -mvPosition.xyz;',
        '  gl_Position = projectionMatrix * mvPosition;',
        '}',
      ].join('\n'),
      fragmentShader: [
        THREE.ShaderChunk.common,
        THREE.ShaderChunk.bsdfs,
        THREE.ShaderChunk.lights_pars_begin,
        THREE.ShaderChunk.lights_phong_pars_fragment,
        'void main() {',
        '  vec3 normal = normalize( -vNormal );',
        '  vec3 viewPosition = normalize( vViewPosition );',
        '  vec3 dirDiffuse = vec3( 0.0 );',
        '  #if NUM_DIR_LIGHTS > 0',
        '  for( int i = 0; i < NUM_DIR_LIGHTS; i ++ ) {',
        '    vec4 lDirection = viewMatrix * vec4( directionalLights[i].direction, 0.0 );',
        '    vec3 dirVector = normalize( lDirection.xyz );',
        '    float dotProduct = dot( viewPosition, dirVector );',
        '    dotProduct = 1.0 * max( dotProduct, 0.0 ) + (1.0 - max( -dot( normal, dirVector ), 0.0 ));',
        '    dotProduct *= dotProduct;',
        '    dirDiffuse += max( 0.5 * dotProduct, 0.0 ) * directionalLights[i].color;',
        '  }',
        '  #endif',
        '  float viewDot = abs(dot( normal, viewPosition ));',
        '  viewDot = clamp( pow( viewDot + 0.6, 10.0 ), 0.0, 1.0 );',
        '  vec3 color = vec3( 0.05, 0.09, 0.13 ) * dirDiffuse;',
        '  gl_FragColor = vec4( color, viewDot );',
        '}',
      ].join('\n'),
    };

    const earthAtmoMat = new THREE.ShaderMaterial(atmoShader);
    const globeMaterial = createGlobeMaterial(params);
    this.tileUniforms = globeMaterial.uniforms;

    const segW = this.mobile ? 64 : 96;
    const segH = this.mobile ? 48 : 64;
    this.earthGeo = new THREE.SphereBufferGeometry(EARTH_R * SCALE, segW, segH);
    this.sphereMesh = new THREE.Mesh(this.earthGeo, globeMaterial.material);

    this.loadSpec();
    this.loadTerrain();

    this.earthDay = textureLoader.load('textures/planets/earth_day_2048.jpg');
    this.earthDay.encoding = THREE.sRGBEncoding;
    if (this.mobile) {
      this.earthDay.generateMipmaps = false;
      this.earthDay.minFilter = THREE.LinearFilter;
    }
    // Setting material.map ensures Three.js defines USE_MAP / USE_UV from frame 0
    this.sphereMesh.material.map = this.earthDay;
    this.tileUniforms.uDayMap.value = this.earthDay;

    const atmoGeo = new THREE.SphereBufferGeometry(EARTH_R * SCALE * 1.03, 48, 32);
    this.sphereAtmoMesh = new THREE.Mesh(atmoGeo, earthAtmoMat);
    this.sphereAtmoMesh.renderOrder = 4;

    // Pressure isobars + GPU wind streamlines share one decoded RGBA meteo raster
    this.pressureIsobars = new PressureIsobars({
      radius: EARTH_R * SCALE * 1.0007,
      params: this.params,
    });
    this.sphereMesh.add(this.pressureIsobars.mesh);

    this.windParticles = new WindParticles({
      renderer: this.renderer,
      radius: EARTH_R * SCALE * 1.0012,
      params: this.params,
    });
    this.sphereMesh.add(this.windParticles.mesh);

    this._loadMeteoRaster();
  }

  async _loadMeteoRaster() {
    try {
      const raster = await loadMeteoRaster(METEO_RASTER_URL);
      this.meteoRaster = raster;
      this.pressureIsobars.setRaster(raster);
      this.windParticles.setRaster(raster);
    } catch (error) {
      console.error('Earth: failed to load meteo raster', error);
    }
  }

  initializeTiles(camera) {
    this.tileManager = new TileManager({
      camera,
      globe: this.sphereMesh,
      material: this.sphereMesh.material,
      uniforms: this.tileUniforms,
      renderer: this.renderer,
      params: this.params,
      statusElement: document.getElementById('tile-status'),
    });
  }

  updateTiles() {
    if (this.tileManager) this.tileManager.update();
  }

  updateSunDirection(sunPosition, camera) {
    this.tileUniforms.uSunDirectionView.value
      .copy(sunPosition)
      .normalize()
      .transformDirection(camera.matrixWorldInverse);
  }

  updateMeteo(delta, camera, sunPosition) {
    if (this.pressureIsobars) {
      this.pressureIsobars.update(camera, sunPosition, this.sphereMesh);
    }
    if (this.windParticles) {
      this.windParticles.update(delta, camera, sunPosition, this.sphereMesh);
    }
  }

  _ensureClouds() {
    if (this.cloudsLoaded || !this._scene) return;
    this.cloudsLoaded = true;
    const clouds = textureLoader.load('textures/planets/earth_clouds_2048.png');
    clouds.encoding = THREE.sRGBEncoding;
    if (this.mobile) {
      clouds.generateMipmaps = false;
      clouds.minFilter = THREE.LinearFilter;
    }
    const mat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      blending: THREE.NormalBlending,
      transparent: true,
      depthWrite: false,
      map: clouds,
    });
    const geo = new THREE.SphereBufferGeometry(EARTH_R * SCALE * 1.001, 64, 48);
    this.sphereCloudsMesh = new THREE.Mesh(geo, mat);
    this.sphereCloudsMesh.renderOrder = 2;
    this._scene.add(this.sphereCloudsMesh);
  }

  updateClouds(params) {
    if (params.showClouds) {
      this._ensureClouds();
      if (this.sphereCloudsMesh) {
        this.sphereCloudsMesh.visible = true;
        this.sphereCloudsMesh.rotation.y += params.earthRotation * 2;
        this.sphereCloudsMesh.rotation.z += params.earthRotation / 4;
      }
    } else if (this.sphereCloudsMesh) {
      this.sphereCloudsMesh.visible = false;
    }
  }

  loadSpec() {
    textureLoader.load('textures/planets/earth_specular_2048.jpg', tex => {
      tex.encoding = THREE.sRGBEncoding;
      if (this.mobile) {
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
      }
      this.sphereMesh.material.specularMap = tex;
      this.sphereMesh.material.needsUpdate = true;
    });
  }

  loadTerrain() {
    textureLoader.load('textures/planets/earth_normal_2048.jpg', tex => {
      if (this.mobile) {
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
      }
      this.sphereMesh.material.bumpMap = tex;
      this.sphereMesh.material.bumpScale = this.params.mapHeight;
      this.sphereMesh.material.needsUpdate = true;
    });
  }

  addToScene(scene) {
    this._scene = scene;
    scene.add(this.sphereMesh);
    scene.add(this.sphereAtmoMesh);
  }

  updateTextures(params, camera) {
    const dist = camera ? camera.position.length() : 800;
    // Fade 2048px low-res bump & specular maps when zoomed into high-res Esri tiles (eliminates 20 km specular blocks)
    const lowResFade = THREE.MathUtils.clamp((dist - 360) / (560 - 360), 0, 1);
    this.sphereMesh.material.bumpScale = params.mapHeight * lowResFade;
    this.sphereMesh.material.specular.setScalar(0.22 * lowResFade);
    this.tileUniforms.uTerrainStrength.value = params.mapHeight / 1.8;
  }
}

export { Earth };
