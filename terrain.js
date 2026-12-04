/** A small, dependency-free viewer for the supplied GMRT elevation grid. */
import { createDisplacementArrows } from './displacement-arrows.js';
import { VECTOR_MAGNIFICATION } from './station-displacement.js';
import { createTerrainFrameCache } from './terrain-frame-cache.js';
import { readArrowAppearance } from './arrow-appearance.js';
import { createMechanicsLayer } from './mechanics-layer.js';
// A near-vertical camera reveals real plate thickness without a lookAt singularity.
const MAX_CAMERA_PITCH = Math.PI / 2 - .01;
export function terrainOrbitPitch(pitch,fullOrbit=false) {
  return fullOrbit?pitch:clamp(Math.atan2(Math.sin(pitch),Math.cos(pitch)),.3,MAX_CAMERA_PITCH);
}
export function terrainOrbitFrame(yaw,pitch) {
  const cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  return {right:[cy,0,-sy],up:[-sy*sp,cp,-cy*sp],backward:[sy*cp,sp,cy*cp]};
}
export function mechanicsFraming(model) {
  const framing=model?.framing||model?.chamber;
  return framing?.center?.length===3&&Array.from(framing.center).every(Number.isFinite)?framing:null;
}
export function mechanicsCoordinateTransform(registration,terrain,verticalScale=2.4) {
  const {longitude,latitude,xyRotationDegrees=0,verticalOffsetMeters=0}=registration||{};
  if(!Number.isFinite(longitude)||Math.abs(longitude)>180||!Number.isFinite(latitude)||Math.abs(latitude)>=89.9||!Number.isFinite(xyRotationDegrees)||!Number.isFinite(verticalOffsetMeters))throw new TypeError('Mechanical model registration requires a valid longitude, latitude, rotation and vertical offset.');
  const polynomial=registration.longitudeCoefficients!==undefined||registration.latitudeCoefficients!==undefined;
  const expectedTerms=['1','x','y','x2','xy','y2','x3','x2y','xy2','y3'];
  if(polynomial&&(!(registration.inputScaleMeters>0)||!Number.isFinite(registration.inputScaleMeters)||JSON.stringify(registration.termOrder)!==JSON.stringify(expectedTerms)||![registration.longitudeCoefficients,registration.latitudeCoefficients].every(value=>value?.length===10&&Array.from(value).every(Number.isFinite))))throw new TypeError('Mechanical projection coefficients or polynomial term order are invalid.');
  const {bounds,minElevation}=terrain;
  const physicalWidth=terrain.extentMeters?.width||(bounds.east-bounds.west)*111320*Math.cos((bounds.north+bounds.south)*Math.PI/360);
  const physicalHeight=terrain.extentMeters?.height||(bounds.north-bounds.south)*111320;
  const scale=2/Math.max(physicalWidth,physicalHeight),angle=xyRotationDegrees*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
  const metersPerLongitude=111320*Math.cos(latitude*Math.PI/180);
  const geographic=point=>{
    if(point?.length!==3||!Array.from(point).every(Number.isFinite))throw new TypeError('Mechanical coordinates must contain three finite values.');
    const [x,y,z]=point;
    if(polynomial) {
      const domain=registration.domainLocalMeters;
      if(domain?.length===2&&(x<domain[0][0]||x>domain[0][1]||y<domain[1][0]||y>domain[1][1]))throw new RangeError('Mechanical coordinates are outside the validated geographic registration domain.');
      const nx=x/registration.inputScaleMeters,ny=y/registration.inputScaleMeters;
      const terms=[1,nx,ny,nx*nx,nx*ny,ny*ny,nx*nx*nx,nx*nx*ny,nx*ny*ny,ny*ny*ny];
      const evaluate=coefficients=>terms.reduce((sum,value,index)=>sum+value*coefficients[index],0);
      return [evaluate(registration.longitudeCoefficients),evaluate(registration.latitudeCoefficients),z+verticalOffsetMeters];
    }
    return [longitude+(x*cos-y*sin)/metersPerLongitude,latitude+(x*sin+y*cos)/111320,z+verticalOffsetMeters];
  };
  const toWorld=point=>{
    const [lon,lat,elevation]=geographic(point);
    return [((lon-bounds.west)/(bounds.east-bounds.west)-.5)*physicalWidth*scale,(elevation-minElevation)*scale*verticalScale+.055,((bounds.north-lat)/(bounds.north-bounds.south)-.5)*physicalHeight*scale];
  };
  toWorld.geographic=geographic;
  toWorld.registration={...registration,longitude,latitude,xyRotationDegrees,verticalOffsetMeters};
  return toWorld;
}
export async function initTerrain({
  canvas,
  container = canvas.parentElement,
  dataUrl = './data/terrain.json',
  fallbackUrl = './assets/terrain-fallback.png',
  stations = [],
  showStations = false,
  immersive = false,
  initialView = {},
  onReady,
  onStationSelect,
  onStationHover,
  onViewChange,
} = {}) {
  const VERTICAL_SCALE = 2.4;
  let verticalScale = VERTICAL_SCALE;
  let destroyed = false;
  let frame = 0;
  let mode = 'relief';
  let stationsVisible = Boolean(showStations);
  let stationMode = false;
  let selectedStationId = null;
  let stationHoverCallback = onStationHover;
  let savedOverview = null;
  let viewTween = null;
  let framingIntent = null;
  let dragging = false;
  let previousPointer = null;
  const activePointers = new Map();
  let pinchDistance = null;
  let viewProjection;
  let pixelWidth = 0;
  let pixelHeight = 0;
  let lastViewDetailKey = null;
  let lastLabelLayoutKey = null;
  const preset = immersive
    ? { yaw: -0.24, pitch: 0.91, zoom: 1.16, targetX: -0.15, targetY: 0.14, targetZ: -0.11 }
    : { yaw: -0.42, pitch: 0.78, zoom: 1, targetX: 0, targetY: 0.10, targetZ: 0 };
  const initial = { ...preset };
  for (const key of Object.keys(initial)) {
    if (Number.isFinite(initialView[key])) initial[key] = initialView[key];
  }
  initial.pitch = clamp(initial.pitch, .3, MAX_CAMERA_PITCH);
  initial.zoom = clamp(initial.zoom, immersive ? .8 : .65, immersive ? 2.5 : 2.1);
  let view = { ...initial };
  const parallax = { x: 0, y: 0, targetX: 0, targetY: 0 };
  let lastFrameTime = 0;
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const cleanups = [];
  const resources = [];
  const labels = [];
  const stationRecords = new Map();
  const pins = document.createElement('div');
  pins.className = 'terrain-labels';
  Object.assign(pins.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden' });
  container.appendChild(pins);
  canvas.setAttribute('aria-label', 'Interactive terrain of Okmok volcano from GMRT elevation data. Drag to rotate; pinch to zoom. Use arrow keys to orbit, plus and minus to zoom, and Home to reset.');
  canvas.setAttribute('role', 'img');
  canvas.tabIndex = 0;
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'pan-y', cursor: 'grab' });

  const css = document.createElement('style');
  css.textContent = `
    .terrain-station { position:absolute;display:flex;align-items:center;gap:5px;transform:translate(-50%,-100%);padding:5px 8px;background:rgba(255,255,255,.93);color:#354640;border:1px solid rgba(40,65,50,.14);border-radius:6px;font:500 10px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:.04em;box-shadow:0 2px 9px #24382a13;white-space:nowrap;pointer-events:auto;cursor:pointer;transition:background .15s,box-shadow .15s;}
    .terrain-station:hover,.terrain-station:focus-visible { background:#fff;box-shadow:0 3px 12px #263b2e26;outline:2px solid #557e66;outline-offset:2px;z-index:5; }
    .terrain-station::before { content:"";width:4px;height:4px;border-radius:50%;background:#3e765d;box-shadow:0 0 0 2px #e4eee8; }
    .terrain-station::after { content:"";position:absolute;left:50%;top:100%;height:14px;width:1px;background:rgba(48,75,55,.45); }
    .terrain-station.is-selected { background:#254a3c;color:#fff;border-color:#254a3c;box-shadow:0 3px 14px #24433332;z-index:6; }
    .terrain-station.is-selected::before { background:#b9e0c8;box-shadow:0 0 0 2px #ffffff22; }
    .terrain-station.is-selected::after { background:#254a3c;width:2px; }
    .terrain-fallback { width:100%;height:100%;object-fit:contain;padding:24px;box-sizing:border-box;border-radius:12px; }
    .terrain-render-message { position:absolute;bottom:16px;left:50%;transform:translateX(-50%);font:11px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#67706a;background:rgba(255,255,255,.9);padding:6px 12px;border-radius:8px;max-width:80%;text-align:center; }
  `;
  container.appendChild(css);

  const noopControls = {
    setMode(value) { mode = value; },
    reset() {},
    setView() {},
    setStations(value) { stationsVisible = Boolean(value); },
    setSelectedStation(id) { return { id: id ?? null, inBounds: false }; },
    setStationMode(value) { stationMode = Boolean(value); },
    fitStations() { return { stationCount: 0 }; },
    setStationHover(callback) { stationHoverCallback = callback; },
    setDisplacement() {},
    setDisplacements() {},
    setMechanicsModel() { return {available:false}; },
    setMechanicsFrame() { return {available:false}; },
    setMechanicsState() { return {available:false}; },
    focusMechanics() { return {available:false}; },
    closeMechanics() {},
    restoreMechanicsView() { return {restored:false}; },
    destroy() { destroyed = true; pins.remove(); css.remove(); for (const cleanup of cleanups) cleanup(); },
  };
  function fallback(reason) {
    canvas.hidden = true;
    canvas.style.display = 'none';
    pins.hidden = true;
    const img = document.createElement('img');
    img.src = fallbackUrl;
    img.alt = 'Shaded relief of Okmok caldera, rendered from the supplied GMRT elevation data.';
    img.className = 'terrain-fallback';
    if (immersive) Object.assign(img.style, {
      position: 'absolute', inset: '0', padding: '0', borderRadius: '0', objectFit: 'cover',
      filter: 'grayscale(1) brightness(1.15)',
    });
    const message = document.createElement('div');
    message.className = 'terrain-render-message';
    message.textContent = reason;
    container.append(img, message);
    cleanups.push(() => { img.remove(); message.remove(); canvas.hidden = false; canvas.style.display = 'block'; pins.hidden = false; });
    onReady?.({ renderer: 'image', verticalExaggeration: null });
    return noopControls;
  }

  let terrain;
  try {
    const response = await fetch(dataUrl);
    if (!response.ok) throw new Error(`Terrain request returned ${response.status}`);
    terrain = await response.json();
    if (!Number.isInteger(terrain.width) || !Number.isInteger(terrain.height) ||
        terrain.width < 2 || terrain.height < 2 ||
        terrain.elevations?.length !== terrain.width * terrain.height ||
        terrain.elevations.some(value => !Number.isFinite(value))) {
      throw new Error('The elevation grid is invalid');
    }
  } catch (error) {
    console.warn('Okmok terrain:', error.message);
    return fallback('The 3D elevation grid could not be loaded. Showing the DEM relief image.');
  }
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
  if (!gl) return fallback('Interactive 3D is unavailable in this browser. Showing the DEM relief image.');

  const derivatives = gl.getExtension('OES_standard_derivatives');
  const vertexSource = `
    attribute vec3 aPosition;
    attribute vec3 aNormal;
    attribute float aElevation;
    attribute float aShade;
    uniform mat4 uMatrix;
    uniform float uVerticalScale;
    varying vec3 vNormal;
    varying vec3 vPosition;
    varying float vElevation;
    varying float vShade;
    void main() {
      vNormal = normalize(vec3(aNormal.x, aNormal.y / uVerticalScale, aNormal.z));
      vPosition = aPosition;
      if (aPosition.y > 0.0) vPosition.y = (aPosition.y - .055) * uVerticalScale + .055;
      vElevation = aElevation; vShade = aShade;
      gl_Position = uMatrix * vec4(vPosition, 1.0);
    }
  `;
  const fragmentSource = `
    ${derivatives ? '#extension GL_OES_standard_derivatives : enable' : ''}
    precision highp float;
    varying vec3 vNormal;
    varying vec3 vPosition;
    varying float vElevation;
    varying float vShade;
    uniform float uMode;
    uniform float uSide;
    uniform float uImmersive;
    uniform float uMaxElevation;
    uniform vec4 uReveal;
    void main() {
      vec3 normal = normalize(vNormal);
      vec3 light = normalize(vec3(-0.65, 1.1, -0.55));
      float diffuse = max(dot(normal, light), 0.0);
      float sky = 0.5 + 0.5 * normal.y;
      float height = clamp(vElevation / uMaxElevation, 0.0, 1.0);
      vec3 stone = mix(vec3(.69,.72,.66), vec3(.85,.84,.77), smoothstep(.15, .95, height));
      vec3 paleStone = mix(vec3(.87,.865,.85), vec3(.95,.945,.93), height);
      stone = mix(stone, paleStone, uImmersive);
      vec3 low = vec3(.48,.62,.52);
      vec3 mid = vec3(.75,.75,.53);
      vec3 high = vec3(.89,.83,.71);
      vec3 elevation = height < .5 ? mix(low, mid, height * 2.0) : mix(mid, high, (height - .5) * 2.0);
      vec3 base = mix(stone, elevation, uMode);
      if (vElevation < 0.0) {
        vec3 water = mix(vec3(.56,.66,.67), vec3(.66,.74,.74), clamp((vElevation + 135.0) / 135.0, 0.0, 1.0));
        base = mix(water, vec3(.84,.845,.84), uImmersive * (1.0-uMode));
      }
      float lighting = .39 + .52 * diffuse + .11 * sky;
      lighting = mix(lighting, .54 + .38 * diffuse + .08 * sky, uImmersive);
      vec3 color = base * lighting * vShade;
      float contourPosition = vElevation / 100.0;
      float contourWidth = ${derivatives ? 'max(fwidth(contourPosition) * .8, .018)' : '.035'};
      float contour = 1.0 - smoothstep(0.0, contourWidth, min(fract(contourPosition), 1.0-fract(contourPosition)));
      color *= 1.0 - contour * mix(.075,.032,uImmersive) * step(0.0, vElevation);
      if (uSide > .5) {
        float strata = sin(vPosition.y * 650.0) * .007;
        color = vec3(.72,.73,.69) * (.75 + .16 * diffuse + strata);
        color *= .92 + .08 * smoothstep(0.0, .12, vPosition.y);
      }
      float reveal=(1.0-smoothstep(.42,1.0,length(vPosition.xz-uReveal.xy)/max(uReveal.z,.0001)))*uReveal.w;
      color=mix(color,vec3(.95,.96,.94),reveal*.86);
      gl_FragColor = vec4(color, 1.0);
    }
  `;
  const shadowVertexSource = `
    attribute vec3 aPosition;
    uniform mat4 uMatrix;
    varying vec2 vUV;
    void main() { vUV=aPosition.xz; gl_Position=uMatrix*vec4(aPosition,1.0); }
  `;
  const shadowFragmentSource = `
    precision mediump float;
    varying vec2 vUV;
    void main() {
      vec2 q = abs(vUV) / 1.05;
      float d = pow(pow(q.x, 5.0) + pow(q.y, 5.0), .2);
      float alpha = (1.0-smoothstep(.45,1.45,d)) * .13;
      gl_FragColor=vec4(.26,.32,.28,alpha);
    }
  `;
  function makeProgram(vs, fs) {
    const compiled = [ [gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs] ].map(([type, source]) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      resources.push(() => gl.deleteShader(shader));
      return shader;
    });
    const program = gl.createProgram();
    compiled.forEach(shader => gl.attachShader(program, shader));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    resources.push(() => gl.deleteProgram(program));
    return program;
  }
  let program, shadowProgram;
  try { program = makeProgram(vertexSource, fragmentSource); shadowProgram = makeProgram(shadowVertexSource, shadowFragmentSource); }
  catch (error) { console.warn('Okmok terrain renderer:', error.message); resources.forEach(release => release()); return fallback('The browser could not initialize 3D. Showing the DEM relief image.'); }

  const { width, height, elevations, bounds } = terrain;
  const physicalWidth = terrain.extentMeters?.width || (bounds.east - bounds.west) * 111320 * Math.cos((bounds.north + bounds.south) * Math.PI / 360);
  const physicalHeight = terrain.extentMeters?.height || (bounds.north - bounds.south) * 111320;
  const horizontalScale = 2 / Math.max(physicalWidth, physicalHeight);
  const scaleY = horizontalScale * VERTICAL_SCALE;
  const minElevation = terrain.minElevation;
  const maxElevation = terrain.maxElevation;
  const yFor = elevation => (elevation - minElevation) * horizontalScale * verticalScale + .055;
  // Retain the original 24 km composition as the real DEM's coverage expands.
  const sceneScale = 24000 / Math.max(physicalWidth, physicalHeight);
  if (immersive) {
    if (!Number.isFinite(initialView.targetX)) initial.targetX = preset.targetX * sceneScale;
    if (!Number.isFinite(initialView.targetZ)) initial.targetZ = preset.targetZ * sceneScale;
    if (!Number.isFinite(initialView.targetY)) initial.targetY = yFor(290);
    view = { ...initial };
  }
  const cellCenter = terrain.sampleLocation === 'cell-center';
  const gridX = column => ((column + (cellCenter ? .5 : 0)) / (cellCenter ? width : width - 1) - .5) * physicalWidth * horizontalScale;
  const gridZ = row => ((row + (cellCenter ? .5 : 0)) / (cellCenter ? height : height - 1) - .5) * physicalHeight * horizontalScale;
  const vertices = [];
  const indices = [];
  function valueAt(x, z) { return elevations[Math.max(0, Math.min(height - 1, z)) * width + Math.max(0, Math.min(width - 1, x))]; }
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const elevation = valueAt(col, row);
      const left = valueAt(col - 1, row), right = valueAt(col + 1, row);
      const north = valueAt(col, row - 1), south = valueAt(col, row + 1);
      const dx = (right - left) * scaleY / (gridX(Math.min(width - 1, col + 1)) - gridX(Math.max(0, col - 1)));
      const dz = (south - north) * scaleY / (gridZ(Math.min(height - 1, row + 1)) - gridZ(Math.max(0, row - 1)));
      const length = Math.hypot(dx, 1, dz);
      const cavity = ((left + right + north + south) * .25 - elevation);
      const shade = Math.max(.81, Math.min(1.03, .985 - cavity * .0035));
      vertices.push(gridX(col), yFor(elevation), gridZ(row), -dx / length, 1 / length, -dz / length, elevation, shade);
      if (row < height - 1 && col < width - 1) {
        const a = row * width + col;
        indices.push(a, a + width, a + 1, a + 1, a + width, a + width + 1);
      }
    }
  }
  const topCount = indices.length;
  function addEdge(points, normal) {
    for (let i = 0; i < points.length - 1; i++) {
      const first = points[i], second = points[i + 1];
      const a = vertices.length / 8;
      for (const [point, bottom] of [[first, false], [first, true], [second, false], [second, true]]) {
        const elevation = valueAt(point[0], point[1]);
        vertices.push(gridX(point[0]), bottom ? 0 : yFor(elevation), gridZ(point[1]), ...normal, elevation, 1);
      }
      indices.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  addEdge(Array.from({ length: width }, (_, i) => [i, 0]), [0, 0, -1]);
  addEdge(Array.from({ length: width }, (_, i) => [i, height - 1]), [0, 0, 1]);
  addEdge(Array.from({ length: height }, (_, i) => [0, i]), [-1, 0, 0]);
  addEdge(Array.from({ length: height }, (_, i) => [width - 1, i]), [1, 0, 0]);
  const vertexCount = vertices.length / 8;
  const useUint32 = vertexCount > 65535;
  if (useUint32 && !gl.getExtension('OES_element_index_uint')) {
    resources.forEach(release => release());
    return fallback('This browser cannot display the full terrain mesh. Showing the DEM relief image.');
  }
  const indexArray = useUint32 ? new Uint32Array(indices) : new Uint16Array(indices);
  const indexType = useUint32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  const indexBytes = useUint32 ? 4 : 2;
  function buffer(type, data) {
    const result = gl.createBuffer(); gl.bindBuffer(type, result); gl.bufferData(type, data, gl.STATIC_DRAW);
    resources.push(() => gl.deleteBuffer(result));
    return result;
  }
  const vertexBuffer = buffer(gl.ARRAY_BUFFER, new Float32Array(vertices));
  const indexBuffer = buffer(gl.ELEMENT_ARRAY_BUFFER, indexArray);
  const shadowBuffer = buffer(gl.ARRAY_BUFFER, new Float32Array([-1.7,-.045,-1.7, 1.7,-.045,-1.7, -1.7,-.045,1.7, -1.7,-.045,1.7, 1.7,-.045,-1.7, 1.7,-.045,1.7]));
  const attrs = ['aPosition', 'aNormal', 'aElevation', 'aShade'].map(name => gl.getAttribLocation(program, name));
  const uniforms = Object.fromEntries(['uMatrix', 'uMode', 'uSide', 'uMaxElevation', 'uImmersive', 'uReveal', 'uVerticalScale'].map(name => [name, gl.getUniformLocation(program, name)]));
  const shadowPosition = gl.getAttribLocation(shadowProgram, 'aPosition');
  const shadowMatrix = gl.getUniformLocation(shadowProgram, 'uMatrix');
  // mm -> m -> world units. Do not apply the DEM's 2.4x vertical scale.
  const displacementArrows = createDisplacementArrows(gl,horizontalScale*VECTOR_MAGNIFICATION/1000,reducedMotion);
  resources.push(() => displacementArrows.destroy());
  displacementArrows.setAppearance(readArrowAppearance());
  let mechanicsTransform=null,mechanicsModel=null,mechanicsEnabled=false,mechanicsSavedView=null;
  let displacementEntries=[];
  const mechanicsReveal=[0,0,0,0];
  const mechanicsLayer=createMechanicsLayer(gl,{toWorld:point=>{
    if(!mechanicsTransform)throw new Error('Register the mechanical model before rendering its coordinates.');
    return mechanicsTransform(point);
  },reducedMotion});
  resources.push(()=>mechanicsLayer.destroy());
  const terrainFrameCache = createTerrainFrameCache(gl);
  if (terrainFrameCache) resources.push(() => terrainFrameCache.destroy());
  listen(window,'site-design-change',() => {
    displacementArrows.setAppearance(readArrowAppearance());
    requestRender();
  });

  function sampleElevation(lon, lat) {
    const x = (lon - bounds.west) / (bounds.east - bounds.west) * (cellCenter ? width : width - 1) - (cellCenter ? .5 : 0);
    const z = (bounds.north - lat) / (bounds.north - bounds.south) * (cellCenter ? height : height - 1) - (cellCenter ? .5 : 0);
    const col = Math.floor(x), row = Math.floor(z), fx = x - col, fz = z - row;
    return valueAt(col,row)*(1-fx)*(1-fz) + valueAt(col+1,row)*fx*(1-fz) + valueAt(col,row+1)*(1-fx)*fz + valueAt(col+1,row+1)*fx*fz;
  }
  for (const station of stations) {
    const lon = Number(station.longitude ?? station.lon);
    const lat = Number(station.latitude ?? station.lat);
    const id = String(station.id || station.code || station.name || 'GNSS');
    const inBounds = Number.isFinite(lon) && Number.isFinite(lat) && lon >= bounds.west && lon <= bounds.east && lat >= bounds.south && lat <= bounds.north;
    const record = { id, station, lon, lat, inBounds, element: null, point: null, screen: null };
    stationRecords.set(id.toUpperCase(),record);
    if (!inBounds) continue;
    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'terrain-station';
    label.dataset.stationId = id;
    label.textContent = id;
    label.setAttribute('aria-pressed','false');
    label.setAttribute('aria-label', `${id}, GNSS station at ${lat.toFixed(4)} degrees north, ${Math.abs(lon).toFixed(4)} degrees west`);
    label.title = `${id} · GNSS station\n${lat.toFixed(4)}° N, ${Math.abs(lon).toFixed(4)}° W`;
    label.addEventListener('click', () => {
      setSelectedStation(id);
      onStationSelect?.(station);
      container.dispatchEvent(new CustomEvent('terrainstation', { detail: station, bubbles: true }));
    });
    const hover = active => {
      const detail = { id, station: active ? station : null, active, inBounds, screen: record.screen };
      stationHoverCallback?.(active ? station : null,detail);
      container.dispatchEvent(new CustomEvent('terrainstationhover',{detail,bubbles:true}));
    };
    label.addEventListener('pointerenter',() => hover(true));
    label.addEventListener('pointerleave',() => hover(false));
    label.addEventListener('focus',() => hover(true));
    label.addEventListener('blur',() => hover(false));
    pins.appendChild(label);
    record.element = label;
    record.point = [((lon - bounds.west)/(bounds.east - bounds.west) - .5)*physicalWidth*horizontalScale, yFor(sampleElevation(lon,lat)), ((bounds.north - lat)/(bounds.north - bounds.south) - .5)*physicalHeight*horizontalScale];
    labels.push(record);
  }

  function baseHalfHeight(aspect) {
    return immersive ? Math.min(.58,.70/aspect)*sceneScale : Math.max(1.02,1.42/aspect);
  }
  function targetView() { return viewTween?.settled || view; }
  function mechanicsOrbit() { return mechanicsEnabled||mechanicsSavedView!==null; }
  function setVerticalScale(value) {
    if(verticalScale===value)return;
    verticalScale=value;
    for(const record of labels)record.point[1]=yFor(sampleElevation(record.lon,record.lat));
    displacementArrows.setMany(displacementEntries,{animate:false});
    canvas.dataset.verticalExaggeration=String(verticalScale);
    requestRender();
  }
  function cameraBasis(pose) {
    return terrainOrbitFrame(pose.yaw,pose.pitch);
  }
  function focusPoint(point,screenX,screenY,pose,rect=canvas.getBoundingClientRect()) {
    const aspect = Math.max(1,rect.width)/Math.max(1,rect.height);
    const halfHeight = baseHalfHeight(aspect)/pose.zoom;
    const dx = (2*screenX-1)*halfHeight*aspect;
    const dy = (1-2*screenY)*halfHeight;
    const { right,up } = cameraBasis(pose);
    const target = point.map((value,i) => value-dx*right[i]-dy*up[i]);
    return { ...pose,targetX:target[0],targetY:target[1],targetZ:target[2] };
  }
  function constrainCamera(pose,{ allowZoom=false }={}) {
    const rect = canvas.getBoundingClientRect();
    const aspect = Math.max(1,rect.width)/Math.max(1,rect.height);
    const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw);
    const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
    const minX = gridX(0), maxX = gridX(width-1), minZ = gridZ(0), maxZ = gridZ(height-1);
    const minY = yFor(minElevation), maxY = yFor(maxElevation);
    const result = { ...pose };
    if (allowZoom) {
      const base = baseHalfHeight(aspect);
      const requiredX = (2*base*aspect*Math.abs(cy)+2*base*Math.abs(sy)/sp)/Math.max(.05,maxX-minX-(maxY-minY)*Math.abs(cp*sy/sp));
      const requiredZ = (2*base*aspect*Math.abs(sy)+2*base*Math.abs(cy)/sp)/Math.max(.05,maxZ-minZ-(maxY-minY)*Math.abs(cp*cy/sp));
      result.zoom = Math.max(result.zoom,Math.min(Math.max(requiredX,requiredZ)*1.01,result.zoom*1.35));
    }
    const halfHeight = baseHalfHeight(aspect)/result.zoom;
    const dxs = [], dzs = [];
    for (const u of [-halfHeight*aspect,halfHeight*aspect]) {
      for (const v of [-halfHeight,halfHeight]) {
        for (const elevation of [minY,maxY]) {
          const forward = (cp*(elevation-result.targetY)-v)/sp;
          dxs.push(u*cy+forward*sy);
          dzs.push(-u*sy+forward*cy);
        }
      }
    }
    const lowX = minX-Math.min(...dxs), highX = maxX-Math.max(...dxs);
    const lowZ = minZ-Math.min(...dzs), highZ = maxZ-Math.max(...dzs);
    result.targetX = lowX <= highX ? clamp(result.targetX,lowX,highX) : (lowX+highX)*.5;
    result.targetZ = lowZ <= highZ ? clamp(result.targetZ,lowZ,highZ) : (lowZ+highZ)*.5;
    return result;
  }
  function stationFocusView(record,screenX,screenY,pose=targetView()) {
    const focused = { ...pose };
    if (stationMode) focused.zoom = Math.max(focused.zoom,networkView().zoom*1.12);
    return constrainCamera(focusPoint(record.point,screenX,screenY,focused),{allowZoom:true});
  }
  function networkView() {
    if (!labels.length) return { ...targetView() };
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(rect.width,1), h = Math.max(rect.height,1), aspect = w/h;
    const compact = window.matchMedia('(max-width: 900px)').matches;
    const panel = immersive && document.body.classList.contains('gnss-open') && !mechanicsEnabled
      ? document.querySelector('.linked-panel[open]')?.getBoundingClientRect() : null;
    const portrait = panel && panel.width >= w*.8;
    const frameWidth = panel && !portrait ? Math.min(w,panel.left-rect.left+panel.width*.4) : w;
    const frameHeight = portrait ? Math.min(h,panel.top-rect.top+panel.height*.22) : h;
    const left = clamp(frameWidth*.08,24,74), rightPadding = left;
    const top = compact ? Math.min(112,frameHeight*.34) : Math.min(216,frameHeight*.29);
    const bottom = compact ? Math.min(56,frameHeight*.17) : Math.min(128,frameHeight*.18);
    const availableWidth = Math.max(60,frameWidth-left-rightPadding);
    const availableHeight = Math.max(60,frameHeight-top-bottom);
    const pose = { ...view,yaw:-.08,pitch:1.08 };
    const { right,up } = cameraBasis(pose);
    const dot = (a,b) => a.reduce((sum,value,i) => sum+value*b[i],0);
    const xs = labels.map(record => dot(record.point,right));
    const ys = labels.map(record => dot(record.point,up));
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const centerX = (minX+maxX)*.5, centerY = (minY+maxY)*.5;
    const targetY = labels.reduce((sum,record) => sum+record.point[1],0)/labels.length;
    const forward = -(centerY-targetY*Math.cos(pose.pitch))/Math.sin(pose.pitch);
    const center = [centerX*Math.cos(pose.yaw)+forward*Math.sin(pose.yaw),targetY,-centerX*Math.sin(pose.yaw)+forward*Math.cos(pose.yaw)];
    const halfHeight = Math.max((maxX-minX)*h/(2*availableWidth),(maxY-minY)*h/(2*availableHeight),.12)*1.08;
    pose.zoom = clamp(baseHalfHeight(aspect)/halfHeight,.08,immersive ? 2.5 : 2.1);
    return focusPoint(center,(left+availableWidth*.5)/w,(top+availableHeight*.5)/h,pose,rect);
  }
  function mechanicsView() {
    const chamber=mechanicsFraming(mechanicsModel);
    if(!chamber||!mechanicsTransform)return {...targetView()};
    const center=mechanicsTransform(chamber.center),geographic=mechanicsTransform.geographic(chamber.center);
    const surface=[center[0],yFor(sampleElevation(geographic[0],geographic[1])),center[2]];
    const pose={...targetView(),yaw:-.24,pitch:.48};
    const {right,up}=cameraBasis(pose);
    const radius=Math.max(4200,...(chamber.radii||[2500]))*1.35;
    const points=[center,surface];
    for(const x of [-radius,radius])for(const y of [-radius,radius]) {
      points.push(mechanicsTransform([chamber.center[0]+x,chamber.center[1]+y,chamber.center[2]]));
    }
    const verticalRadius=chamber.radii?.[2]||1500;
    for(const sign of [-1,1])points.push(mechanicsTransform([chamber.center[0],chamber.center[1],chamber.center[2]+sign*verticalRadius*1.4]));
    const dot=(a,b)=>a.reduce((sum,value,index)=>sum+value*b[index],0);
    const projectedX=points.map(point=>dot(point,right)),projectedY=points.map(point=>dot(point,up));
    const rect=canvas.getBoundingClientRect(),aspect=Math.max(rect.width,1)/Math.max(rect.height,1);
    const halfHeight=Math.max((Math.max(...projectedX)-Math.min(...projectedX))/(aspect*1.5),(Math.max(...projectedY)-Math.min(...projectedY))/1.45,.18);
    pose.zoom=clamp(baseHalfHeight(aspect)/halfHeight,.18,1.4);
    const focal=center.map((value,index)=>value+(surface[index]-value)*.15);
    return focusPoint(focal,rect.width>1000?.43:.5,.53,pose,rect);
  }
  function transitionView(destination,animate=true) {
    clearParallax();
    if (animate && !reducedMotion.matches) {
      const to={...destination};
      for(const angle of ['yaw','pitch'])to[angle]=view[angle]+Math.atan2(Math.sin(to[angle]-view[angle]),Math.cos(to[angle]-view[angle]));
      viewTween = { from:{...view},to,settled:{...destination},start:performance.now(),duration:500 };
    } else {
      viewTween = null;
      view = { ...destination };
    }
    requestRender();
  }
  function fitStations({ animate=true }={}) {
    if (!stationMode) {
      savedOverview = { view:{...targetView()} };
      stationMode = true;
    }
    pins.classList.add('is-station-mode');
    stationsVisible = true;
    framingIntent = { type:'network' };
    transitionView(networkView(),animate);
    return { stationCount:labels.length,outOfBounds:[...stationRecords.values()].filter(record => !record.inBounds).map(record => record.id) };
  }
  function setStationMode(value) {
    const enabled = Boolean(value);
    if (enabled === stationMode) {
      if (enabled && framingIntent?.type === 'network') transitionView(networkView());
      return;
    }
    if (enabled) { fitStations(); return; }
    stationMode = false;
    framingIntent = null;
    pins.classList.remove('is-station-mode');
    const overview = savedOverview;
    savedOverview = null;
    transitionView(overview?.view || initial);
  }
  function setSelectedStation(id,{ focus=false,screenX=.5,screenY=.5,animate=true }={}) {
    const record = id == null ? null : stationRecords.get(String(id).toUpperCase());
    selectedStationId = record?.id ?? null;
    for (const entry of labels) {
      const selected = entry.id === selectedStationId;
      entry.element.classList.toggle('is-selected',selected);
      entry.element.setAttribute('aria-pressed',String(selected));
    }
    if (record?.inBounds && focus) {
      stationsVisible = true;
      screenX = Number.isFinite(screenX) ? clamp(screenX,0,1) : .5;
      screenY = Number.isFinite(screenY) ? clamp(screenY,0,1) : .5;
      framingIntent = { type:'station',id:record.id,screenX,screenY };
      transitionView(stationFocusView(record,screenX,screenY),animate);
    } else requestRender();
    return { id:record?.id ?? id ?? null,inBounds:Boolean(record?.inBounds) };
  }
  function maintainFraming() {
    if (!framingIntent) return;
    let destination;
    if (framingIntent.type === 'network') destination = networkView();
    else if (framingIntent.type === 'mechanics') destination = mechanicsView();
    else {
      const record = stationRecords.get(framingIntent.id.toUpperCase());
      if (record?.inBounds) destination = stationFocusView(record,framingIntent.screenX,framingIntent.screenY);
    }
    if (!destination) return;
    if (viewTween) {
      viewTween.settled={...destination};
      viewTween.to={...destination};
      for(const angle of ['yaw','pitch'])viewTween.to[angle]=viewTween.from[angle]+Math.atan2(Math.sin(destination[angle]-viewTween.from[angle]),Math.cos(destination[angle]-viewTween.from[angle]));
    }
    else view = destination;
  }
  function releaseFraming() { viewTween = null; framingIntent = null; }

  function requestRender() { if (!frame && !destroyed && !document.hidden) frame = requestAnimationFrame(render); }
  function render(time = 0) {
    frame = 0;
    if (destroyed || document.hidden || gl.isContextLost()) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(rect.width * ratio), h = Math.round(rect.height * ratio);
    if (w !== pixelWidth || h !== pixelHeight) {
      canvas.width = pixelWidth = w; canvas.height = pixelHeight = h;
    }
    if (viewTween) {
      const progress = clamp((time-viewTween.start)/viewTween.duration,0,1);
      const eased = progress*progress*(3-2*progress);
      for (const key of Object.keys(initial)) view[key] = viewTween.from[key]+(viewTween.to[key]-viewTween.from[key])*eased;
      if (progress >= 1) { view = { ...viewTween.settled }; viewTween = null; }
    }
    const delta = lastFrameTime ? Math.min(32, time-lastFrameTime) : 16;
    lastFrameTime = time;
    const easing = 1-Math.exp(-delta/150);
    parallax.x += (parallax.targetX-parallax.x)*easing;
    parallax.y += (parallax.targetY-parallax.y)*easing;
    const parallaxMoving = Math.abs(parallax.x-parallax.targetX)+Math.abs(parallax.y-parallax.targetY) > .00004;
    if (!parallaxMoving) { parallax.x = parallax.targetX; parallax.y = parallax.targetY; }
    const aspect = w / h;
    const halfHeight = baseHalfHeight(aspect) / view.zoom;
    const yaw = view.yaw+parallax.x;
    const pitch = mechanicsOrbit()||viewTween?view.pitch+parallax.y:terrainOrbitPitch(view.pitch+parallax.y);
    const target = [view.targetX,view.targetY,view.targetZ];
    const {up,backward}=terrainOrbitFrame(yaw,pitch);
    const camera=target.map((value,index)=>value+backward[index]*5);
    viewProjection = multiply(orthographic(-halfHeight*aspect,halfHeight*aspect,-halfHeight,halfHeight,.1,20), lookAt(camera,target,up));
    const origin = project([0,0,0],viewProjection);
    const north = project([0,0,-1],viewProjection);
    const northAngle = Math.atan2((north[0]-origin[0])*rect.width,(north[1]-origin[1])*rect.height)*180/Math.PI;
    const viewDetail = { ...view, northAngle, yaw, pitch, stationMode, selectedStationId, verticalExaggeration:verticalScale };
    const viewDetailKey=JSON.stringify([viewDetail,w,h]);
    if(viewDetailKey!==lastViewDetailKey) {
      lastViewDetailKey=viewDetailKey;
      onViewChange?.(viewDetail);
      container.dispatchEvent(new CustomEvent('terrainviewchange',{detail:viewDetail}));
    }
    const drawTerrain=() => {
      gl.viewport(0,0,w,h);
      gl.clearColor(0,0,0,0);gl.depthMask(true);gl.depthFunc(gl.LESS);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      if (!immersive) {
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.useProgram(shadowProgram);
        gl.uniformMatrix4fv(shadowMatrix, false, viewProjection);
        gl.bindBuffer(gl.ARRAY_BUFFER, shadowBuffer);
        gl.enableVertexAttribArray(shadowPosition);
        gl.vertexAttribPointer(shadowPosition,3,gl.FLOAT,false,12,0);
        gl.depthMask(false);
        gl.drawArrays(gl.TRIANGLES,0,6);
        gl.depthMask(true);
      }
      gl.disable(gl.BLEND);
      gl.useProgram(program);
      gl.uniformMatrix4fv(uniforms.uMatrix, false, viewProjection);
      gl.uniform1f(uniforms.uMode, mode === 'elevation' ? 1 : 0);
      gl.uniform1f(uniforms.uVerticalScale,verticalScale/VERTICAL_SCALE);
      gl.uniform1f(uniforms.uMaxElevation, maxElevation);
      gl.uniform1f(uniforms.uImmersive, immersive ? 1 : 0);
      gl.uniform4fv(uniforms.uReveal,mechanicsReveal);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      [3,3,1,1].forEach((size,i) => {
        if (attrs[i] < 0) return;
        gl.enableVertexAttribArray(attrs[i]);
        gl.vertexAttribPointer(attrs[i],size,gl.FLOAT,false,32,[0,12,24,28][i]);
      });
      gl.uniform1f(uniforms.uSide,0);
      gl.drawElements(gl.TRIANGLES,topCount,indexType,0);
      if (!immersive) {
        gl.uniform1f(uniforms.uSide,1);
        gl.drawElements(gl.TRIANGLES,indices.length-topCount,indexType,topCount*indexBytes);
      }
    };
    const drawArrows=() => {
      const mechanicsMoving=mechanicsLayer.draw(viewProjection,camera,time,w/rect.width);
      const vectorsMoving=displacementArrows.draw(viewProjection,camera,time,stationsVisible,pitch,w/rect.width);
      return mechanicsMoving||vectorsMoving;
    };
    // Only changes to the actual terrain projection or material invalidate its
    // cached color/depth. Flow changes the arrow shader, never the DEM geometry.
    const terrainKey=[w,h,mode,verticalScale,Number(immersive),...mechanicsReveal,...viewProjection].join(',');
    const cached=terrainFrameCache?.render(w,h,terrainKey,drawTerrain,drawArrows);
    let arrowsMoving;
    if(cached?.cached) arrowsMoving=cached.overlayResult;
    else { gl.bindFramebuffer(gl.FRAMEBUFFER,null);drawTerrain();arrowsMoving=drawArrows(); }
    const containerRect=container.getBoundingClientRect();
    const canvasOffsetX=rect.left-containerRect.left;
    const canvasOffsetY=rect.top-containerRect.top;
    const labelLayoutKey=[terrainKey,stationsVisible,canvasOffsetX,canvasOffsetY,rect.width,rect.height].join(',');
    if(labelLayoutKey!==lastLabelLayoutKey) {
      lastLabelLayoutKey=labelLayoutKey;
      for (const record of labels) {
        const { element,point } = record;
        const p = project(point, viewProjection);
        const visible = stationsVisible && p[0] > -1 && p[0] < 1 && p[1] > -1 && p[1] < 1;
        element.hidden = !visible;
        element.style.display = visible ? 'flex' : 'none';
        const x = canvasOffsetX + (p[0] * .5 + .5) * rect.width;
        const y = canvasOffsetY + (1 - (p[1] * .5 + .5)) * rect.height;
        record.screen = { x,y,visible };
        element.style.left = `${x}px`;
        element.style.top = `${y-14}px`;
      }
    }
    if (parallaxMoving || viewTween || arrowsMoving) requestRender();
  }
  function setDisplacements(vectors=[],{date=null,animate=true}={}) {
    const selectedDate=date||vectors[0]?.date||null;
    const entries=[];
    for(const vector of vectors){
      if(vector.date!==selectedDate)continue;
      const record=stationRecords.get(vector.stationId?.toUpperCase());
      if(!record?.point)continue;
      if(!Number.isFinite(vector.horizontalMm)&&!Number.isFinite(vector.upMm))continue;
      entries.push({vector,point:record.point});
    }
    displacementEntries=entries;
    displacementArrows.setMany(entries,{animate});
    const visible=entries.filter(({vector})=>Math.abs(vector.horizontalMm||0)>1e-9||Math.abs(vector.upMm||0)>1e-9);
    delete canvas.dataset.vectorStation;
    if(selectedDate){
      canvas.dataset.vectorDate=selectedDate;
      canvas.dataset.vectorStations=visible.map(({vector})=>vector.stationId).join(' ');
      canvas.dataset.vectorCount=String(visible.length);
      const sourceText=(label,value,source,fallback)=>Number.isFinite(value)?`${label} ${value} mm (observed ${source===undefined?fallback:source??'unavailable'})`:`${label} unavailable`;
      const details=visible.map(({vector:v})=>`${v.stationId}: ${sourceText('H',v.horizontalMm,v.horizontalDate,v.date)}, ${sourceText('U',v.upMm,v.verticalDate,v.date)}, relative to ${v.referenceDate}`);
      canvas.setAttribute('aria-description',`Network displacement change within the selected interval, as of ${selectedDate}. ${details.join('; ')}. Each station starts at zero at its first complete valid observation within the selected interval (never before 2009-01-01), and retains its latest valid measurement from that interval at or before the cutoff. All arrows use the same display magnification. No interpolation, extrapolation or future observations.`);
    }else{
      delete canvas.dataset.vectorDate;delete canvas.dataset.vectorStations;delete canvas.dataset.vectorCount;canvas.removeAttribute('aria-description');
    }
    requestRender();
  }
  function setMechanicsModel(model,registration) {
    const nextTransform=mechanicsCoordinateTransform(registration,terrain,1),previousTransform=mechanicsTransform;
    mechanicsTransform=nextTransform;
    let result;
    try {result=mechanicsLayer.setModel(model);} catch(error) {mechanicsTransform=previousTransform;throw error;}
    mechanicsModel=model;
    const framing=mechanicsFraming(model);
    const center=framing?mechanicsTransform(framing.center):mechanicsTransform([0,0,0]);
    const radius=Math.max(6000,...(framing?.radii||[3000]).map(value=>value*2))*horizontalScale;
    mechanicsReveal.splice(0,4,center[0],center[2],radius,mechanicsEnabled?1:0);
    canvas.dataset.mechanicsChamberVolumes=String(result.chamberVolumeCount||0);
    canvas.dataset.mechanicsVerticalExaggeration='1';
    canvas.dataset.mechanicsRegistration=JSON.stringify(nextTransform.registration);
    if(framingIntent?.type==='mechanics')transitionView(mechanicsView());
    requestRender();
    return {...result,available:true,registration:nextTransform.registration,verticalExaggeration:1};
  }
  function setMechanicsFrame(mask,options) {
    const result=mechanicsLayer.setFrame(mask,options);
    canvas.dataset.mechanicsFailedCount=String(result.failedCount);
    requestRender();return result;
  }
  function setMechanicsState(options={}) {
    const result=mechanicsLayer.setState(options);
    mechanicsEnabled=result.enabled&&result.visible;
    setVerticalScale(mechanicsOrbit()?1:VERTICAL_SCALE);
    mechanicsReveal[3]=mechanicsEnabled?1:0;
    canvas.dataset.mechanicsEnabled=String(mechanicsEnabled);
    canvas.style.touchAction=mechanicsOrbit()?'none':'pan-y';
    requestRender();return result;
  }
  function focusMechanics({animate=true}={}) {
    if(!mechanicsFraming(mechanicsModel)||!mechanicsTransform)return {available:false};
    if(!mechanicsSavedView)mechanicsSavedView={view:{...targetView()},framingIntent:framingIntent?{...framingIntent}:null};
    setVerticalScale(1);
    canvas.style.touchAction='none';
    framingIntent={type:'mechanics'};
    transitionView(mechanicsView(),animate);
    return {available:true,verticalExaggeration:1};
  }
  function closeMechanics({animate=true,restoreView=true}={}) {
    setMechanicsState({enabled:false});
    if(restoreView)restoreMechanicsView({animate});
    else {
      mechanicsSavedView=null;
      setVerticalScale(mechanicsEnabled?1:VERTICAL_SCALE);
      canvas.style.touchAction=mechanicsEnabled?'none':'pan-y';
      if(framingIntent?.type==='mechanics')framingIntent=null;
    }
    requestRender();
  }
  function restoreMechanicsView({animate=true}={}) {
    const previous=mechanicsSavedView;mechanicsSavedView=null;
    setVerticalScale(mechanicsEnabled?1:VERTICAL_SCALE);
    canvas.style.touchAction=mechanicsEnabled?'none':'pan-y';
    if(previous) {
      framingIntent=previous.framingIntent;
      transitionView(previous.view,animate);
    } else if(framingIntent?.type==='mechanics')framingIntent=null;
    requestRender();return {restored:Boolean(previous)};
  }
  function listen(element, event, handler, options) {
    element.addEventListener(event, handler, options);
    cleanups.push(() => element.removeEventListener(event, handler, options));
  }
  const clearParallax = () => {
    parallax.x = parallax.y = parallax.targetX = parallax.targetY = 0;
  };
  const resetView = () => {
    if(mechanicsEnabled&&mechanicsFraming(mechanicsModel)) {focusMechanics();return;}
    if (stationMode) { fitStations(); return; }
    releaseFraming();
    view = { ...initial };
    clearParallax();
    requestRender();
  };
  const zoomTo = value => { view.zoom = clamp(value,stationMode||mechanicsEnabled ? .08 : immersive ? .8 : .65,immersive ? 2.5 : 2.1); };
  if (immersive) {
    listen(window,'pointermove',event => {
      if (dragging || stationMode || mechanicsEnabled || viewTween || framingIntent || event.pointerType === 'touch' || !finePointer.matches || reducedMotion.matches) return;
      const rect = canvas.getBoundingClientRect();
      const x = (event.clientX-rect.left)/rect.width;
      const y = (event.clientY-rect.top)/rect.height;
      const inside = x >= 0 && x <= 1 && y >= 0 && y <= 1;
      parallax.targetX = inside ? (x-.5)*.045 : 0;
      parallax.targetY = inside ? (y-.5)*.030 : 0;
      requestRender();
    },{passive:true});
    listen(window,'pointerleave',() => {
      parallax.targetX = parallax.targetY = 0;
      requestRender();
    });
    const motionPreferenceChanged = () => {
      clearParallax();
      if (reducedMotion.matches && viewTween) { view = { ...viewTween.settled }; viewTween = null; }
      requestRender();
    };
    listen(finePointer,'change',motionPreferenceChanged);
    listen(reducedMotion,'change',motionPreferenceChanged);
  }
  const pointerDistance = () => {
    const [first,second] = activePointers.values();
    return second ? Math.hypot(second.x - first.x,second.y - first.y) : null;
  };
  const updateDragState = () => {
    dragging = activePointers.size > 0;
    previousPointer = activePointers.size === 1 ? activePointers.values().next().value : null;
    pinchDistance = pointerDistance();
    canvas.style.cursor = dragging ? 'grabbing' : 'grab';
  };
  listen(canvas, 'pointerdown', event => {
    if (event.button !== 0) return;
    if (!activePointers.size) {
      releaseFraming();
      view.yaw += parallax.x;
      view.pitch = terrainOrbitPitch(view.pitch+parallax.y,mechanicsOrbit());
      clearParallax();
    }
    activePointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    canvas.setPointerCapture(event.pointerId);
    updateDragState();
  });
  listen(canvas, 'pointermove', event => {
    if (!activePointers.has(event.pointerId)) return;
    const point = {x:event.clientX,y:event.clientY};
    activePointers.set(event.pointerId,point);
    if (activePointers.size >= 2) {
      const distance = pointerDistance();
      if (pinchDistance > 0 && distance > 0) zoomTo(view.zoom * distance / pinchDistance);
      pinchDistance = distance;
    } else if (previousPointer) {
      view.yaw -= (point.x - previousPointer.x) * .005;
      view.pitch = terrainOrbitPitch(view.pitch + (point.y - previousPointer.y) * .004,mechanicsOrbit());
      previousPointer = point;
    }
    requestRender();
  });
  const endDrag = event => {
    if (!activePointers.delete(event.pointerId)) return;
    updateDragState();
  };
  listen(canvas, 'pointerup', endDrag);
  listen(canvas, 'pointercancel', endDrag);
  listen(canvas, 'lostpointercapture', endDrag);
  listen(canvas, 'wheel', event => {
    // Ordinary page scrolling remains available. Focus or Ctrl/Command enables zoom.
    if (document.activeElement !== canvas && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    releaseFraming();
    zoomTo(view.zoom * Math.exp(-event.deltaY * .0015));
    requestRender();
  }, { passive: false });
  listen(canvas, 'keydown', event => {
    let handled = true;
    if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','=','-'].includes(event.key)) releaseFraming();
    if (event.key === 'ArrowLeft') view.yaw -= .1;
    else if (event.key === 'ArrowRight') view.yaw += .1;
    else if (event.key === 'ArrowUp') view.pitch = terrainOrbitPitch(view.pitch + .08,mechanicsOrbit());
    else if (event.key === 'ArrowDown') view.pitch = terrainOrbitPitch(view.pitch - .08,mechanicsOrbit());
    else if (event.key === '+' || event.key === '=') zoomTo(view.zoom * 1.1);
    else if (event.key === '-') zoomTo(view.zoom / 1.1);
    else if (event.key === 'Home' || event.key.toLowerCase() === 'r') resetView();
    else handled = false;
    if (handled) { event.preventDefault(); requestRender(); }
  });
  listen(canvas, 'dblclick', resetView);
  listen(canvas, 'webglcontextlost', event => {
    event.preventDefault();
    if (!destroyed) fallback('3D rendering was interrupted. Showing the DEM relief image.');
  });
  listen(document,'visibilitychange',() => {
    if(document.hidden) { cancelAnimationFrame(frame);frame=0; }
    else { lastFrameTime=0;requestRender(); }
  });
  if(!immersive)listen(reducedMotion,'change',() => requestRender());
  const observer = new ResizeObserver(() => {
    displacementArrows.setAppearance(readArrowAppearance());
    maintainFraming();requestRender();
  });
  observer.observe(container);
  cleanups.push(() => observer.disconnect());
  requestRender();
  canvas.dataset.verticalExaggeration=String(verticalScale);
  onReady?.({ renderer: 'webgl', verticalExaggeration: verticalScale, terrain, stationCount: labels.length, immersive });
  return {
    setMode(value) { mode = value === 'elevation' ? 'elevation' : 'relief'; requestRender(); },
    reset: resetView,
    setView(options = {}) {
      releaseFraming();
      for (const key of Object.keys(initial)) {
        if (Number.isFinite(options[key])) view[key] = options[key];
      }
      view.pitch = terrainOrbitPitch(view.pitch,mechanicsOrbit());
      zoomTo(view.zoom);
      clearParallax();
      requestRender();
    },
    setStations(value) { stationsVisible = Boolean(value); requestRender(); },
    setSelectedStation,
    setStationMode,
    fitStations,
    setStationHover(callback) { stationHoverCallback = callback; },
    setDisplacement(vector) { setDisplacements(vector?[vector]:[],{date:vector?.date}); },
    setDisplacements,
    setMechanicsModel,
    setMechanicsFrame,
    setMechanicsState,
    focusMechanics,
    closeMechanics,
    restoreMechanicsView,
    destroy() {
      destroyed = true; cancelAnimationFrame(frame);
      for (const cleanup of cleanups) cleanup();
      for (const release of resources) release();
      pins.remove(); css.remove();
    },
  };
}

function clamp(value, low, high) { return Math.max(low,Math.min(high,value)); }
function multiply(a,b) {
  const out = new Float32Array(16);
  for (let column=0;column<4;column++) for (let row=0;row<4;row++) {
    out[column*4+row]=a[row]*b[column*4]+a[4+row]*b[column*4+1]+a[8+row]*b[column*4+2]+a[12+row]*b[column*4+3];
  }
  return out;
}
function orthographic(left,right,bottom,top,near,far) {
  return new Float32Array([2/(right-left),0,0,0, 0,2/(top-bottom),0,0, 0,0,-2/(far-near),0, -(right+left)/(right-left),-(top+bottom)/(top-bottom),-(far+near)/(far-near),1]);
}
function lookAt(eye,target,up) {
  const normalize = v => { const length = Math.hypot(...v); return v.map(x=>x/length); };
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const z=normalize(eye.map((x,i)=>x-target[i]));
  const x=normalize(cross(up,z));
  const y=cross(z,x);
  return new Float32Array([x[0],y[0],z[0],0, x[1],y[1],z[1],0, x[2],y[2],z[2],0, -dot(x,eye),-dot(y,eye),-dot(z,eye),1]);
}
function project(point,matrix) {
  const [x,y,z]=point;
  const w=matrix[3]*x+matrix[7]*y+matrix[11]*z+matrix[15];
  return [(matrix[0]*x+matrix[4]*y+matrix[8]*z+matrix[12])/w,(matrix[1]*x+matrix[5]*y+matrix[9]*z+matrix[13])/w];
}
