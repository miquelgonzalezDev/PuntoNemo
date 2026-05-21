// Escena Three.js: planeta giratorio + marcadores Punto Nemo + cámara animada.
import * as THREE from 'three';

const PLANET_DISPLAY_RADIUS = 1.0;       // unidades de mundo
const CAMERA_DIST_IDLE      = 2.8;
const CAMERA_DIST_FOCUSED   = 2.0;

export function createScene(canvas) {
  // --- Renderer / scene / camera --------------------------------------
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x03060c, 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.add(makeStarfield(3000, 80));

  const camera = new THREE.PerspectiveCamera(
    45, window.innerWidth / window.innerHeight, 0.01, 200
  );
  camera.position.set(0, 0.4, CAMERA_DIST_IDLE);

  // Luces
  const sun = new THREE.DirectionalLight(0xfff2dd, 1.6);
  sun.position.set(4, 2, 5);
  scene.add(sun);
  scene.add(new THREE.AmbientLight(0x2a3850, 0.6));

  // --- Grupos jerárquicos --------------------------------------------
  // planetGroup gira sobre sí mismo; markersGroup va anclado al planeta
  // así que los marcadores rotan con él.
  const planetGroup  = new THREE.Group();
  const markersGroup = new THREE.Group();
  planetGroup.add(markersGroup);
  scene.add(planetGroup);

  // Estado mutable
  let planetMesh = null;
  let currentPlanetData = null;
  let isCalculating = false;
  let finalRevealed = false;

  // --- Marcadores -----------------------------------------------------
  // "current": pequeño punto que parpadea en el punto que está evaluando el worker
  const currentMarker = makeDotMarker(0x66aaff, 0.012);
  currentMarker.visible = false;
  markersGroup.add(currentMarker);

  // "best": ring expansivo en el mejor candidato encontrado hasta ahora
  const bestMarker = makeBestMarker();
  bestMarker.visible = false;
  markersGroup.add(bestMarker);

  // "final": esfera luminosa pulsante + cono apuntando hacia afuera + círculo en superficie
  const finalMarker = makeFinalMarker();
  finalMarker.group.visible = false;
  markersGroup.add(finalMarker.group);

  // --- Animación ------------------------------------------------------
  const clock = new THREE.Clock();
  // Target de cámara: vector unitario al que apuntar (se interpola)
  let cameraFocusTarget = new THREE.Vector3(0, 0.4, CAMERA_DIST_IDLE);
  let cameraFollowVec   = null;   // si no es null, la cámara orbita siguiendo este vector
  let autoRotate = true;
  let rotationSpeed = 0.05;       // rad/s

  function tick() {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t  = clock.elapsedTime;

    // Rotación del planeta
    if (autoRotate && planetMesh) {
      planetGroup.rotation.y += rotationSpeed * dt;
    }

    // Pulse del marcador final
    if (finalMarker.group.visible) {
      const pulse = 1 + 0.18 * Math.sin(t * 3.2);
      finalMarker.glow.scale.setScalar(pulse);
      finalMarker.beam.material.opacity = 0.65 + 0.35 * Math.sin(t * 2.4);
    }

    // Animación del best marker (ring expansivo)
    if (bestMarker.visible) {
      const k = (t % 1.2) / 1.2;
      bestMarker.scale.setScalar(0.6 + k * 2.4);
      bestMarker.material.opacity = 0.85 * (1 - k);
    }

    // Cámara: si hay objetivo de seguimiento, ajustamos posición orbital
    if (cameraFollowVec) {
      const desired = cameraFollowVec.clone()
        .applyMatrix4(planetGroup.matrixWorld)
        .normalize()
        .multiplyScalar(CAMERA_DIST_FOCUSED);
      camera.position.lerp(desired, 0.04);
    } else {
      camera.position.lerp(cameraFocusTarget, 0.025);
    }
    camera.lookAt(0, 0, 0);

    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  // --- Resize ---------------------------------------------------------
  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  });

  // ==========================================================
  // API pública
  // ==========================================================

  async function setPlanet(planetData) {
    currentPlanetData = planetData;
    resetMarkers();
    if (planetMesh) {
      planetGroup.remove(planetMesh);
      planetMesh.geometry.dispose();
      planetMesh.material.map?.dispose();
      planetMesh.material.dispose();
      planetMesh = null;
    }
    rotationSpeed = (2 * Math.PI / ((planetData.rotationPeriodH || 24) * 3600)) * 600;
    const tex = await loadTexture(planetData.texture);
    if (tex) tex.colorSpace = THREE.SRGBColorSpace;
    const geom = new THREE.SphereGeometry(PLANET_DISPLAY_RADIUS, 96, 96);
    const mat  = new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.9,
      metalness: 0.0,
    });
    planetMesh = new THREE.Mesh(geom, mat);
    planetGroup.add(planetMesh);
    // mantenemos los markers como hijos del planetGroup pero por encima del mesh
    markersGroup.position.set(0, 0, 0);
    autoRotate = true;
    cameraFollowVec = null;
    cameraFocusTarget.set(0, 0.4, CAMERA_DIST_IDLE);
  }

  function beginCalculation() {
    isCalculating = true;
    finalRevealed = false;
    finalMarker.group.visible = false;
    bestMarker.visible = false;
    currentMarker.visible = true;
    // zoom suave hacia el planeta
    cameraFocusTarget.set(0, 0.2, CAMERA_DIST_FOCUSED + 0.3);
    autoRotate = false;
  }

  function updateCurrent(latLon) {
    if (!latLon) return;
    const v = latLonToVec3(latLon.lat, latLon.lon, PLANET_DISPLAY_RADIUS * 1.01);
    currentMarker.position.copy(v);
  }

  function updateBest(best) {
    if (!best) return;
    const v = latLonToVec3(best.lat, best.lon, PLANET_DISPLAY_RADIUS * 1.012);
    bestMarker.position.copy(v);
    bestMarker.lookAt(0, 0, 0);
    bestMarker.rotateX(Math.PI / 2);
    bestMarker.visible = true;

    // Cámara sigue al best (rota el planeta de fondo para enfocarlo)
    cameraFollowVec = latLonToVec3(best.lat, best.lon, 1);
  }

  function revealFinal(best, planetRadiusKm) {
    finalRevealed = true;
    isCalculating = false;
    currentMarker.visible = false;
    bestMarker.visible    = false;
    autoRotate = false;
    cameraFollowVec = latLonToVec3(best.lat, best.lon, 1);

    // Posiciona el marcador final
    const surface = latLonToVec3(best.lat, best.lon, PLANET_DISPLAY_RADIUS);
    finalMarker.group.position.copy(surface);
    // El "beam" sale en la dirección normal a la superficie
    finalMarker.group.lookAt(0, 0, 0);
    finalMarker.group.rotateX(Math.PI);
    finalMarker.group.visible = true;

    // Círculo del área vacía
    const angularRadius = best.d / planetRadiusKm;
    updateEmptyCircle(best, angularRadius);
  }

  // Círculo de la región vacía (small circle en la esfera)
  let emptyCircleLine = null;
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
      PLANET_DISPLAY_RADIUS * 1.005,
      128
    );
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat  = new THREE.LineBasicMaterial({ color: 0x5eecff, transparent: true, opacity: 0.85 });
    emptyCircleLine = new THREE.LineLoop(geom, mat);
    markersGroup.add(emptyCircleLine);
  }

  function resetMarkers() {
    currentMarker.visible = false;
    bestMarker.visible    = false;
    finalMarker.group.visible = false;
    if (emptyCircleLine) {
      markersGroup.remove(emptyCircleLine);
      emptyCircleLine.geometry.dispose();
      emptyCircleLine.material.dispose();
      emptyCircleLine = null;
    }
  }

  return {
    setPlanet,
    beginCalculation,
    updateCurrent,
    updateBest,
    revealFinal,
    resetMarkers,
  };
}

// ============================================================
// Helpers geométricos
// ============================================================

/** Lat/lon (°) → posición Vector3 sobre la esfera de radio `r`. */
export function latLonToVec3(lat, lon, r = 1) {
  const phi   = (90 - lat) * Math.PI / 180;
  const theta = (lon + 180) * Math.PI / 180;
  return new THREE.Vector3(
    -r * Math.sin(phi) * Math.cos(theta),
     r * Math.cos(phi),
     r * Math.sin(phi) * Math.sin(theta),
  );
}

/** Pequeño círculo (small circle) en la esfera. */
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
// Creación de marcadores
// ============================================================

function makeDotMarker(colorHex, size = 0.01) {
  const geom = new THREE.SphereGeometry(size, 12, 12);
  const mat  = new THREE.MeshBasicMaterial({ color: colorHex });
  return new THREE.Mesh(geom, mat);
}

function makeBestMarker() {
  // Anillo plano que mira hacia afuera del planeta
  const geom = new THREE.RingGeometry(0.02, 0.04, 32);
  const mat  = new THREE.MeshBasicMaterial({
    color: 0xffcc33, side: THREE.DoubleSide,
    transparent: true, opacity: 0.85,
  });
  const m = new THREE.Mesh(geom, mat);
  return m;
}

function makeFinalMarker() {
  const group = new THREE.Group();

  // Esfera "core" brillante
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(0.018, 24, 24),
    new THREE.MeshBasicMaterial({ color: 0x00ffd5 }),
  );
  group.add(core);

  // Glow exterior (esfera transparente más grande)
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(0.045, 24, 24),
    new THREE.MeshBasicMaterial({
      color: 0x00ffd5, transparent: true, opacity: 0.25,
    }),
  );
  group.add(glow);

  // Beam (cilindro) que sale hacia fuera
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x00ffd5, transparent: true, opacity: 0.7,
  });
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.005, 0.012, 0.4, 12),
    beamMat,
  );
  beam.position.y = -0.2;   // hacia "abajo" en local porque después lookAt + rotateX
  group.add(beam);

  return { group, core, glow, beam };
}

// ============================================================
// Texturas
// ============================================================

function loadTexture(url) {
  return new Promise((resolve) => {
    if (!url) { resolve(null); return; }
    const loader = new THREE.TextureLoader();
    loader.load(url, resolve, undefined, () => resolve(null));
  });
}

// ============================================================
// Starfield
// ============================================================

function makeStarfield(count = 3000, distance = 80) {
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // distribución uniforme en esfera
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
    color: 0xffffff, size: 0.15, transparent: true, opacity: 0.85,
    sizeAttenuation: false,
  });
  return new THREE.Points(geom, mat);
}
