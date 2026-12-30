// Escena Three.js: planeta + OrbitControls + escaneo láser + baliza final.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const PLANET_DISPLAY_RADIUS = 1.0;
const CAMERA_DIST_IDLE      = 3.0;
const CAMERA_DIST_FOCUSED   = 2.3;

// El worker manda ~100 muestras/s: estos tamaños cubren todas las que pueden
// estar vivas a la vez (vida × ritmo) con algo de margen.
const RING_POOL_SIZE = 128;
const RAY_POOL_SIZE  = 48;
const MAX_TANGENTS   = 3;

// Tiempos de la animación (segundos)
const RAY_LIFE       = 0.35;   // aguja láser: baja, impacta y se apaga
const RAY_IMPACT     = 0.3;    // fracción de RAY_LIFE en la que toca suelo
const TRACE_DURATION = 0.55;   // arcos y círculo final, del polo a la costa
const DOT_POP        = 0.22;   // aparición de los puntos de costa
const CIRCLE_GROW    = 0.35;   // crecimiento del círculo en vivo

// Formación de tres emisores que triangula el mejor candidato: radio de su
// órbita, apertura (rad) alrededor del objetivo y velocidad de giro (rad/s)
const PROBE_COUNT  = 3;
const PROBE_ORBIT  = PLANET_DISPLAY_RADIUS * 1.42;
const PROBE_SPREAD = 0.46;
const PROBE_SPIN   = 0.55;

// Transiciones entre mundos (segundos)
const DEPART_DURATION = 0.75;  // el mundo anterior queda atrás
const ARRIVE_DURATION = 1.5;   // el nuevo llega y se asienta
const EPOCH_DURATION  = 1.6;   // barrido láser entre épocas de la Tierra
const TRAVEL_ZOOM     = 0.82;  // la cámara se abre durante el viaje
const TRAVEL_SWEEP    = 0.4;   // deriva de las estrellas en el viaje (rad/s)

// Por debajo de este error (rad) el encuadre se da por terminado.
const FOLLOW_EPSILON = 0.004;

// Encuadre. Un polo no se mira a plomo sino en tres cuartos: la cámara se
// queda por debajo de su latitud y lo deja algo a la derecha. Así la baliza
// se ve de perfil y no miramos a lo largo del eje de rotación.
const CAMERA_TILT_IDLE   = 9.5;      // grados de latitud en reposo
const CAMERA_TILT_FOLLOW = 0.68;     // fracción de la latitud del polo
const CAMERA_YAW_FOLLOW  = 0.24;     // radianes hacia la derecha

// Paleta de cada modo: `primary` = resultado, `scan` = muestreo,
// `lock` = mejor candidato y arcos a la costa.
const PALETTES = {
  'nemo':      { primary: 0x00ffd5, scan: 0x4cc9ff, lock: 0xffbe3b },
  'anti-nemo': { primary: 0x5eecff, scan: 0x4d8dff, lock: 0xffdf9e },
};
const COLOR_SECONDARY = 0x7fd8ff;     // círculo de un runner-up enfocado

// Atmósfera: radio exterior del halo y valores por defecto
const ATMOSPHERE_SCALE     = 1.065;
const ATMOSPHERE_INTENSITY = 0.55;
const DEFAULT_ATMOSPHERE   = { color: '#5599ff', intensity: 0.35 };

export function createScene(canvas) {
  // ---- Renderer / scene / camera ----
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const starfield = makeStarfield(3000, 80);
  scene.add(starfield);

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

  // Retícula lat/lon: vive toda la sesión y es común a todos los planetas,
  // así que la preferencia del usuario sobrevive a los cambios de mundo.
  const graticule = makeGraticule();
  graticule.visible = false;
  let graticuleWanted = false;
  planetGroup.add(graticule);

  // Mundo activo: { group, material, atmosphere, rings, … } de makeWorld().
  let world = null;
  // Mundos que se están yendo; cada uno se libera al terminar su salida.
  const departing = [];       // [{ world, age, start }]
  // Épocas anteriores aún visibles bajo el barrido láser.
  const underlays = [];
  let arrival = null;         // { age, isEpoch } mientras el nuevo se asienta
  let isTravelling = false;   // de camino a un mundo que aún está cargando
  let starSpeed = 0;
  let wipeAngle = -1;         // radio angular de la línea de barrido, o -1
  // Cada setPlanet() recibe un número; si al terminar de cargar ya no es el
  // último, su resultado se descarta (cambio rápido entre mundos).
  let loadToken = 0;
  // Reference to the maskMix uniform of the active material, so setMaskMix()
  // can poke it from outside. Kept on a top-level variable (rather than on
  // mesh.userData) so a stale closure can't accidentally update the wrong
  // material when the user swaps planets mid-render.
  let activeMaskMixUniform = null;

  // Paleta del modo activo; la fija beginCalculation().
  let palette = PALETTES.nemo;
  // Radio del planeta activo, para dibujar el círculo vacío en vivo.
  let activePlanetRadiusKm = 6371;

  // Tamaño de un píxel CSS a distancia 1 de la cámara. Lo comparten todos
  // los shaders de trazo láser: su grosor es constante en pantalla.
  const pixelUniform = { value: 1 };
  function updatePixelUniform() {
    pixelUniform.value =
      2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
      / (window.innerHeight * camera.zoom);
  }
  updatePixelUniform();

  // ---- Efectos láser ----
  // Todo lo que sigue se reserva una sola vez y dura la sesión: animar una
  // búsqueda no crea ni destruye objetos de WebGL.

  // Anillos pegados a la esfera: pings y onda de choque, más tres fijos
  // (círculo vacío, barrido orbital y línea de cambio de época).
  // Las ranuras se reciclan en orden, la más antigua primero.
  const ringBatch = makeRingBatch(RING_POOL_SIZE + 3, pixelUniform);
  markersGroup.add(ringBatch.mesh);
  const rings = Array.from({ length: RING_POOL_SIZE }, () => ({
    active: false, age: 0, life: 1, from: 0, to: 0, width: 1, opacity: 1,
    dir: new THREE.Vector3(), color: new THREE.Color(),
  }));
  let nextRing = 0;

  // Agujas láser que caen sobre cada muestra + haces de los emisores.
  const rayBatch = makeRayBatch(RAY_POOL_SIZE + PROBE_COUNT, pixelUniform);
  markersGroup.add(rayBatch.mesh);
  const rays = Array.from({ length: RAY_POOL_SIZE }, () => ({
    active: false, age: 0,
    from: new THREE.Vector3(), to: new THREE.Vector3(), color: new THREE.Color(),
  }));
  let nextRay = 0;

  // ---- Retícula "best so far" (mira que sigue al mejor) ----
  const bestReticle = makeReticle(0.1);
  bestReticle.visible = false;
  markersGroup.add(bestReticle);
  const bestDir = new THREE.Vector3();
  let bestAge = 0;                  // segundos desde el último salto

  // ---- Emisores orbitales ----
  // Tres puntos de luz en formación sobre el mejor candidato, con sus haces
  // convergiendo en él. Al fijar el resultado se cierran sobre la baliza.
  const probes = {
    on: false, strength: 0,
    dir: new THREE.Vector3(),                   // hacia dónde apunta ahora
    side: new THREE.Vector3(1, 0, 0),           // referencia para el giro
    normal: new THREE.Vector3(), target: new THREE.Vector3(),
    color: new THREE.Color(), meshes: makeProbes(PROBE_COUNT),
  };
  markersGroup.add(...probes.meshes);

  // ---- Barrido orbital durante la búsqueda ----
  let isScanning = false;
  let scanAge = 0;
  const sweepDir = new THREE.Vector3();
  const scanColor = new THREE.Color(), primaryColor = new THREE.Color();

  // ---- Marcador final (baliza láser holográfica) ----
  const finalMarker = makeFinalMarker();
  finalMarker.group.visible = false;
  markersGroup.add(finalMarker.group);
  let finalAge = 0;

  // ---- Círculo del área vacía (en vivo y definitivo) ----
  const emptyCircle = {
    active: false, age: 0, duration: 1, from: 0, to: 0, angle: 0,
    width: 1, opacity: 1, dir: new THREE.Vector3(), color: new THREE.Color(),
  };

  // ---- Arcos a las costas tangentes (la "prueba visual") ----
  const coastArcs = makeCoastArcs(MAX_TANGENTS, pixelUniform);   // { slots, … }
  for (const { line, dot } of coastArcs.slots) markersGroup.add(line, dot);
  let traceAge = 0;                 // reloj común de los arcos

  /** Lleva los colores del modo activo a los materiales permanentes. */
  function applyPalette() {
    bestReticle.material.uniforms.uColor.value.setHex(palette.lock);
    coastArcs.lineMaterial.uniforms.uColor.value.setHex(palette.lock);
    coastArcs.dotMaterial.color.setHex(palette.lock);
    finalMarker.setColor(palette.primary);
    probes.color.setHex(palette.lock);
    probes.meshes[0].material.color.setHex(palette.lock);
    scanColor.setHex(palette.scan);
    primaryColor.setHex(palette.primary);
  }
  applyPalette();

  // Compila ya los shaders (también los de objetos ocultos): si no, el
  // primer escaneo y la primera revelación darían un tirón.
  renderer.compile(scene, camera);

  // ---- Marcadores de runner-ups (polos secundarios) ----
  const runnerUpGroups = [];  // [{ group, circle }] — disposed en reset

  // ---- Estado de la cámara seguir-mejor ----
  let followLatLon = null;          // {lat, lon} o null
  let userIsDragging = false;
  let userTookOver = false;         // ha arrastrado durante esta búsqueda
  let cameraWasTilted = false;      // la inclinación actual la pusimos nosotros
  let isTiltingHome = false;        // volviendo a la inclinación de reposo
  controls.addEventListener('start', () => {
    // La rueda también emite 'start', pero sin estado activo: hacer zoom no
    // cambia hacia dónde mira la cámara, así que no cancela el encuadre.
    if (controls.state === -1) return;
    userIsDragging = true;
    // En cuanto el usuario agarra el globo, manda él: ni tirones al soltar
    // ni nuevos encuadres hasta el resultado final o un focusPole().
    userTookOver = true;
    followLatLon = null;
    isTiltingHome = false;
  });
  controls.addEventListener('end', () => { userIsDragging = false; });

  // ---- Loop principal ----
  const clock = new THREE.Clock();
  const cameraSpherical = new THREE.Spherical();
  const followVec = new THREE.Vector3();

  /** Lleva la cámara a la latitud `tiltDeg`, conservando azimut y distancia.
   *  `ease` = 1 salta directamente; valores menores se acercan poco a poco.
   *  Devuelve lo que faltaba por girar (rad) antes de este paso. */
  function tiltCameraToward(tiltDeg, ease = 1) {
    cameraSpherical.setFromVector3(camera.position);
    const delta = THREE.MathUtils.degToRad(90 - tiltDeg) - cameraSpherical.phi;
    cameraSpherical.phi += delta * ease;
    camera.position.setFromSpherical(cameraSpherical);
    return delta;
  }

  /** Avanza y vuelca a la GPU los anillos, agujas y el círculo vacío. */
  function animateLasers(dt) {
    ringBatch.begin();
    for (const r of rings) {
      if (!r.active) continue;
      r.age += dt;
      if (r.age < 0) continue;            // aún no ha impactado su aguja
      const k = r.age / r.life;
      if (k >= 1) { r.active = false; continue; }
      // Sin expansión (reduced motion): aparece y se desvanece en el sitio.
      const fade = r.from === r.to
        ? Math.sin(Math.PI * k) : Math.pow(1 - k, 1.5);
      ringBatch.push(
        r.dir, r.from + (r.to - r.from) * easeOutCubic(k),
        r.width, r.opacity * fade, r.color,
      );
    }
    if (emptyCircle.active) {
      const c = emptyCircle;
      c.age += dt;
      c.angle = c.from + (c.to - c.from) * easeOutCubic(c.age / c.duration);
      ringBatch.push(c.dir, c.angle, c.width, c.opacity, c.color);
    }
    if (isScanning && !reducedMotion) {
      // Plano orbital que barre el globo entero mientras dura la búsqueda.
      scanAge += dt;
      sweepDir.set(Math.cos(scanAge * 0.9), 0.4, Math.sin(scanAge * 0.9)).normalize();
      ringBatch.push(sweepDir, Math.PI / 2, 5, 0.42 * Math.min(1, scanAge * 2), scanColor);
    }
    if (wipeAngle >= 0) ringBatch.push(Y_AXIS, wipeAngle, 7, 1, primaryColor);
    ringBatch.commit();

    rayBatch.begin();
    animateProbes(dt);
    for (const r of rays) {
      if (!r.active) continue;
      r.age += dt;
      const k = r.age / RAY_LIFE;
      if (k >= 1) { r.active = false; continue; }
      // Baja hasta el suelo y, tras el impacto, se apaga suavemente.
      const reach = Math.min(1, k / RAY_IMPACT);
      const fade  = Math.pow(1 - Math.max(0, k - RAY_IMPACT) / (1 - RAY_IMPACT), 1.6);
      rayBatch.push(r.from, r.to, reach, fade, 3.5, r.color);
    }
    rayBatch.commit();
  }

  /** Mueve los emisores tras el mejor candidato y tiende sus haces. */
  function animateProbes(dt) {
    const p = probes;
    p.strength += ((p.on ? 1 : 0) - p.strength) * (1 - Math.exp(-dt * (p.on ? 5 : 8)));
    const visible = !reducedMotion && (p.on || p.strength > 0.02);
    for (const m of p.meshes) m.visible = visible;
    if (!visible) return;

    // La formación planea hacia el objetivo: sus haces recorren la
    // superficie hasta él en lugar de teletransportarse.
    p.dir.lerp(bestDir, 1 - Math.exp(-dt * 7));
    if (p.dir.lengthSq() < 1e-6) p.dir.copy(bestDir);
    p.dir.normalize();
    // Transporte paralelo de `side`: sin saltos al pasar cerca de un polo.
    p.side.addScaledVector(p.dir, -p.side.dot(p.dir));
    if (p.side.lengthSq() < 1e-6) eastAt(p.dir, p.side);
    p.side.normalize().applyAxisAngle(p.dir, PROBE_SPIN * dt);
    p.normal.crossVectors(p.dir, p.side);
    p.target.copy(p.dir).multiplyScalar(PLANET_DISPLAY_RADIUS * 1.004);

    // Al apagarse se cierran sobre el eje: los tres haces se funden en uno.
    const spread = PROBE_SPREAD * (p.on ? 1 : p.strength);
    p.meshes.forEach((m, i) => {
      const a = (i / PROBE_COUNT) * Math.PI * 2;
      m.position.copy(p.dir).multiplyScalar(Math.cos(spread))
        .addScaledVector(p.side,   Math.sin(spread) * Math.cos(a))
        .addScaledVector(p.normal, Math.sin(spread) * Math.sin(a))
        .multiplyScalar(PROBE_ORBIT);
      m.scale.setScalar(p.strength);
      rayBatch.push(m.position, p.target, 1, 0.8 * p.strength, 4, p.color);
    });
  }

  const viewRight = new THREE.Vector3(), viewUp = new THREE.Vector3();
  const viewBack  = new THREE.Vector3();

  /**
   * Viaje entre mundos. El anterior pasa de largo hacia la izquierda y el
   * nuevo llega desde el fondo a la derecha, mientras la cámara se abre y
   * las estrellas derivan. Entre épocas de la Tierra no hay viaje: el globo
   * se queda y una línea láser lo reescribe de polo a polo.
   */
  function animateTransition(dt) {
    viewRight.setFromMatrixColumn(camera.matrixWorld, 0);
    viewUp.setFromMatrixColumn(camera.matrixWorld, 1);
    viewBack.setFromMatrixColumn(camera.matrixWorld, 2);

    for (let i = departing.length - 1; i >= 0; i--) {
      const d = departing[i];
      d.age += dt;
      const k = reducedMotion ? 1 : d.age / DEPART_DURATION;
      if (k >= 1) {
        disposeWorld(d.world);
        departing.splice(i, 1);
        continue;
      }
      const e = k * k * (2 - k);          // arranca suave y acelera
      d.world.group.position.copy(d.start)
        .addScaledVector(viewRight, -3.6 * e)
        .addScaledVector(viewUp, -0.3 * e)
        .addScaledVector(viewBack, -0.8 * e);
      setWorldFade(d.world, d.fade * (1 - THREE.MathUtils.smoothstep(k, 0.4, 1)));
    }

    wipeAngle = -1;
    if (arrival) {
      arrival.age += dt;
      const k = Math.min(1, reducedMotion
        ? 1 : arrival.age / (arrival.isEpoch ? EPOCH_DURATION : ARRIVE_DURATION));
      if (arrival.isEpoch) {
        const e = THREE.MathUtils.smootherstep(k, 0, 1);
        world.wipeUniform.value = e;
        setWorldGlow(world, e);
        for (const u of underlays) setWorldGlow(u, 1 - e);
        if (k < 1) wipeAngle = Math.acos(THREE.MathUtils.clamp(1 - 2 * e, -1, 1));
      } else {
        const left = Math.pow(1 - k, 4);
        planetGroup.position.set(0, 0, 0)
          .addScaledVector(viewRight, 3.4 * left)
          .addScaledVector(viewUp, 0.4 * left)
          .addScaledVector(viewBack, -5 * left);
        planetGroup.scale.setScalar(1 - 0.25 * left);
        setWorldFade(world, THREE.MathUtils.smoothstep(k, 0, 0.35));
      }
      if (k >= 1) {
        arrival = null;
        disposeUnderlays();
      }
    }

    // Apertura de cámara y deriva de estrellas, con inercia. Usamos el zoom
    // y no la posición: la distancia la controla el usuario con la rueda.
    const cruising = !reducedMotion && (
      isTravelling || (arrival && !arrival.isEpoch && arrival.age < 0.35)
    );
    const inertia = reducedMotion ? 1 : 1 - Math.exp(-dt * 4.5);
    starSpeed += ((cruising ? TRAVEL_SWEEP : 0) - starSpeed) * inertia;
    starfield.rotation.y += starSpeed * dt;
    const zoomTarget = cruising ? TRAVEL_ZOOM : 1;
    if (camera.zoom !== zoomTarget) {
      camera.zoom += (zoomTarget - camera.zoom) * inertia;
      if (Math.abs(zoomTarget - camera.zoom) < 1e-4) camera.zoom = zoomTarget;
      camera.updateProjectionMatrix();
      updatePixelUniform();
    }
  }

  /** Dibuja los arcos del polo a la costa; al llegar, salta su punto. */
  function animateCoastArcs(dt) {
    traceAge += dt;
    const drawn = reducedMotion ? 1 : easeOutCubic(traceAge / TRACE_DURATION);
    const pop   = reducedMotion ? 1 : (traceAge - TRACE_DURATION) / DOT_POP;
    for (const slot of coastArcs.slots) {
      if (!slot.active) continue;
      slot.line.geometry.setDrawRange(0, Math.round(drawn * slot.segments) * 6);
      slot.dot.visible = pop > 0;
      if (pop > 0) slot.dot.scale.setScalar(easeOutBack(pop));
      if (pop > 0 && !slot.arrived) {
        slot.arrived = true;
        if (!reducedMotion) {
          spawnRing(slot.dir, { color: palette.lock, life: 0.6, to: 0.05, width: 3 });
        }
      }
    }
  }

  function tick() {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t  = clock.elapsedTime;
    // Suavizado del seguimiento: 4% por frame a 60 Hz, e igual de rápido
    // en pantallas de 120/144 Hz.
    const followEase = 1 - Math.pow(0.96, dt * 60);

    // Inclinamos la cámara hacia la latitud del best: sin esto los polos de
    // latitud alta (Titán, Encélado) quedan ocultos en el borde del disco.
    // Va antes de controls.update(), que reorienta la cámara al centro.
    let tiltLeft = 0;
    if (followLatLon && !userIsDragging) {
      tiltLeft = tiltCameraToward(followLatLon.lat * CAMERA_TILT_FOLLOW, followEase);
      cameraWasTilted = true;
      isTiltingHome = false;
    } else if (isTiltingHome) {
      // Mundo nuevo: deshacemos la inclinación que dejó el polo anterior.
      const left = tiltCameraToward(CAMERA_TILT_IDLE, reducedMotion ? 1 : followEase);
      if (Math.abs(left) < FOLLOW_EPSILON) isTiltingHome = false;
    }

    // OrbitControls update (damping + autoRotate)
    controls.update();

    // La direccional sigue a la cámara para que el hemisferio visible
    // siempre esté iluminado (el "sol" se mueve con el observador).
    sun.position.copy(camera.position).multiplyScalar(2);

    // Si hay "best" activo y el usuario NO está arrastrando, rotamos el
    // grupo del planeta para acercar el best al frente de la cámara.
    if (followLatLon && !userIsDragging) {
      const v = latLonToVec3(followLatLon.lat, followLatLon.lon, 1, followVec);
      // Ángulo (alrededor de Y) que tiene el punto en local coords
      const angle = Math.atan2(v.x, v.z);
      // Queremos que apunte hacia la cámara: dirección XZ desde origen a cámara
      const camAngle = Math.atan2(camera.position.x, camera.position.z);
      // Rotación deseada del planeta para que best -> cámara
      const targetRot = camAngle - angle + CAMERA_YAW_FOLLOW;
      // Wrap a [-PI, PI) para girar siempre por el camino corto. (El `%` de
      // JS conserva el signo; euclideanModulo no.)
      const delta = THREE.MathUtils.euclideanModulo(
        targetRot - planetGroup.rotation.y + Math.PI, Math.PI * 2,
      ) - Math.PI;
      planetGroup.rotation.y += delta * followEase;
      // Encuadre terminado: soltamos la cámara para que orbitar sea libre.
      if (Math.abs(delta) < FOLLOW_EPSILON && Math.abs(tiltLeft) < FOLLOW_EPSILON) {
        followLatLon = null;
      }
    }

    // Retícula del best: gira despacio y se cierra sobre cada nuevo
    // candidato — estática bajo reduced motion
    if (bestReticle.visible) {
      bestAge += dt;
      const close = reducedMotion ? 1 : easeOutCubic(bestAge / 0.4);
      bestReticle.scale.setScalar(2 - close);
      bestReticle.material.uniforms.uOpacity.value = 0.35 + 0.6 * close;
      bestReticle.material.uniforms.uSpin.value = reducedMotion ? 0 : t * 0.22;
    }

    animateTransition(dt);
    // Arcos antes que láseres: al llegar a la costa lanzan un anillo.
    animateCoastArcs(dt);
    animateLasers(dt);

    // Baliza final: el haz se levanta y la mira se cierra — ya desplegada
    // y sin destellos bajo reduced motion
    if (finalMarker.group.visible) {
      finalAge += dt;
      const rise = reducedMotion ? 1 : easeOutCubic(finalAge / 0.5);
      finalMarker.beam.scale.y = Math.max(0.001, rise);
      finalMarker.reticle.scale.setScalar(2.2 - 1.2 * rise);
      finalMarker.reticle.material.uniforms.uOpacity.value = 0.95 * rise;
      finalMarker.reticle.material.uniforms.uSpin.value = reducedMotion ? 0 : t * 0.08;
      finalMarker.sheath.material.uniforms.uTime.value = reducedMotion ? 0 : t;
      finalMarker.sheath.material.uniforms.uPulse.value = reducedMotion ? 0 : 1;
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
    updatePixelUniform();
  });

  // =========================================================================
  // API pública
  // =========================================================================

  async function setPlanet(planetData) {
    const token = ++loadToken;
    activePlanetRadiusKm = planetData.radiusKm || 6371;
    resetMarkers();
    activeMaskMixUniform = null;

    // Two epochs of the same Earth morph in place; anything else is a trip.
    // The old epoch stays on screen while the new one loads; so does the old
    // world under reduced motion, where the swap is instant.
    const epochMa = planetData.epochMa ?? null;
    const isEpoch = epochMa !== null && world !== null && world.epochMa !== null;
    isTravelling = !isEpoch;
    if (!isEpoch && !reducedMotion) departWorld();

    // Load both the visual texture and the algorithm's B/W mask in
    // parallel. The mask is bound as a secondary sampler used by the
    // injected shader chunk below — at uMaskMix=0 it's invisible, at
    // uMaskMix=1 it fully replaces the diffuse colour.
    const [tex, rawMaskTex] = await Promise.all([
      loadTexture(planetData.texture),
      loadTexture(planetData.mask),
    ]);
    // Another setPlanet() started while we were loading: it owns the scene
    // now. Adding our mesh too would overlap both worlds and leak one.
    if (token !== loadToken) {
      tex?.dispose();
      rawMaskTex?.dispose();
      return;
    }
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

    const next = makeWorld(planetData, tex, maskTex);
    next.epochMa = epochMa;
    isTravelling = false;

    if (isEpoch && world) {
      underlays.push(world);
      arrival = { age: 0, isEpoch: true };
      next.wipeUniform.value = 0;
      setWorldGlow(next, 0);
      // An unfinished fly-in of the previous epoch would never complete.
      planetGroup.position.set(0, 0, 0);
      planetGroup.scale.setScalar(1);
      setWorldFade(world, 1);
    } else {
      if (world) disposeWorld(world);      // only under reduced motion
      arrival = { age: 0, isEpoch: false };
      setWorldFade(next, 0);
      planetGroup.rotation.set(0, 0, 0);
      isTiltingHome = cameraWasTilted;
      cameraWasTilted = false;
    }
    world = next;
    planetGroup.add(world.group);
    activeMaskMixUniform = world.maskMixUniform;
    graticule.visible = graticuleWanted;

    // Reset visual state
    autoRotateWanted = true;
    applyAutoRotate();
    controls.autoRotateSpeed = 0.35;
    followLatLon = null;
  }

  /** Builds everything that belongs to one world, ready to add to the scene. */
  function makeWorld(planetData, tex, maskTex) {
    const geom = new THREE.SphereGeometry(PLANET_DISPLAY_RADIUS, 96, 96);
    const mat  = new THREE.MeshStandardMaterial({
      map: tex,
      // Always transparent, so fading in and out never recompiles the shader.
      transparent: true,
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
    // 0 → 1: how much of the globe the epoch scan line has revealed.
    const wipeUniform = { value: 1 };

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uMaskMap = maskMapUniform;
      shader.uniforms.uMaskMix = maskMixUniform;
      shader.uniforms.uWipe = wipeUniform;
      shader.uniforms.uWipeColor = { value: primaryColor };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
         varying float vWipeY;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
         vWipeY = position.y;`);
      // Declare uniforms once, right after <common>.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <common>',
        `#include <common>
         uniform sampler2D uMaskMap;
         uniform float     uMaskMix;
         uniform float     uWipe;
         uniform vec3      uWipeColor;
         varying float     vWipeY;`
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
         #endif
         // Distance behind the scan line, which travels north → south.
         float wipeBehind = vWipeY / ${PLANET_DISPLAY_RADIUS.toFixed(1)} - (1.0 - 2.0 * uWipe);
         if (uWipe < 1.0 && wipeBehind < 0.0) discard;`
      );
      // Freshly scanned ground glows and cools down behind the line.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `outgoingLight += uWipeColor * 0.55 * exp(-20.0 * wipeBehind)
                          * (1.0 - smoothstep(0.92, 1.0, uWipe));
         #include <opaque_fragment>`
      );
    };

    const group = new THREE.Group();
    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = -5;        // after the stars, before halo and markers
    group.add(mesh);

    // Atmosphere: undefined → subtle default, null → airless world.
    const atmosphere = planetData.atmosphere === undefined
      ? DEFAULT_ATMOSPHERE : planetData.atmosphere;
    const atmosphereMesh = atmosphere ? makeAtmosphere(atmosphere) : null;
    if (atmosphereMesh) group.add(atmosphereMesh);
    const ringsMesh = planetData.rings ? makePlanetRings(planetData.rings) : null;
    if (ringsMesh) group.add(ringsMesh);

    return {
      group, mesh, atmosphereMesh, ringsMesh, maskMixUniform, wipeUniform, maskTex,
      glow: atmosphereMesh?.material.uniforms.uIntensity.value ?? 0,
      ringsOpacity: ringsMesh?.material.uniforms.uOpacity.value ?? 0,
      epochMa: null,
    };
  }

  /** Opacity of a whole world: surface, halo and rings. */
  function setWorldFade(w, fade) {
    w.mesh.material.opacity = fade;
    if (w.ringsMesh) w.ringsMesh.material.uniforms.uOpacity.value = w.ringsOpacity * fade;
    setWorldGlow(w, fade);
  }

  function setWorldGlow(w, k) {
    if (w.atmosphereMesh) w.atmosphereMesh.material.uniforms.uIntensity.value = w.glow * k;
  }

  /** Frees every GPU resource owned by a world. */
  function disposeWorld(w) {
    w.group.removeFromParent();
    for (const m of [w.mesh, w.atmosphereMesh, w.ringsMesh]) {
      m?.geometry.dispose();
      m?.material.dispose();
    }
    // The mask isn't attached to a standard map slot, so it's on us to free
    // it. When it failed to load it IS the visual texture (dispose once).
    const visualTex = w.mesh.material.map;
    visualTex?.dispose();
    if (w.maskTex !== visualTex) w.maskTex?.dispose();
  }

  function disposeUnderlays() {
    for (const u of underlays) disposeWorld(u);
    underlays.length = 0;
  }

  /** Detaches the active world and sends it off; tick() frees it later. */
  function departWorld() {
    if (!world) return;
    disposeUnderlays();
    world.wipeUniform.value = 1;
    // Its own copy of the current pose: planetGroup is for the next world.
    world.group.position.copy(planetGroup.position);
    world.group.quaternion.copy(planetGroup.quaternion);
    world.group.scale.copy(planetGroup.scale);
    scene.add(world.group);
    departing.push({
      world, age: 0, start: planetGroup.position.clone(), fade: world.mesh.material.opacity,
    });
    world = null;
    arrival = null;
    graticule.visible = false;
  }

  /** Muestra u oculta la retícula de latitud/longitud. */
  function setGraticuleVisible(visible) {
    graticuleWanted = Boolean(visible);
    graticule.visible = graticuleWanted && world !== null;
  }

  /** Update the texture↔mask fade. Value is clamped to [0, 1]. */
  function setMaskMix(value) {
    if (!activeMaskMixUniform) return;
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    activeMaskMixUniform.value = Math.max(0, Math.min(1, n));
  }

  /** Empieza una búsqueda. `mode` ('nemo' | 'anti-nemo') elige la paleta. */
  function beginCalculation(mode = 'nemo') {
    resetMarkers();
    palette = PALETTES[mode] || PALETTES.nemo;
    applyPalette();
    autoRotateWanted = false;             // dejamos al planet group el control
    applyAutoRotate();
    followLatLon = null;
    userTookOver = false;
    isScanning = true;
    scanAge = 0;
  }

  /** Búsqueda cancelada: limpia los marcadores y devuelve la rotación. */
  function endCalculation() {
    resetMarkers();
    autoRotateWanted = true;
    applyAutoRotate();
  }

  /**
   * Lanza un anillo láser que se expande por la superficie desde `dir`
   * (vector unitario). `from` / `to` son radios angulares en radianes y
   * `width` el semiancho del trazo, halo incluido, en píxeles.
   */
  function spawnRing(dir, {
    color, life = 1, from = 0.004, to = 0.05, width = 2.5, opacity = 0.9, delay = 0,
  }) {
    const ring = rings[nextRing];
    nextRing = (nextRing + 1) % rings.length;
    ring.active = true;
    ring.age = -delay;
    ring.life = life;
    ring.from = from;
    // Reduced motion: el anillo no se expande, solo aparece y se desvanece.
    ring.to = reducedMotion ? from : to;
    ring.width = width;
    ring.opacity = opacity;
    ring.dir.copy(dir);
    ring.color.setHex(color);
  }

  /** Aguja láser desde la órbita hasta la superficie en `dir`. */
  function spawnRay(dir, color, height) {
    const ray = rays[nextRay];
    nextRay = (nextRay + 1) % rays.length;
    ray.active = true;
    ray.age = 0;
    ray.color.setHex(color);
    ray.to.copy(dir).multiplyScalar(PLANET_DISPLAY_RADIUS * 1.002);
    // Cae algo inclinada (hacia el este): a plomo, las del centro del disco
    // se verían de punta, como un simple píxel.
    eastAt(dir, ray.from).multiplyScalar(0.45 * height)
      .addScaledVector(dir, PLANET_DISPLAY_RADIUS + height);
  }

  const spawnDir = new THREE.Vector3();

  function updateCurrent(latLon) {
    if (!latLon) return;
    latLonToVec3(latLon.lat, latLon.lon, 1, spawnDir);
    if (reducedMotion) {
      spawnRing(spawnDir, { color: palette.scan, life: 0.85, opacity: 0.6 });
      return;
    }
    spawnRay(spawnDir, palette.scan, 0.3);
    spawnRing(spawnDir, {
      color: palette.scan, life: 0.7, to: 0.05, opacity: 0.95,
      delay: RAY_LIFE * RAY_IMPACT,       // el anillo nace con el impacto
    });
  }

  function updateBest(best) {
    if (!best) return;
    latLonToVec3(best.lat, best.lon, 1, spawnDir);

    // La mira solo vuelve a cerrarse si el candidato salta de sitio; los
    // retoques finos de la fase "refine" la harían parpadear.
    if (!bestReticle.visible || spawnDir.angleTo(bestDir) > 0.03) bestAge = 0;
    bestDir.copy(spawnDir);
    placeOnSurface(bestReticle, bestDir, PLANET_DISPLAY_RADIUS * 1.012);
    bestReticle.visible = true;
    if (!probes.on) probes.dir.copy(bestDir);
    probes.on = true;

    if (!reducedMotion) spawnRay(bestDir, palette.lock, 0.5);
    spawnRing(bestDir, {
      color: palette.lock, life: 1.0, from: 0.02, to: 0.16, width: 3,
    });

    // Círculo vacío en vivo: salta al nuevo centro y crece desde el radio
    // del candidato anterior.
    if (best.d > 0) {
      updateEmptyCircle(bestDir, best.d / activePlanetRadiusKm, {
        color: palette.primary, opacity: 0.5, width: 3,
        from: emptyCircle.active ? emptyCircle.angle : 0,
        duration: CIRCLE_GROW,
      });
    }

    // La cámara/planeta seguirán este lat/lon, salvo que el usuario haya
    // preferido mirar a otro lado durante la búsqueda.
    if (!userTookOver) followLatLon = { lat: best.lat, lon: best.lon };
  }

  function revealFinal(best, planetRadiusKm = activePlanetRadiusKm) {
    clearScan();

    // Baliza en la superficie, con +Y local apuntando hacia fuera
    const dir = latLonToVec3(best.lat, best.lon, 1);
    bestDir.copy(dir);           // los emisores se cierran justo aquí
    placeOnSurface(finalMarker.group, dir, PLANET_DISPLAY_RADIUS);
    finalMarker.group.rotateX(Math.PI / 2);
    finalMarker.group.visible = true;
    finalAge = 0;

    // Onda de choque: rebasa el círculo vacío y se disipa
    if (!reducedMotion) {
      spawnRing(dir, {
        color: palette.primary, life: 0.9, width: 7, opacity: 1,
        to: Math.min(Math.PI * 0.9, Math.max(0.4, 1.35 * best.d / planetRadiusKm)),
      });
    }

    // Círculo vacío, arcos a las costas y follow al best
    focusPole(best, planetRadiusKm);
  }

  /**
   * Encuadra un polo ya calculado (el principal o un runner-up): gira el
   * globo hacia él, mueve allí el círculo destacado y dibuja sus arcos a
   * las costas tangentes. La baliza se queda siempre en el principal.
   */
  function focusPole(
    pole, planetRadiusKm = activePlanetRadiusKm, { isPrimary = true } = {},
  ) {
    if (!pole) return;
    // El círculo se abre al mismo ritmo que avanzan los arcos: sus puntas
    // lo empujan hasta que toca tierra en las costas tangentes.
    const dir = latLonToVec3(pole.lat, pole.lon, 1);
    updateEmptyCircle(dir, pole.d / planetRadiusKm, {
      color: isPrimary ? palette.primary : COLOR_SECONDARY,
      opacity: 1, width: 4.5, from: 0, duration: TRACE_DURATION,
    });
    updateCoastArcs(dir, tangentsOf(pole));

    followLatLon = { lat: pole.lat, lon: pole.lon };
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

  /**
   * Arcos de círculo máximo desde un polo hasta las costas que sostienen su
   * círculo vacío (hasta 3, todas a la misma distancia): la prueba visual de
   * que el círculo de verdad toca tierra y no puede crecer más.
   */
  function updateCoastArcs(fromDir, tangents) {
    clearCoastArcs();
    tangents.forEach((to, i) => {
      const slot = coastArcs.slots[i];
      latLonToVec3(to.lat, to.lon, 1, slot.dir);
      slot.segments = fillArcRibbon(slot.line.geometry, fromDir, slot.dir);
      slot.line.geometry.setDrawRange(0, 0);      // lo despliega tick()
      slot.line.visible = true;
      slot.dot.position.copy(slot.dir).multiplyScalar(PLANET_DISPLAY_RADIUS * 1.004);
      slot.arrived = false;
      slot.active = true;
    });
    traceAge = 0;
  }

  function clearCoastArcs() {
    for (const slot of coastArcs.slots) {
      slot.active = false;
      slot.line.visible = false;
      slot.dot.visible = false;
    }
  }

  /** Círculo vacío centrado en `dir`, creciendo de `from` a `angle` (rad). */
  function updateEmptyCircle(dir, angle, { color, opacity, width, from, duration }) {
    emptyCircle.active = true;
    emptyCircle.dir.copy(dir);
    emptyCircle.from = reducedMotion ? angle : from;
    emptyCircle.to = angle;
    emptyCircle.angle = emptyCircle.from;
    emptyCircle.age = 0;
    emptyCircle.duration = duration;
    emptyCircle.color.setHex(color);
    emptyCircle.opacity = opacity;
    emptyCircle.width = width;
  }

  /** Apaga lo propio de una búsqueda en curso. Los emisores no se cortan
   *  en seco: se cierran sobre el objetivo mientras se apagan. */
  function clearScan() {
    isScanning = false;
    probes.on = false;
    for (const r of rings) r.active = false;
    for (const r of rays)  r.active = false;
    bestReticle.visible = false;
  }

  function resetMarkers() {
    clearScan();
    probes.strength = 0;
    finalMarker.group.visible = false;
    emptyCircle.active = false;
    clearCoastArcs();
    clearRunnerUps();
    followLatLon = null;
  }

  /**
   * PNG (data URL) de lo que se ve ahora mismo. El buffer de WebGL se vacía
   * tras componer cada frame, así que hay que renderizar y leer en la misma
   * tarea. El fondo de la web es CSS; aquí lo pintamos opaco para que la
   * imagen no salga transparente.
   */
  function captureSnapshot() {
    renderer.setClearColor(0x050507, 1);
    renderer.render(scene, camera);
    const dataUrl = canvas.toDataURL('image/png');
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, camera);
    return dataUrl;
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
    setGraticuleVisible,
    focusPole,
    captureSnapshot,
  };
}

/** Costas tangentes de un polo: hasta 3, o solo `nearest` en datos antiguos. */
function tangentsOf(pole) {
  if (pole.tangents?.length) return pole.tangents.slice(0, MAX_TANGENTS);
  return pole.nearest ? [pole.nearest] : [];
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

/** `target` permite reutilizar un vector en código que corre por frame. */
export function latLonToVec3(lat, lon, r = 1, target = new THREE.Vector3()) {
  const phi   = (90 - lat) * Math.PI / 180;
  const theta = (lon + 180) * Math.PI / 180;
  return target.set(
    -r * Math.sin(phi) * Math.cos(theta),
     r * Math.cos(phi),
     r * Math.sin(phi) * Math.sin(theta),
  );
}

/** Vector unitario hacia el este en `dir` (arbitrario en los polos). */
function eastAt(dir, target) {
  if (Math.abs(dir.y) > 0.9999) return target.set(1, 0, 0);
  return target.set(dir.z, 0, -dir.x).normalize();      // Y × dir
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const basisEast = new THREE.Vector3(), basisNorth = new THREE.Vector3();
const basisMatrix = new THREE.Matrix4();

/** Tumba `obj` sobre la esfera: +X = este, +Y = norte, +Z = hacia fuera. */
function placeOnSurface(obj, dir, radius) {
  eastAt(dir, basisEast);
  basisNorth.crossVectors(dir, basisEast);
  obj.quaternion.setFromRotationMatrix(
    basisMatrix.makeBasis(basisEast, basisNorth, dir),
  );
  obj.position.copy(dir).multiplyScalar(radius);
}

function easeOutCubic(k) {
  const u = 1 - Math.max(0, Math.min(1, k));
  return 1 - u * u * u;
}

/** Como easeOutCubic, pero se pasa un poco y vuelve: efecto "pop". */
function easeOutBack(k) {
  const u = Math.max(0, Math.min(1, k)) - 1;
  return 1 + 2.7 * u * u * u + 1.7 * u * u;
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
// Trazo láser: núcleo fino + halo, con grosor constante en píxeles
// ============================================================
/** Perfil transversal del trazo; `s` va de -1 a 1 entre ambos bordes. */
const LASER_PROFILE_GLSL = /* glsl */`
  float laserCore(float s) { return 1.0 - smoothstep(0.14, 0.40, abs(s)); }
  float laserGlow(float s) { return exp(-5.0 * s * s) * (1.0 - smoothstep(0.6, 1.0, abs(s))); }
`;

/** Fragment shader común a los anillos y a los arcos de costa. */
const LASER_LINE_FRAGMENT = /* glsl */`
  varying vec3  vColor;
  varying float vSide;
  varying float vOpacity;
  ${LASER_PROFILE_GLSL}
  void main() {
    float core = laserCore(vSide);
    float a = max(core, 0.45 * laserGlow(vSide)) * vOpacity;
    gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.35 * core), a);
    #include <colorspace_fragment>
  }
`;

/** Atributo por instancia que se reescribe en cada frame. */
function dynamicAttribute(capacity, itemSize) {
  return new THREE.InstancedBufferAttribute(
    new Float32Array(capacity * itemSize), itemSize,
  ).setUsage(THREE.DynamicDrawUsage);
}

/**
 * Lote de piezas instanciadas: una sola draw call y buffers fijos. En cada
 * frame se llama a begin(), se escriben las piezas vivas y commit() dibuja
 * solo esas.
 */
function makeBatch(geom, material, attributes) {
  for (const [name, attr] of Object.entries(attributes)) geom.setAttribute(name, attr);
  geom.instanceCount = 0;
  const mesh = new THREE.Mesh(geom, material);
  mesh.frustumCulled = false;       // las posiciones las decide el shader
  mesh.visible = false;
  return {
    mesh,
    count: 0,
    begin() { this.count = 0; },
    commit() {
      mesh.visible = this.count > 0;
      geom.instanceCount = this.count;
      if (!mesh.visible) return;
      for (const attr of Object.values(attributes)) attr.needsUpdate = true;
    },
  };
}

/**
 * Anillos tumbados sobre la esfera. El vertex shader los curva según su
 * radio angular, así que sirven igual para un ping que para un círculo
 * máximo, y siempre con el mismo grosor en pantalla.
 */
function makeRingBatch(capacity, pixelUniform) {
  const SEGMENTS = 128;
  const geom = new THREE.InstancedBufferGeometry();
  const verts = [], index = [];
  for (let i = 0; i <= SEGMENTS; i++) {
    const a = (i / SEGMENTS) * Math.PI * 2;
    verts.push(a, -1, 0, a, 1, 0);        // x = azimut, y = borde
    if (i < SEGMENTS) {
      const v = i * 2;
      index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
    }
  }
  geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geom.setIndex(index);

  const aDir   = dynamicAttribute(capacity, 3);
  const aShape = dynamicAttribute(capacity, 3);   // radio, semiancho, opacidad
  const aColor = dynamicAttribute(capacity, 3);
  const batch = makeBatch(geom, new THREE.ShaderMaterial({
    uniforms: {
      uPixel:  pixelUniform,
      uRadius: { value: PLANET_DISPLAY_RADIUS * 1.006 },
    },
    vertexShader: /* glsl */`
      uniform float uPixel;
      uniform float uRadius;
      attribute vec3 aDir;
      attribute vec3 aShape;
      attribute vec3 aColor;
      varying vec3  vColor;
      varying float vSide;
      varying float vOpacity;
      void main() {
        vec3 ref = abs(aDir.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 t = normalize(cross(ref, aDir));
        vec3 b = cross(aDir, t);
        vec3 ray = t * cos(position.x) + b * sin(position.x);

        vec3 onRing = aDir * cos(aShape.x) + ray * sin(aShape.x);
        float depth = -(modelViewMatrix * vec4(onRing * uRadius, 1.0)).z;
        float halfWidth = aShape.y * uPixel * depth / uRadius;
        float angle = max(0.0, aShape.x + position.y * halfWidth);

        vColor   = aColor;
        vSide    = position.y;
        vOpacity = aShape.z;
        vec3 p = (aDir * cos(angle) + ray * sin(angle)) * uRadius;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: LASER_LINE_FRAGMENT,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  }), { aDir, aShape, aColor });

  batch.push = (dir, angle, width, opacity, color) => {
    if (batch.count >= capacity) return;
    const i = batch.count++;
    dir.toArray(aDir.array, i * 3);
    aShape.setXYZ(i, angle, width, opacity);
    color.toArray(aColor.array, i * 3);
  };
  return batch;
}

/** Rayos láser entre dos puntos: cintas que siempre miran a la cámara. */
function makeRayBatch(capacity, pixelUniform) {
  const geom = new THREE.InstancedBufferGeometry();
  // x = borde, y = altura (0 en la superficie, 1 en el emisor)
  geom.setAttribute('position', new THREE.Float32BufferAttribute(
    [-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3,
  ));
  geom.setIndex([0, 1, 2, 2, 1, 3]);

  const aFrom  = dynamicAttribute(capacity, 3);
  const aTo    = dynamicAttribute(capacity, 3);
  const aShape = dynamicAttribute(capacity, 3);   // recorrido, semiancho, opacidad
  const aColor = dynamicAttribute(capacity, 3);
  const batch = makeBatch(geom, new THREE.ShaderMaterial({
    uniforms: { uPixel: pixelUniform },
    vertexShader: /* glsl */`
      uniform float uPixel;
      attribute vec3 aFrom;
      attribute vec3 aTo;
      attribute vec3 aShape;
      attribute vec3 aColor;
      varying vec3  vColor;
      varying vec2  vUvRay;
      varying float vReach;
      varying float vOpacity;
      void main() {
        vec3 from = (modelViewMatrix * vec4(aFrom, 1.0)).xyz;
        vec3 to   = (modelViewMatrix * vec4(aTo, 1.0)).xyz;
        vec3 p = mix(to, from, position.y);
        // El 1e-5 evita un vector nulo si el rayo apunta justo a la cámara.
        vec3 side = normalize(cross(from - to, p) + vec3(1e-5, 0.0, 0.0));
        p += side * position.x * aShape.y * uPixel * -p.z;

        vColor   = aColor;
        vUvRay   = position.xy;
        vReach   = aShape.x;
        vOpacity = aShape.z;
        gl_Position = projectionMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3  vColor;
      varying vec2  vUvRay;
      varying float vReach;
      varying float vOpacity;
      ${LASER_PROFILE_GLSL}
      void main() {
        // La punta baja de 1 a 0; detrás deja una estela que se atenúa.
        float behind = vUvRay.y - (1.0 - vReach);
        float trail  = smoothstep(-0.02, 0.02, behind) * exp(-1.6 * max(behind, 0.0));
        float top    = 1.0 - smoothstep(0.85, 1.0, vUvRay.y) * 0.6;
        float core   = laserCore(vUvRay.x);
        float a = (core + 0.5 * laserGlow(vUvRay.x)) * trail * top * vOpacity;
        gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.3 * core), min(a, 1.0));
        #include <colorspace_fragment>
      }
    `,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  }), { aFrom, aTo, aShape, aColor });

  batch.push = (from, to, reach, opacity, width, color) => {
    if (batch.count >= capacity) return;
    const i = batch.count++;
    from.toArray(aFrom.array, i * 3);
    to.toArray(aTo.array, i * 3);
    aShape.setXYZ(i, reach, width, opacity);
    color.toArray(aColor.array, i * 3);
  };
  return batch;
}

/** Puntos de luz de los emisores orbitales (comparten geometría y material). */
function makeProbes(count) {
  const geom = new THREE.SphereGeometry(0.009, 12, 12);
  const mat  = new THREE.MeshBasicMaterial({ toneMapped: false });
  return Array.from({ length: count }, () => {
    const mesh = new THREE.Mesh(geom, mat);
    mesh.visible = false;
    return mesh;
  });
}

// ============================================================
// Arcos de costa: cintas láser del polo a cada punto tangente
// ============================================================
const ARC_SEGMENTS = 96;

/** Reserva `count` arcos con su punto. Se reutilizan en cada resultado. */
function makeCoastArcs(count, pixelUniform) {
  const lineMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uPixel: pixelUniform,
      uColor: { value: new THREE.Color() },
      uWidth: { value: 4.5 },
    },
    vertexShader: /* glsl */`
      uniform float uPixel;
      uniform float uWidth;
      uniform vec3  uColor;
      attribute vec3  aAcross;
      attribute float aSide;
      varying vec3  vColor;
      varying float vSide;
      varying float vOpacity;
      void main() {
        float depth = -(modelViewMatrix * vec4(position, 1.0)).z;
        vec3 p = position + aAcross * aSide * uWidth * uPixel * depth;
        vColor   = uColor;
        vSide    = aSide;
        vOpacity = 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: LASER_LINE_FRAGMENT,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const dotMaterial = new THREE.MeshBasicMaterial({ toneMapped: false });
  const dotGeometry = new THREE.SphereGeometry(0.012, 16, 16);

  const slots = Array.from({ length: count }, () => {
    const n = (ARC_SEGMENTS + 1) * 2;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geom.setAttribute('aAcross',  new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    const sides = new Float32Array(n), index = [];
    for (let i = 0; i <= ARC_SEGMENTS; i++) {
      const v = i * 2;
      sides[v] = -1; sides[v + 1] = 1;
      if (i < ARC_SEGMENTS) index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3);
    }
    geom.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
    geom.setIndex(index);

    const line = new THREE.Mesh(geom, lineMaterial);
    line.frustumCulled = false;     // sus vértices cambian con cada polo
    line.visible = false;
    const dot = new THREE.Mesh(dotGeometry, dotMaterial);
    dot.visible = false;
    return { line, dot, dir: new THREE.Vector3(), segments: 0, active: false, arrived: false };
  });
  return { slots, lineMaterial, dotMaterial };
}

/** Escribe en `geom` la cinta de `a` a `b`. Devuelve sus segmentos útiles. */
function fillArcRibbon(geom, a, b) {
  const pts = greatCircleArc(a, b, PLANET_DISPLAY_RADIUS * 1.01, ARC_SEGMENTS);
  const across = new THREE.Vector3().crossVectors(a, b).normalize();
  const { position, aAcross } = geom.attributes;
  pts.forEach((p, i) => {
    for (const v of [i * 2, i * 2 + 1]) {
      position.setXYZ(v, p.x, p.y, p.z);
      aAcross.setXYZ(v, across.x, across.y, across.z);
    }
  });
  position.needsUpdate = true;
  aAcross.needsUpdate = true;
  return pts.length - 1;
}

// ============================================================
// Retícula de puntería: dibujada por píxel, nítida a cualquier escala
// ============================================================
/** Mira plana en el plano XY: arcos giratorios, marcas de grado y cruz. */
function makeReticle(radius) {
  return new THREE.Mesh(
    new THREE.PlaneGeometry(radius * 2, radius * 2),
    new THREE.ShaderMaterial({
      uniforms: {
        uColor:   { value: new THREE.Color() },
        uOpacity: { value: 1 },
        uSpin:    { value: 0 },             // vueltas
      },
      vertexShader: /* glsl */`
        varying vec2 vP;
        void main() {
          vP = uv * 2.0 - 1.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3  uColor;
        uniform float uOpacity;
        uniform float uSpin;
        varying vec2 vP;
        const float TAU = 6.2831853;

        // Línea de semiancho w a distancia d de su eje.
        float stroke(float d, float w, float px) { return 1.0 - smoothstep(w, w + px, d); }
        // 1 entre los radios a y b.
        float band(float r, float a, float b, float px) {
          return smoothstep(a - px, a, r) * (1.0 - smoothstep(b, b + px, r));
        }
        // Distancia al más cercano de n radios repartidos por la vuelta.
        float spoke(vec2 p, float r, float n, float turn) {
          float a = (atan(p.y, p.x) / TAU + turn) * n;
          return abs(fract(a + 0.5) - 0.5) / n * TAU * r;
        }

        void main() {
          float r  = length(vP);
          float px = max(fwidth(vP.x), fwidth(vP.y));

          // Tres arcos exteriores que giran, separados por huecos.
          float gap  = smoothstep(0.16, 0.16 + px, spoke(vP, r, 3.0, uSpin));
          float ring = stroke(abs(r - 0.86), 0.016, px) * gap;
          // Marcas de grado cada 15°, en sentido contrario.
          float ticks = band(r, 0.66, 0.75, px)
                      * stroke(spoke(vP, r, 24.0, -0.5 * uSpin), 0.006, px);
          // Cruz fija norte-sur-este-oeste.
          float hair = (band(r, 0.36, 0.58, px) + band(r, 0.92, 0.99, px))
                     * stroke(spoke(vP, r, 4.0, 0.0), 0.010, px);
          float inner = stroke(abs(r - 0.27), 0.010, px);
          float dot_  = stroke(r, 0.06, px);

          float line = max(max(ring, 0.7 * ticks), max(max(hair, 0.85 * inner), dot_));
          float glow = 0.26 * exp(-4.5 * r * r) * (1.0 - smoothstep(0.75, 1.0, r));
          gl_FragColor = vec4(mix(uColor, vec3(1.0), 0.6 * dot_), max(line, glow) * uOpacity);
          #include <colorspace_fragment>
        }
      `,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
    }),
  );
}

// ============================================================
// Marcador final: baliza láser holográfica
// ============================================================
/** El eje +Y local apunta hacia fuera del planeta. */
function makeFinalMarker() {
  const HEIGHT = 0.5;
  const group = new THREE.Group();
  const beam  = new THREE.Group();        // aguja + funda; crece en Y al fijarse
  group.add(beam);

  // Núcleo: aguja muy fina, casi blanca
  const core = new THREE.Mesh(
    new THREE.CylinderGeometry(0.0008, 0.0042, HEIGHT, 12, 1, true),
    new THREE.MeshBasicMaterial({ toneMapped: false }),
  );
  core.position.y = HEIGHT / 2;
  beam.add(core);

  // Funda: cono translúcido con pulsos de luz que suben
  const sheath = new THREE.Mesh(
    new THREE.CylinderGeometry(0.006, 0.026, HEIGHT, 32, 1, true),
    new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color() },
        uTime:  { value: 0 },
        uPulse: { value: 1 },             // 0 = sin destellos
      },
      vertexShader: /* glsl */`
        varying float vHeight;
        varying vec3  vNormalView;
        varying vec3  vViewPos;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vHeight     = uv.y;
          vNormalView = normalMatrix * normal;
          vViewPos    = mv.xyz;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3  uColor;
        uniform float uTime;
        uniform float uPulse;
        varying float vHeight;
        varying vec3  vNormalView;
        varying vec3  vViewPos;
        void main() {
          // Más densa de frente que en el contorno: parece un volumen.
          float facing = abs(dot(normalize(vNormalView), normalize(vViewPos)));
          float body   = facing * facing * pow(1.0 - vHeight, 1.3);
          float wave   = 0.5 + 0.5 * sin(vHeight * 26.0 - uTime * 7.0);
          float pulse  = uPulse * pow(wave, 10.0) * (1.0 - vHeight);
          gl_FragColor = vec4(uColor, 0.42 * body + 0.5 * facing * pulse);
          #include <colorspace_fragment>
        }
      `,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
    }),
  );
  sheath.position.y = HEIGHT / 2;
  beam.add(sheath);

  // Mira de precisión en el suelo
  const reticle = makeReticle(0.085);
  reticle.rotation.x = -Math.PI / 2;
  reticle.position.y = 0.012;
  group.add(reticle);

  function setColor(hex) {
    core.material.color.setHex(hex).lerp(new THREE.Color(0xffffff), 0.55);
    sheath.material.uniforms.uColor.value.setHex(hex);
    reticle.material.uniforms.uColor.value.setHex(hex);
  }

  return { group, beam, sheath, reticle, setColor };
}

// ============================================================
// Atmósfera: halo Fresnel alrededor del limbo
// ============================================================
/**
 * Esfera algo mayor que el planeta con brillo aditivo concentrado en el
 * limbo. El término Fresnel se calcula por píxel a partir del parámetro de
 * impacto del rayo (su distancia al centro del planeta), no de las normales
 * interpoladas: así el borde queda liso y coincide con la silueta real sea
 * cual sea la distancia de la cámara.
 */
function makeAtmosphere({ color, intensity = ATMOSPHERE_INTENSITY }) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor:        { value: new THREE.Color(color ?? DEFAULT_ATMOSPHERE.color) },
      uIntensity:    { value: intensity },
      uPlanetRadius: { value: PLANET_DISPLAY_RADIUS },
      uShellRadius:  { value: PLANET_DISPLAY_RADIUS * ATMOSPHERE_SCALE },
    },
    vertexShader: /* glsl */`
      varying vec3 vViewPos;
      varying vec3 vViewCenter;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vViewPos    = mv.xyz;
        // Dividido por la escala del grupo: los radios de abajo van sin
        // escalar, y el planeta llega algo encogido al cambiar de mundo.
        vViewCenter = modelViewMatrix[3].xyz / length(modelViewMatrix[0].xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3  uColor;
      uniform float uIntensity;
      uniform float uPlanetRadius;
      uniform float uShellRadius;
      varying vec3 vViewPos;
      varying vec3 vViewCenter;

      // cos(ángulo) entre la vista y la normal de la capa exterior, para un
      // rayo que pasa a distancia b del centro.
      float facingAt(float b) {
        float k = b / uShellRadius;
        return sqrt(max(0.0, 1.0 - k * k));
      }

      void main() {
        float b      = length(cross(normalize(vViewPos), vViewCenter));
        float facing = facingAt(b);
        float limb   = facingAt(uPlanetRadius);

        // Fuera del disco: máximo en el limbo, se apaga hacia el espacio.
        float halo = pow(clamp(facing / limb, 0.0, 1.0), 2.4);
        // Sobre el disco: velo fino pegado al borde; el centro queda limpio.
        float haze = 0.6 * pow(clamp((1.0 - facing) / (1.0 - limb), 0.0, 1.0), 5.0);

        // Transición de un píxel: un corte seco dejaría el limbo dentado.
        float aa   = fwidth(b);
        float glow = mix(haze, halo, smoothstep(uPlanetRadius - aa, uPlanetRadius + aa, b));
        gl_FragColor = vec4(uColor, glow * uIntensity);
        #include <colorspace_fragment>
      }
    `,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(PLANET_DISPLAY_RADIUS * ATMOSPHERE_SCALE, 64, 64), mat,
  );
  // Antes que los anillos y los marcadores, que van encima.
  mesh.renderOrder = -2;
  return mesh;
}

// ============================================================
// Anillos planetarios (exoplanetas gigantes)
// ============================================================
/** Disco translúcido con bandas concéntricas. Radios en radios planetarios. */
function makePlanetRings({
  innerRadius, outerRadius, colorA, colorB, tiltDeg = 0, opacity = 0.7,
}) {
  const inner = innerRadius * PLANET_DISPLAY_RADIUS;
  const outer = outerRadius * PLANET_DISPLAY_RADIUS;
  const geom = new THREE.RingGeometry(inner, outer, 192, 1);
  // RingGeometry trae UVs planas; las cambiamos por radiales:
  // u = 0 en el borde interior → 1 en el exterior.
  const pos = geom.attributes.position;
  const uv  = geom.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    uv.setXY(i, (r - inner) / (outer - inner), 0.5);
  }

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColorA:  { value: new THREE.Color(colorA) },
      uColorB:  { value: new THREE.Color(colorB) },
      uOpacity: { value: opacity },
    },
    vertexShader: /* glsl */`
      varying float vRadial;
      void main() {
        vRadial = uv.x;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3  uColorA;
      uniform vec3  uColorB;
      uniform float uOpacity;
      varying float vRadial;

      float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }

      // Ruido 1D suave: anillos concéntricos de anchura irregular. Se
      // desvanece a su media cuando las bandas bajan del tamaño del píxel,
      // para que no centelleen de lejos o de canto.
      float bands(float r, float freq, float pixel) {
        float x = r * freq;
        float i = floor(x);
        float f = fract(x);
        float n = mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f));
        return mix(n, 0.5, smoothstep(0.3, 1.0, pixel * freq));
      }

      void main() {
        float r  = vRadial;
        float px = fwidth(r);

        float coarse = bands(r, 9.0, px);
        float fine   = bands(r + 3.7, 46.0, px);
        float ultra  = bands(r + 8.1, 130.0, px);

        float density = 0.30 + 0.45 * coarse + 0.30 * fine + 0.15 * ultra;

        // División de Cassini y un hueco fino más afuera (tipo Encke).
        float cassini = smoothstep(0.020, 0.034 + px, abs(r - 0.62));
        float encke   = smoothstep(0.004, 0.010 + px, abs(r - 0.87));
        density *= mix(0.08, 1.0, cassini) * mix(0.35, 1.0, encke);

        // Bordes interior y exterior difuminados.
        float edge = smoothstep(0.0, 0.14, r) * (1.0 - smoothstep(0.93, 1.0, r));

        vec3 color = mix(uColorB, uColorA, clamp(0.65 * coarse + 0.45 * fine, 0.0, 1.0));
        gl_FragColor = vec4(color, clamp(density, 0.0, 1.0) * edge * uOpacity);
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(geom, mat);
  // Del plano XY al ecuatorial (XZ), y después la inclinación.
  mesh.rotation.set(-Math.PI / 2, THREE.MathUtils.degToRad(tiltDeg), 0);
  mesh.renderOrder = -1;
  return mesh;
}

// ============================================================
// Retícula de latitud / longitud
// ============================================================
/** Meridianos y paralelos cada 30°, con ecuador y Greenwich más marcados. */
function makeGraticule() {
  const STEP = 30;        // separación entre líneas (grados)
  const SEG  = 3;         // longitud de cada segmento (grados)
  const r = PLANET_DISPLAY_RADIUS * 1.003;
  const minor = [], major = [];

  for (let lon = -180; lon < 180; lon += STEP) {
    const isPrime = lon === 0;
    // Los meridianos secundarios paran antes del polo para que las 12
    // líneas no se amontonen en un punto brillante.
    const maxLat = isPrime ? 90 : 84;
    for (let lat = -maxLat; lat < maxLat; lat += SEG) {
      (isPrime ? major : minor).push(
        latLonToVec3(lat, lon, r), latLonToVec3(lat + SEG, lon, r),
      );
    }
  }
  for (let lat = -90 + STEP; lat < 90; lat += STEP) {
    for (let lon = -180; lon < 180; lon += SEG) {
      (lat === 0 ? major : minor).push(
        latLonToVec3(lat, lon, r), latLonToVec3(lat, lon + SEG, r),
      );
    }
  }

  const group = new THREE.Group();
  for (const [points, opacity] of [[minor, 0.16], [major, 0.34]]) {
    group.add(new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(points),
      new THREE.LineBasicMaterial({
        color: 0xcfe4ff, transparent: true, opacity, depthWrite: false,
      }),
    ));
  }
  return group;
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
// Colores estelares con su peso: la mayoría blancas, algunas azuladas
// (calientes) y unas pocas doradas (frías).
const STAR_COLORS = [
  { color: 0xf4f6ff, weight: 0.52 },   // blanco pálido
  { color: 0xb4ccff, weight: 0.28 },   // blanco azulado
  { color: 0xffdca6, weight: 0.20 },   // dorado cálido
];

/** Dos capas: fondo denso y tenue + unas pocas estrellas protagonistas. */
function makeStarfield(count = 3000, distance = 80) {
  const heroCount = Math.round(count * 0.05);
  const group = new THREE.Group();
  group.add(
    makeStarLayer(count - heroCount, distance, {
      size: 1, minBrightness: 0.18, maxBrightness: 0.85,
    }),
    makeStarLayer(heroCount, distance, {
      size: 3.5, minBrightness: 0.45, maxBrightness: 1.0, map: makeStarSprite(),
    }),
  );
  // Siempre lo primero: el halo y los anillos se mezclan por encima.
  group.renderOrder = -10;
  return group;
}

function makeStarLayer(count, distance, { size, minBrightness, maxBrightness, map = null }) {
  const positions = new Float32Array(count * 3);
  const colors    = new Float32Array(count * 3);
  const color = new THREE.Color();
  for (let i = 0; i < count; i++) {
    const u = Math.random() * 2 - 1;
    const t = Math.random() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    positions[i * 3]     = distance * s * Math.cos(t);
    positions[i * 3 + 1] = distance * u;
    positions[i * 3 + 2] = distance * s * Math.sin(t);

    let pick = Math.random();
    const tone = STAR_COLORS.find((c) => (pick -= c.weight) < 0) || STAR_COLORS[0];
    // Exponente > 1: abundan las débiles, como en el cielo real.
    const k = Math.pow(Math.random(), 2.2);
    color.setHex(tone.color)
      .multiplyScalar(minBrightness + (maxBrightness - minBrightness) * k);
    color.toArray(colors, i * 3);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    size, map, vertexColors: true, transparent: true, opacity: 0.9,
    sizeAttenuation: false, depthWrite: false,
  });
  return new THREE.Points(geom, mat);
}

/** Puntito redondo con halo suave (sin él, los puntos grandes son cuadrados). */
function makeStarSprite() {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0,    'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.75)');
  g.addColorStop(1,    'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}
