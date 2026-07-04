// Escena Three.js: planeta + OrbitControls + ring pool expansivo + pilar de luz final.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const PLANET_DISPLAY_RADIUS = 1.0;
const CAMERA_DIST_IDLE      = 3.0;
const CAMERA_DIST_FOCUSED   = 2.3;

const RING_POOL_SIZE = 32;

export function createScene(canvas) {
  // ---- Renderer / scene / camera ----
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.add(makeStarfield(3000, 80));

  const camera = new THREE.PerspectiveCamera(
    45, window.innerWidth / window.innerHeight, 0.01, 200
  );
  camera.position.set(0, 0.5, CAMERA_DIST_IDLE);

  // ---- Reduced motion (accesibilidad) ----
  // Si el usuario pide menos movimiento, apagamos la rotación automática
  // de cámara y las animaciones no esenciales (anillos que se expanden,
  // pulsos). El seguimiento del "best" se mantiene: comunica el resultado.
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reducedMotionQuery.matches;
  let autoRotateWanted = true;      // intención lógica, filtrada por reducedMotion

  function applyAutoRotate() {
    controls.autoRotate = autoRotateWanted && !reducedMotion;
  }

  // ---- OrbitControls (clic + arrastrar para rotar libremente) ----
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed   = 0.6;
  controls.minDistance   = 1.3;
  controls.maxDistance   = 12;
  controls.enablePan     = false;
  controls.autoRotateSpeed = 0.35;
  applyAutoRotate();

  reducedMotionQuery.addEventListener?.('change', (e) => {
    reducedMotion = e.matches;
    applyAutoRotate();
  });

  // ---- Iluminación ----
  // Queremos que la cara del planeta que mira al usuario esté siempre bien
  // iluminada, sin terminadores duros. Combinamos:
  //   - DirectionalLight que sigue a la cámara (frame a frame)
  //   - HemisphereLight para suavizar la sombra
  //   - AmbientLight de relleno
  const sun = new THREE.DirectionalLight(0xfff4e0, 1.05);
  scene.add(sun);
  const hemi = new THREE.HemisphereLight(0xb6cdff, 0x352a22, 0.6);
  scene.add(hemi);
  scene.add(new THREE.AmbientLight(0xffffff, 0.5));

  // ---- Grupos jerárquicos ----
  const planetGroup  = new THREE.Group();   // contiene el planeta y los markers
  const markersGroup = new THREE.Group();
  planetGroup.add(markersGroup);
  scene.add(planetGroup);

  let planetMesh = null;
  // Reference to the maskMix uniform of the active material, so setMaskMix()
  // can poke it from outside. Kept on a top-level variable (rather than on
  // mesh.userData) so a stale closure can't accidentally update the wrong
  // material when the user swaps planets mid-render.
  let activeMaskMixUniform = null;

  // ---- Ring pool (anillos expansivos para cada evaluación) ----
  const rings = [];
  for (let i = 0; i < RING_POOL_SIZE; i++) {
    const geom = new THREE.RingGeometry(0.008, 0.018, 28);
    const mat  = new THREE.MeshBasicMaterial({
      color: 0x66aaff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.userData = { active: false, age: 0, life: 1.0, startScale: 1, maxScale: 4 };
    mesh.visible = false;
    markersGroup.add(mesh);
    rings.push(mesh);
  }

  // ---- Marcador "best so far" (anillo dorado que sigue al mejor) ----
  const bestRingGeom = new THREE.RingGeometry(0.022, 0.034, 36);
  const bestRingMat  = new THREE.MeshBasicMaterial({
    color: 0xffcc33, side: THREE.DoubleSide,
    transparent: true, opacity: 0.0, depthWrite: false,
  });
  const bestRing = new THREE.Mesh(bestRingGeom, bestRingMat);
  bestRing.visible = false;
  markersGroup.add(bestRing);

  // ---- Marcador final (pilar de luz + esfera + glow) ----
  const finalMarker = makeFinalMarker();
  finalMarker.group.visible = false;
  markersGroup.add(finalMarker.group);

  // ---- Círculo del área vacía ----
  let emptyCircleLine = null;

  // ---- Arco al punto de frontera más cercano (la "prueba visual") ----
  let coastArc = null;        // { line, dot } — disposed juntos

  // ---- Marcadores de runner-ups (polos secundarios) ----
  const runnerUpGroups = [];  // [{ group, circle }] — disposed en reset

  // ---- Estado de la cámara seguir-mejor ----
  let followLatLon = null;          // {lat, lon} o null
  let userIsDragging = false;
  controls.addEventListener('start', () => { userIsDragging = true; });
  controls.addEventListener('end',   () => { userIsDragging = false; });

  // ---- Loop principal ----
  const clock = new THREE.Clock();

  function tick() {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t  = clock.elapsedTime;

    // OrbitControls update (damping + autoRotate)
    controls.update();

    // La direccional sigue a la cámara para que el hemisferio visible
    // siempre esté iluminado (el "sol" se mueve con el observador).
    sun.position.copy(camera.position).multiplyScalar(2);

    // Si hay "best" activo y el usuario NO está arrastrando, rotamos el
    // grupo del planeta para acercar el best al frente de la cámara.
    if (followLatLon && !userIsDragging) {
      const v = latLonToVec3(followLatLon.lat, followLatLon.lon, 1);
      // Ángulo (alrededor de Y) que tiene el punto en local coords
      const angle = Math.atan2(v.x, v.z);
      // Queremos que apunte hacia la cámara: dirección XZ desde origen a cámara
      const camAngle = Math.atan2(camera.position.x, camera.position.z);
      // Rotación deseada del planeta para que best -> cámara
      const targetRot = camAngle - angle;
      let delta = targetRot - planetGroup.rotation.y;
      // Wrap a [-PI, PI]
      delta = ((delta + Math.PI) % (Math.PI * 2)) - Math.PI;
      planetGroup.rotation.y += delta * 0.04;
    }

    // Animar best ring (pulso) — estático bajo reduced motion
    if (bestRing.visible) {
      if (reducedMotion) {
        bestRing.scale.setScalar(1);
        bestRingMat.opacity = 0.85;
      } else {
        bestRing.scale.setScalar(1 + 0.18 * Math.sin(t * 4));
        bestRingMat.opacity = 0.7 + 0.25 * Math.sin(t * 3);
      }
    }

    // Animar rings expansivos
    for (const r of rings) {
      if (!r.userData.active) continue;
      r.userData.age += dt;
      const k = r.userData.age / r.userData.life;
      if (k >= 1) {
        r.userData.active = false;
        r.visible = false;
        r.material.opacity = 0;
        continue;
      }
      // Escala lineal, opacidad ease-out
      const s = r.userData.startScale + (r.userData.maxScale - r.userData.startScale) * k;
      r.scale.setScalar(s);
      r.material.opacity = 0.9 * (1 - k) * (1 - k);
    }

    // Pulso del marcador final — estático bajo reduced motion
    if (finalMarker.group.visible) {
      if (reducedMotion) {
        finalMarker.glow.scale.setScalar(1);
        finalMarker.beam.material.opacity = 0.7;
      } else {
        const pulse = 1 + 0.22 * Math.sin(t * 3.5);
        finalMarker.glow.scale.setScalar(pulse);
        finalMarker.beam.material.opacity = 0.55 + 0.35 * Math.sin(t * 2.6);
        finalMarker.core.rotation.y = t * 0.5;
      }
    }

    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  // ---- Resize ----
  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  });

  // =========================================================================
  // API pública
  // =========================================================================

  async function setPlanet(planetData) {
    resetMarkers();
    if (planetMesh) {
      planetGroup.remove(planetMesh);
      planetMesh.geometry.dispose();
      const visualTex = planetMesh.material.map;
      visualTex?.dispose();
      // Dispose the mask texture as well (it's not attached to the standard
      // map slot, so it's our responsibility to free it). Guard against the
      // fallback case where mask === visual (would double-dispose).
      const u = planetMesh.material.userData?.maskMapUniform;
      if (u?.value && u.value !== visualTex && u.value.dispose) {
        u.value.dispose();
      }
      planetMesh.material.dispose();
      planetMesh = null;
      activeMaskMixUniform = null;
    }

    // Load both the visual texture and the algorithm's B/W mask in
    // parallel. The mask is bound as a secondary sampler used by the
    // injected shader chunk below — at uMaskMix=0 it's invisible, at
    // uMaskMix=1 it fully replaces the diffuse colour.
    const [tex, rawMaskTex] = await Promise.all([
      loadTexture(planetData.texture),
      loadTexture(planetData.mask),
    ]);
    if (tex) {
      tex.colorSpace = THREE.SRGBColorSpace;
      // Anisotropic filtering: keeps the surface crisp at glancing angles
      // (the poles and the limb of the sphere) for a one-liner's cost.
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    }
    // If the mask failed to load (404, custom planet without mask…) we
    // fall back to the visual texture so the shader can keep sampling
    // a valid sampler — the slider just becomes a no-op visually.
    const maskTex = rawMaskTex || tex;
    if (maskTex) maskTex.colorSpace = THREE.SRGBColorSpace;

    const geom = new THREE.SphereGeometry(PLANET_DISPLAY_RADIUS, 96, 96);
    const mat  = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.92,
      metalness: 0.0,
      // Boost the albedo a bit so the cara visible no se ve oscura cuando
      // la textura es de tonos bajos (Plutón, Marte, exoplanetas fríos).
      emissive: 0x080808,
      emissiveIntensity: 0.3,
    });

    // ── Shader injection: blend the visual texture with the geometric mask.
    //    Uniforms live on the material so we can keep updating them without
    //    needing material.needsUpdate=true (which would recompile every time
    //    the slider moves — kills smoothness).
    const maskMixUniform = { value: 0 };
    const maskMapUniform = { value: maskTex };
    mat.userData.maskMixUniform = maskMixUniform;
    mat.userData.maskMapUniform = maskMapUniform;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uMaskMap = maskMapUniform;
      shader.uniforms.uMaskMix = maskMixUniform;
      // Declare uniforms once, right after <common>.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
         uniform sampler2D uMaskMap;
         uniform float     uMaskMix;`
      );
      // After the diffuse map is sampled, lerp toward the mask's red
      // channel (mask images are grayscale — using vec3(r) forces a clean
      // B/W look regardless of any chroma noise in PNG encoding).
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#include <map_fragment>
         #ifdef USE_MAP
         if (uMaskMix > 0.0) {
           vec4 maskTexel = texture2D(uMaskMap, vMapUv);
           diffuseColor.rgb = mix(diffuseColor.rgb,
                                  vec3(maskTexel.r), uMaskMix);
         }
         #endif`
      );
    };

    activeMaskMixUniform = maskMixUniform;

    planetMesh = new THREE.Mesh(geom, mat);
    planetGroup.add(planetMesh);
    // Reset visual state
    autoRotateWanted = true;
    applyAutoRotate();
    controls.autoRotateSpeed = 0.35;
    followLatLon = null;
    planetGroup.rotation.set(0, 0, 0);
  }

  /** Update the texture↔mask fade. Value is clamped to [0, 1]. */
  function setMaskMix(value) {
    if (!activeMaskMixUniform) return;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    activeMaskMixUniform.value = Math.max(0, Math.min(1, n));
  }

  function beginCalculation() {
    resetMarkers();
    autoRotateWanted = false;             // dejamos al planet group el control
    applyAutoRotate();
    followLatLon = null;
  }

  /** Búsqueda cancelada: limpia los marcadores y devuelve la rotación. */
  function endCalculation() {
    resetMarkers();
    autoRotateWanted = true;
    applyAutoRotate();
  }

  /** Spawnea un anillo expansivo en (lat, lon). Color azul para "current",
   *  dorado más grande para "best". */
  function spawnRing(latLon, opts = {}) {
    if (!latLon) return;
    const ring = rings.find(r => !r.userData.active);
    if (!ring) return;
    const r = PLANET_DISPLAY_RADIUS * 1.013;
    const pos = latLonToVec3(latLon.lat, latLon.lon, r);
    ring.position.copy(pos);
    ring.lookAt(0, 0, 0);
    ring.rotateX(Math.PI / 2);
    ring.userData.active = true;
    ring.userData.age = 0;
    ring.userData.life = opts.life || 1.1;
    ring.userData.startScale = opts.startScale || 1.0;
    // Reduced motion: el anillo no se expande, solo aparece y se desvanece.
    ring.userData.maxScale = reducedMotion
      ? (opts.startScale || 1.0)
      : (opts.maxScale || 5.0);
    ring.material.color.setHex(opts.color ?? 0x66aaff);
    ring.material.opacity = 0.9;
    ring.scale.setScalar(ring.userData.startScale);
    ring.visible = true;
  }

  function updateCurrent(latLon) {
    spawnRing(latLon, { color: 0x66aaff, life: 0.85, maxScale: 3 });
  }

  function updateBest(best) {
    if (!best) return;
    const r = PLANET_DISPLAY_RADIUS * 1.018;
    const pos = latLonToVec3(best.lat, best.lon, r);
    bestRing.position.copy(pos);
    bestRing.lookAt(0, 0, 0);
    bestRing.rotateX(Math.PI / 2);
    bestRing.visible = true;
    bestRingMat.opacity = 0.85;
    // Spawn anillo dorado expansivo grande
    spawnRing(best, { color: 0xffcc33, life: 1.4, maxScale: 7, startScale: 1.4 });
    // La cámara/planeta seguirán este lat/lon
    followLatLon = { lat: best.lat, lon: best.lon };
  }

  function revealFinal(best, planetRadiusKm) {
    // Limpia rings y best ring
    for (const r of rings) {
      r.userData.active = false;
      r.visible = false;
    }
    bestRing.visible = false;

    // Posiciona el pilar final: en la superficie, apuntando hacia afuera
    const surfaceVec = latLonToVec3(best.lat, best.lon, PLANET_DISPLAY_RADIUS);
    finalMarker.group.position.copy(surfaceVec);
    // Orientar para que +Y local apunte hacia fuera (alejándose del centro)
    const outward = surfaceVec.clone().normalize();
    finalMarker.group.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0), outward
    );
    finalMarker.group.visible = true;

    // Círculo del área vacía
    updateEmptyCircle(best, best.d / planetRadiusKm);

    // Arco hasta el punto de frontera más cercano — la prueba visual de
    // que el círculo de verdad toca la costa en alguna parte.
    if (best.nearest) updateCoastArc(best, best.nearest);

    // Mantener follow al best
    followLatLon = { lat: best.lat, lon: best.lon };
    autoRotateWanted = false;
    applyAutoRotate();
  }

  /**
   * Marcadores para los polos secundarios (runner-ups): esfera pequeña
   * plateada + círculo vacío tenue. Mucho más discretos que el marcador
   * principal para no disputarle el protagonismo.
   */
  function showRunnerUps(list, planetRadiusKm) {
    clearRunnerUps();
    if (!list || !list.length) return;
    for (const ru of list) {
      const group = new THREE.Group();
      const pos = latLonToVec3(ru.lat, ru.lon, PLANET_DISPLAY_RADIUS * 1.004);
      const core = new THREE.Mesh(
        new THREE.SphereGeometry(0.014, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0x9fb8cc }),
      );
      core.position.copy(pos);
      group.add(core);

      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(0.03, 16, 16),
        new THREE.MeshBasicMaterial({
          color: 0x9fb8cc, transparent: true, opacity: 0.22, depthWrite: false,
        }),
      );
      glow.position.copy(pos);
      group.add(glow);

      // Círculo vacío del runner-up, fino y tenue
      const pts = smallCircleOnSphere(
        latLonToVec3(ru.lat, ru.lon, 1),
        ru.d / planetRadiusKm,
        PLANET_DISPLAY_RADIUS * 1.005,
        96,
      );
      const circleGeom = new THREE.BufferGeometry().setFromPoints(pts);
      const circleMat  = new THREE.LineBasicMaterial({
        color: 0x9fb8cc, transparent: true, opacity: 0.32,
      });
      const circle = new THREE.LineLoop(circleGeom, circleMat);
      group.add(circle);

      markersGroup.add(group);
      runnerUpGroups.push(group);
    }
  }

  function clearRunnerUps() {
    for (const group of runnerUpGroups) {
      markersGroup.remove(group);
      group.traverse((obj) => {
        obj.geometry?.dispose?.();
        obj.material?.dispose?.();
      });
    }
    runnerUpGroups.length = 0;
  }

  /** Arco de círculo máximo desde el resultado hasta su costa más cercana. */
  function updateCoastArc(from, to) {
    clearCoastArc();
    const a = latLonToVec3(from.lat, from.lon, 1).normalize();
    const b = latLonToVec3(to.lat, to.lon, 1).normalize();
    const pts = greatCircleArc(a, b, PLANET_DISPLAY_RADIUS * 1.01, 64);
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat  = new THREE.LineBasicMaterial({
      color: 0xffcc33, transparent: true, opacity: 0.75,
    });
    const line = new THREE.Line(geom, mat);
    markersGroup.add(line);

    // Puntito dorado en el extremo de la costa
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.012, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xffcc33 }),
    );
    dot.position.copy(latLonToVec3(to.lat, to.lon, PLANET_DISPLAY_RADIUS * 1.004));
    markersGroup.add(dot);

    coastArc = { line, dot };
  }

  function clearCoastArc() {
    if (!coastArc) return;
    markersGroup.remove(coastArc.line);
    coastArc.line.geometry.dispose();
    coastArc.line.material.dispose();
    markersGroup.remove(coastArc.dot);
    coastArc.dot.geometry.dispose();
    coastArc.dot.material.dispose();
    coastArc = null;
  }

  function updateEmptyCircle(best, angularRadius) {
    if (emptyCircleLine) {
      markersGroup.remove(emptyCircleLine);
      emptyCircleLine.geometry.dispose();
      emptyCircleLine.material.dispose();
      emptyCircleLine = null;
    }
    const pts = smallCircleOnSphere(
      latLonToVec3(best.lat, best.lon, 1),
      angularRadius,
      PLANET_DISPLAY_RADIUS * 1.006,
      144
    );
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat  = new THREE.LineBasicMaterial({
      color: 0x00ffd5, transparent: true, opacity: 0.85, linewidth: 2,
    });
    emptyCircleLine = new THREE.LineLoop(geom, mat);
    markersGroup.add(emptyCircleLine);
  }

  function resetMarkers() {
    for (const r of rings) {
      r.userData.active = false;
      r.visible = false;
    }
    bestRing.visible = false;
    finalMarker.group.visible = false;
    if (emptyCircleLine) {
      markersGroup.remove(emptyCircleLine);
      emptyCircleLine.geometry.dispose();
      emptyCircleLine.material.dispose();
      emptyCircleLine = null;
    }
    clearCoastArc();
    clearRunnerUps();
    followLatLon = null;
  }

  return {
    setPlanet,
    beginCalculation,
    endCalculation,
    updateCurrent,
    updateBest,
    revealFinal,
    showRunnerUps,
    resetMarkers,
    setMaskMix,
  };
}

/** Puntos de un arco de círculo máximo entre dos vectores unitarios (slerp). */
function greatCircleArc(a, b, displayRadius, segments = 64) {
  const omega = Math.acos(Math.max(-1, Math.min(1, a.dot(b))));
  const pts = [];
  if (omega < 1e-6) return [a.clone().multiplyScalar(displayRadius)];
  const sinO = Math.sin(omega);
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const p = new THREE.Vector3()
      .addScaledVector(a, Math.sin((1 - t) * omega) / sinO)
      .addScaledVector(b, Math.sin(t * omega) / sinO)
      .normalize()
      .multiplyScalar(displayRadius);
    pts.push(p);
  }
  return pts;
}

// ============================================================
// Helpers geométricos
// ============================================================

export function latLonToVec3(lat, lon, r = 1) {
  const phi   = (90 - lat) * Math.PI / 180;
  const theta = (lon + 180) * Math.PI / 180;
  return new THREE.Vector3(
    -r * Math.sin(phi) * Math.cos(theta),
     r * Math.cos(phi),
     r * Math.sin(phi) * Math.sin(theta),
  );
}

function smallCircleOnSphere(centerUnit, angularRadius, displayRadius, segments = 96) {
  const n = centerUnit.clone().normalize();
  const tmp = Math.abs(n.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t = new THREE.Vector3().crossVectors(tmp, n).normalize();
  const b = new THREE.Vector3().crossVectors(n, t).normalize();
  const sinR = Math.sin(angularRadius);
  const cosR = Math.cos(angularRadius);
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(
      new THREE.Vector3()
        .copy(n).multiplyScalar(cosR)
        .addScaledVector(t, sinR * Math.cos(a))
        .addScaledVector(b, sinR * Math.sin(a))
        .multiplyScalar(displayRadius),
    );
  }
  return pts;
}

// ============================================================
// Final marker: núcleo + glow + pilar de luz
// ============================================================
function makeFinalMarker() {
  const group = new THREE.Group();

  // Núcleo brillante
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(0.025, 24, 24),
    new THREE.MeshBasicMaterial({ color: 0x00ffd5 }),
  );
  core.position.y = 0.02;
  group.add(core);

  // Glow exterior
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(0.06, 24, 24),
    new THREE.MeshBasicMaterial({
      color: 0x00ffd5, transparent: true, opacity: 0.25, depthWrite: false,
    }),
  );
  glow.position.y = 0.02;
  group.add(glow);

  // Pilar de luz (cilindro) saliendo hacia fuera
  const beamGeom = new THREE.CylinderGeometry(0.01, 0.025, 0.55, 16, 1, true);
  const beamMat  = new THREE.MeshBasicMaterial({
    color: 0x00ffd5, transparent: true, opacity: 0.7,
    side: THREE.DoubleSide, depthWrite: false,
  });
  const beam = new THREE.Mesh(beamGeom, beamMat);
  beam.position.y = 0.3;
  group.add(beam);

  // Anilllo en la base
  const baseRing = new THREE.Mesh(
    new THREE.RingGeometry(0.04, 0.07, 32),
    new THREE.MeshBasicMaterial({
      color: 0x00ffd5, transparent: true, opacity: 0.55,
      side: THREE.DoubleSide, depthWrite: false,
    }),
  );
  baseRing.rotation.x = -Math.PI / 2;
  group.add(baseRing);

  return { group, core, glow, beam, baseRing };
}

// ============================================================
// Texture loader
// ============================================================
function loadTexture(url) {
  return new Promise((resolve) => {
    if (!url) { resolve(null); return; }
    new THREE.TextureLoader().load(url, resolve, undefined, () => resolve(null));
  });
}

// ============================================================
// Starfield
// ============================================================
function makeStarfield(count = 3000, distance = 80) {
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const u = Math.random() * 2 - 1;
    const t = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    positions[i * 3]     = distance * s * Math.cos(t);
    positions[i * 3 + 1] = distance * u;
    positions[i * 3 + 2] = distance * s * Math.sin(t);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xffffff, size: 0.18, transparent: true, opacity: 0.85,
    sizeAttenuation: false,
  });
  return new THREE.Points(geom, mat);
}
