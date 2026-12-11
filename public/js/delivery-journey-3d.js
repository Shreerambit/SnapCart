/**
 * SnapCart — Photorealistic 3D Delivery Journey Scene Manager
 * - Persistent Three.js WebGLRenderer + PMREM RoomEnvironment IBL
 * - GLTFLoader + DRACOLoader ready for `assets/models/snapcart-delivery-truck.glb`
 * - InstancedMesh environment (streetlights, trees, road markings, buildings) for 60fps
 * - Smooth CatmullRomCurve3 camera & truck spline choreography
 */
export async function initDeliveryJourney3D() {
  const canvas = document.getElementById('deliveryCanvas');
  const homePage = document.getElementById('page-home');
  if (!canvas || !homePage) return null;

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    canvas.style.display = 'none';
    return null;
  }

  let gl = null;
  try {
    gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  } catch (_) {}
  if (!gl) {
    canvas.style.display = 'none';
    return null;
  }

  let THREE;
  try {
    THREE = await import('three');
  } catch (err) {
    console.warn('[SnapCart 3D] Core Three.js unavailable:', err);
    canvas.style.display = 'none';
    return null;
  }

  let RoomEnvironment = null;
  let GLTFLoader = null;
  let DRACOLoader = null;
  try {
    ({ RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js'));
    ({ GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js'));
    ({ DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js'));
  } catch (err) {
    console.warn('[SnapCart 3D] Optional Three.js addons unavailable, continuing with core renderer:', err);
  }

  const isMobile = window.innerWidth < 768;
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: false,
    antialias: !isMobile,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.25 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = !isMobile;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x080d16);
  scene.fog = new THREE.FogExp2(0x080d16, 0.016);

  let pmrem = null;
  if (RoomEnvironment) {
    pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.65;
  }

  const camera = new THREE.PerspectiveCamera(isMobile ? 48 : 38, window.innerWidth / window.innerHeight, 0.15, 180);

  const hemi = new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 0.55);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xf8fafc, 1.9);
  sun.position.set(16, 24, 12);
  if (!isMobile) {
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 75;
    sun.shadow.bias = -0.0005;
    const d = 22;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
  }
  scene.add(sun);

  function makeAsphaltTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#18202c';
    ctx.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3200; i++) {
      const v = 22 + Math.floor(Math.random() * 26);
      ctx.fillStyle = `rgb(${v},${v + 4},${v + 10})`;
      ctx.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 28);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeWindowTexture() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 128, 256);
    for (let y = 12; y < 244; y += 22) {
      for (let x = 10; x < 118; x += 22) {
        const lit = Math.random() > 0.45;
        ctx.fillStyle = lit ? (Math.random() > 0.8 ? '#fdba74' : '#7dd3fc') : '#1e293b';
        ctx.fillRect(x, y, 12, 14);
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeBrandTexture(bg = '#f8fafc', textColor = '#080d16', accent = '#168bff') {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 256);
    ctx.fillStyle = accent;
    ctx.fillRect(0, 202, 512, 22);
    ctx.fillStyle = '#ff7a24';
    ctx.fillRect(0, 224, 512, 10);
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(42, 72, 64, 64, 14);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 5;
    ctx.strokeRect(58, 92, 32, 26);
    ctx.fillStyle = textColor;
    ctx.font = '800 58px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText('Snap', 124, 118);
    ctx.fillStyle = accent;
    ctx.fillText('Cart', 274, 118);
    ctx.fillStyle = '#64748b';
    ctx.font = '600 17px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText('EXPRESS LOGISTICS', 126, 148);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  const asphaltTex = makeAsphaltTexture();
  const windowTex = makeWindowTexture();
  const sideBrandTex = makeBrandTexture();
  const pkgBrandTex = makeBrandTexture('#b45309', '#ffffff', '#168bff');

  const truckRoot = new THREE.Group();
  scene.add(truckRoot);

  let wheels = [];
  let leftDoorPivot = null;
  let rightDoorPivot = null;
  let chassisNode = truckRoot;
  let brakeLights = [];
  let usingRealGlb = false;

  async function tryLoadCustomTruck() {
    // Render studio truck immediately so scene is never blank while checking GLB
    buildStudioFallbackTruck();
    if (!GLTFLoader || !DRACOLoader) return;

    try {
      const headRes = await fetch('assets/models/snapcart-delivery-truck.glb', { method: 'HEAD' });
      if (!headRes.ok) {
        console.warn('[SnapCart 3D] Custom GLB model assets/models/snapcart-delivery-truck.glb not present; using fallback truck.');
        return;
      }
      const loader = new GLTFLoader();
      const draco = new DRACOLoader();
      draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/');
      loader.setDRACOLoader(draco);
      const gltf = await loader.loadAsync('assets/models/snapcart-delivery-truck.glb');
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const scale = 5.6 / Math.max(size.x, size.y, size.z, 1);
      model.scale.setScalar(scale);
      const center = box.getCenter(new THREE.Vector3()).multiplyScalar(scale);
      model.position.set(-center.x, -box.min.y * scale, -center.z);
      const glbWheels = [];
      model.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = !isMobile;
          obj.receiveShadow = !isMobile;
        }
        const n = (obj.name || '').toLowerCase();
        if (n.includes('wheel') || n.includes('tire')) glbWheels.push(obj);
        if (n.includes('door_l') || n.includes('leftdoor')) leftDoorPivot = obj;
        if (n.includes('door_r') || n.includes('rightdoor')) rightDoorPivot = obj;
      });
      truckRoot.clear();
      wheels = glbWheels;
      truckRoot.add(model);
      chassisNode = model;
      usingRealGlb = true;
      console.info('[SnapCart 3D] Loaded custom GLB truck model.');
    } catch (err) {
      console.warn('[SnapCart 3D] Custom GLB load failed, keeping fallback truck:', err?.message || err);
    }
  }

  function buildStudioFallbackTruck() {
    const chassis = new THREE.Group();
    truckRoot.add(chassis);
    chassisNode = chassis;

    const paintWhite = new THREE.MeshPhysicalMaterial({ color: 0xf1f5f9, metalness: 0.35, roughness: 0.2, clearcoat: 0.85, clearcoatRoughness: 0.12 });
    const paintBlue = new THREE.MeshPhysicalMaterial({ color: 0x168bff, metalness: 0.45, roughness: 0.2, clearcoat: 0.9, clearcoatRoughness: 0.1 });
    const orangeMat = new THREE.MeshStandardMaterial({ color: 0xff7a24, metalness: 0.4, roughness: 0.25 });
    const darkTrim = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.55, roughness: 0.45 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.12 });
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x090d16, metalness: 0.1, roughness: 0.05, clearcoat: 1.0, transparent: true, opacity: 0.82 });
    const sideMat = new THREE.MeshStandardMaterial({ map: sideBrandTex, roughness: 0.25, metalness: 0.18 });
    const headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xe0f2fe, emissiveIntensity: 2.6 });
    const tailMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xff3b30, emissiveIntensity: 1.0 });

    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.2, 6.1), darkTrim);
    frame.position.set(0, 0.55, 0);
    chassis.add(frame);

    const cargo = new THREE.Group();
    cargo.position.set(0, 1.82, -0.82);
    chassis.add(cargo);

    const floor = new THREE.Mesh(new THREE.BoxGeometry(2.22, 0.1, 4.05), darkTrim);
    floor.position.set(0, -1.12, 0);
    cargo.add(floor);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(2.24, 0.12, 4.08), paintWhite);
    roof.position.set(0, 1.14, 0);
    cargo.add(roof);
    const front = new THREE.Mesh(new THREE.BoxGeometry(2.22, 2.22, 0.1), paintWhite);
    front.position.set(0, 0, 1.98);
    cargo.add(front);
    const lWall = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.22, 4.05), [sideMat, sideMat, paintWhite, paintWhite, paintWhite, paintWhite]);
    lWall.position.set(-1.08, 0, 0);
    cargo.add(lWall);
    const rWall = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.22, 4.05), [sideMat, sideMat, paintWhite, paintWhite, paintWhite, paintWhite]);
    rWall.position.set(1.08, 0, 0);
    cargo.add(rWall);

    leftDoorPivot = new THREE.Group();
    leftDoorPivot.position.set(-1.06, 0, -2.02);
    const ld = new THREE.Mesh(new THREE.BoxGeometry(1.04, 2.16, 0.08), paintBlue);
    ld.position.set(0.52, 0, 0);
    leftDoorPivot.add(ld);
    cargo.add(leftDoorPivot);

    rightDoorPivot = new THREE.Group();
    rightDoorPivot.position.set(1.06, 0, -2.02);
    const rd = new THREE.Mesh(new THREE.BoxGeometry(1.04, 2.16, 0.08), paintBlue);
    rd.position.set(-0.52, 0, 0);
    rightDoorPivot.add(rd);
    cargo.add(rightDoorPivot);

    const cab = new THREE.Group();
    cab.position.set(0, 1.46, 2.15);
    chassis.add(cab);
    cab.add(new THREE.Mesh(new THREE.BoxGeometry(2.08, 1.54, 1.62), paintBlue));
    const fairing = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.4, 1.12), paintWhite);
    fairing.position.set(0, 0.94, -0.2);
    fairing.rotation.x = 0.2;
    cab.add(fairing);
    const hood = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.8, 0.78), paintBlue);
    hood.position.set(0, -0.36, 1.04);
    cab.add(hood);
    const ws = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.66, 0.08), glass);
    ws.position.set(0, 0.34, 0.83);
    ws.rotation.x = -0.15;
    cab.add(ws);
    [-1.04, 1.04].forEach((sx) => {
      const sw = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.56, 0.94), glass);
      sw.position.set(sx, 0.34, 0.12);
      cab.add(sw);
      const mir = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.36, 0.18), darkTrim);
      mir.position.set(sx * 1.12, 0.25, 0.66);
      cab.add(mir);
    });
    const grille = new THREE.Mesh(new THREE.BoxGeometry(1.28, 0.42, 0.08), chrome);
    grille.position.set(0, -0.36, 1.44);
    cab.add(grille);
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(2.18, 0.24, 0.26), darkTrim);
    bumper.position.set(0, -0.78, 1.42);
    cab.add(bumper);
    const oTrim = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.09, 0.1), orangeMat);
    oTrim.position.set(0, -0.62, 1.45);
    cab.add(oTrim);

    [-0.76, 0.76].forEach((hx) => {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.18, 0.08), headMat);
      hl.position.set(hx, -0.42, 1.44);
      cab.add(hl);
    });
    [-0.92, 0.92].forEach((tx) => {
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.06), tailMat);
      tl.position.set(tx, 0.56, -3.06);
      chassis.add(tl);
      brakeLights.push(tl);
    });

    const spot = new THREE.SpotLight(0xe0f2fe, 5.5, 20, Math.PI * 0.24, 0.5, 1.2);
    spot.position.set(0, 1.1, 3.6);
    const tgt = new THREE.Object3D();
    tgt.position.set(0, 0.2, 14);
    chassis.add(tgt);
    spot.target = tgt;
    chassis.add(spot);

    [
      [-1.06, 0.48, 2.24], [1.06, 0.48, 2.24],
      [-1.06, 0.48, -0.72], [1.06, 0.48, -0.72],
      [-1.06, 0.48, -2.08], [1.06, 0.48, -2.08],
    ].forEach(([wx, wy, wz]) => {
      const wg = new THREE.Group();
      wg.position.set(wx, wy, wz);
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.3, 24), darkTrim);
      tire.rotation.z = Math.PI / 2;
      wg.add(tire);
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.32, 16), chrome);
      rim.rotation.z = Math.PI / 2;
      wg.add(rim);
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.34, 12), orangeMat);
      hub.rotation.z = Math.PI / 2;
      wg.add(hub);
      truckRoot.add(wg);
      wheels.push(wg);
    });
  }

  await tryLoadCustomTruck();

  const world = new THREE.Group();
  scene.add(world);

  const terrain = new THREE.Mesh(
    new THREE.PlaneGeometry(70, 160),
    new THREE.MeshStandardMaterial({ color: 0x0a101b, roughness: 0.95 })
  );
  terrain.rotation.x = -Math.PI / 2;
  terrain.position.z = 42;
  terrain.receiveShadow = true;
  world.add(terrain);

  const road = new THREE.Mesh(
    new THREE.PlaneGeometry(7.4, 160),
    new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.72, metalness: 0.08 })
  );
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, 0.015, 42);
  road.receiveShadow = true;
  world.add(road);

  const curbMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 });
  [-4.2, 4.2].forEach((cx) => {
    const curb = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.14, 160), curbMat);
    curb.position.set(cx, 0.07, 42);
    curb.receiveShadow = true;
    world.add(curb);
  });

  const dashCount = 26;
  const dashInst = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(0.16, 1.9),
    new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.55 }),
    dashCount
  );
  const dummy = new THREE.Object3D();
  for (let i = 0; i < dashCount; i++) {
    dummy.position.set(0, 0.025, -6 + i * 4.5);
    dummy.rotation.set(-Math.PI / 2, 0, 0);
    dummy.updateMatrix();
    dashInst.setMatrixAt(i, dummy.matrix);
  }
  world.add(dashInst);

  const poleCount = isMobile ? 12 : 20;
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.7, roughness: 0.35 });
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
  const poles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.07, 0.09, 5.2, 8), poleMat, poleCount);
  const bulbs = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.1, 0.25), bulbMat, poleCount);
  for (let i = 0; i < poleCount; i++) {
    const side = i % 2 === 0 ? -4.5 : 4.5;
    const pz = 2 + i * 5.2;
    dummy.position.set(side, 2.6, pz);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    poles.setMatrixAt(i, dummy.matrix);
    dummy.position.set(side * 0.86, 5.15, pz);
    dummy.updateMatrix();
    bulbs.setMatrixAt(i, dummy.matrix);
  }
  world.add(poles);
  world.add(bulbs);

  const treeCount = isMobile ? 14 : 26;
  const trunkInst = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.12, 0.16, 1.4, 7),
    new THREE.MeshStandardMaterial({ color: 0x3f2e21, roughness: 0.9 }),
    treeCount
  );
  const crownInst = new THREE.InstancedMesh(
    new THREE.DodecahedronGeometry(0.95, 1),
    new THREE.MeshStandardMaterial({ color: 0x14532d, roughness: 0.85 }),
    treeCount
  );
  for (let i = 0; i < treeCount; i++) {
    const side = i % 2 === 0 ? -6.2 : 6.2;
    const tz = 4 + i * 4.2;
    dummy.position.set(side, 0.7, tz);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);
    dummy.position.set(side, 2.0, tz);
    dummy.scale.set(1, 1.15, 1);
    dummy.updateMatrix();
    crownInst.setMatrixAt(i, dummy.matrix);
  }
  world.add(trunkInst);
  world.add(crownInst);

  const warehouse = new THREE.Group();
  warehouse.position.set(-7.2, 0, 20);
  const whBody = new THREE.Mesh(
    new THREE.BoxGeometry(7.2, 5.6, 13),
    new THREE.MeshStandardMaterial({ color: 0x172438, metalness: 0.4, roughness: 0.55 })
  );
  whBody.position.y = 2.8;
  warehouse.add(whBody);
  const whSign = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 1.3, 4.8),
    new THREE.MeshStandardMaterial({ map: sideBrandTex, roughness: 0.3 })
  );
  whSign.position.set(3.65, 4.5, 0);
  warehouse.add(whSign);
  const whShutter = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 3.0, 3.2),
    new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.4 })
  );
  whShutter.position.set(3.62, 1.5, 0);
  warehouse.add(whShutter);
  const conveyor = new THREE.Mesh(
    new THREE.BoxGeometry(4.2, 0.75, 1.3),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.55 })
  );
  conveyor.position.set(5.4, 0.38, 0);
  warehouse.add(conveyor);
  world.add(warehouse);

  const pkgMat = new THREE.MeshStandardMaterial({ map: pkgBrandTex, roughness: 0.5 });
  const loadPackages = [];
  for (let i = 0; i < 3; i++) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.54, 0.62), pkgMat);
    p.visible = false;
    scene.add(p);
    loadPackages.push(p);
  }

  const cityMat = new THREE.MeshStandardMaterial({ map: windowTex, roughness: 0.45, metalness: 0.35 });
  for (let i = 0; i < (isMobile ? 8 : 14); i++) {
    const side = i % 2 === 0 ? -8.5 : 8.5;
    const h = 6 + (i % 4) * 3.2;
    const b = new THREE.Mesh(new THREE.BoxGeometry(4.4, h, 4.4), cityMat);
    b.position.set(side, h / 2, 34 + i * 3.4);
    world.add(b);
  }

  const house = new THREE.Group();
  house.position.set(7.4, 0, 82);
  const houseMain = new THREE.Mesh(
    new THREE.BoxGeometry(5.2, 3.6, 5.6),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.75 })
  );
  houseMain.position.y = 1.8;
  house.add(houseMain);
  const houseRoof = new THREE.Mesh(
    new THREE.ConeGeometry(4.4, 1.8, 4),
    new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.7 })
  );
  houseRoof.position.y = 4.5;
  houseRoof.rotation.y = Math.PI / 4;
  house.add(houseRoof);
  const porchLight = new THREE.PointLight(0xfde68a, 4, 16);
  porchLight.position.set(-2.9, 2.7, 0);
  house.add(porchLight);
  const doorstep = new THREE.Mesh(
    new THREE.BoxGeometry(1.8, 0.16, 2.2),
    new THREE.MeshStandardMaterial({ color: 0x475569 })
  );
  doorstep.position.set(-3.1, 0.08, 0);
  house.add(doorstep);
  world.add(house);

  const deliveredPkg = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.58, 0.68), pkgMat);
  deliveredPkg.visible = false;
  scene.add(deliveredPkg);

  const camPoints = isMobile
    ? [
        new THREE.Vector3(3.6, 2.4, 7.6),
        new THREE.Vector3(6.8, 2.8, 12.0),
        new THREE.Vector3(6.0, 3.6, 18.0),
        new THREE.Vector3(3.8, 2.8, 15.0),
        new THREE.Vector3(6.4, 2.8, 43.0),
        new THREE.Vector3(-6.0, 2.6, 59.0),
        new THREE.Vector3(0.5, 3.2, 62.0),
        new THREE.Vector3(-4.2, 2.6, 75.5),
      ]
    : [
        new THREE.Vector3(-3.2, 1.95, 7.2),
        new THREE.Vector3(6.6, 2.4, 10.5),
        new THREE.Vector3(5.8, 3.3, 17.5),
        new THREE.Vector3(3.4, 2.35, 14.8),
        new THREE.Vector3(5.8, 2.5, 42.5),
        new THREE.Vector3(-5.6, 2.4, 58.5),
        new THREE.Vector3(0.4, 2.9, 62.0),
        new THREE.Vector3(-3.6, 2.35, 75.0),
      ];

  const lookPoints = isMobile
    ? [
        new THREE.Vector3(0, 1.9, 0.5),
        new THREE.Vector3(0, 1.5, 10),
        new THREE.Vector3(-1.2, 1.6, 20),
        new THREE.Vector3(0, 1.6, 20),
        new THREE.Vector3(0, 1.5, 40),
        new THREE.Vector3(0, 1.5, 56),
        new THREE.Vector3(0, 1.5, 72),
        new THREE.Vector3(2.2, 1.3, 81),
      ]
    : [
        new THREE.Vector3(-1.6, 1.35, 0.6),
        new THREE.Vector3(0, 1.5, 10),
        new THREE.Vector3(-1.2, 1.6, 20),
        new THREE.Vector3(0, 1.6, 20),
        new THREE.Vector3(0, 1.5, 40),
        new THREE.Vector3(0, 1.5, 56),
        new THREE.Vector3(0, 1.5, 72),
        new THREE.Vector3(2.2, 1.3, 81),
      ];

  const camCurve = new THREE.CatmullRomCurve3(camPoints);
  const lookCurve = new THREE.CatmullRomCurve3(lookPoints);
  const truckZKeys = [0, 9.5, 19.5, 20.5, 40, 56, 70, 79.5];

  function sampleTruckZ(p) {
    const scaled = p * (truckZKeys.length - 1);
    const i = Math.min(truckZKeys.length - 2, Math.floor(scaled));
    const f = scaled - i;
    const s = f * f * (3 - 2 * f);
    return truckZKeys[i] + (truckZKeys[i + 1] - truckZKeys[i]) * s;
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }
  function smoothstep(e0, e1, x) {
    const t = clamp01((x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  }

  const state = { progress: 0, target: 0, mx: 0, my: 0 };
  const updateScroll = () => {
    if (!homePage.classList.contains('active')) return;
    const maxS = Math.max(1, homePage.scrollHeight - window.innerHeight);
    state.target = clamp01(window.scrollY / maxS);
  };
  window.addEventListener('scroll', updateScroll, { passive: true });
  updateScroll();

  const onMove = (e) => {
    if (isMobile) return;
    state.mx = (e.clientX / window.innerWidth - 0.5) * 2;
    state.my = (e.clientY / window.innerHeight - 0.5) * 2;
  };
  window.addEventListener('pointermove', onMove, { passive: true });

  const onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  };
  window.addEventListener('resize', onResize, { passive: true });

  let rafId = 0;
  let lastZ = 0;
  let wheelAngle = 0;
  const clock = new THREE.Clock();
  const camPos = new THREE.Vector3();
  const lookPos = new THREE.Vector3();

  function animate() {
    rafId = requestAnimationFrame(animate);
    if (document.hidden || !homePage.classList.contains('active')) {
      canvas.style.opacity = '0';
      return;
    }
    canvas.style.opacity = '1';

    const t = clock.getElapsedTime();
    state.progress += (state.target - state.progress) * 0.085;
    const p = state.progress;

    const tz = sampleTruckZ(p);
    const dz = tz - lastZ;
    lastZ = tz;
    wheelAngle += dz / 0.48;
    truckRoot.position.z = tz;
    wheels.forEach((w) => {
      w.rotation.x = wheelAngle;
    });

    const speed = Math.min(1, Math.abs(dz) * 18);
    chassisNode.position.y = Math.sin(t * 9) * 0.02 * speed;
    const braking = p > 0.88 && p < 0.96 ? 2.4 : 0.9;
    brakeLights.forEach((bl) => {
      bl.material.emissiveIntensity = braking;
    });

    const whOpen = smoothstep(0.3, 0.36, p) * (1 - smoothstep(0.45, 0.5, p));
    const dsOpen = smoothstep(0.9, 0.96, p);
    const openAmt = Math.max(whOpen, dsOpen);
    if (leftDoorPivot) leftDoorPivot.rotation.y = -openAmt * 1.9;
    if (rightDoorPivot) rightDoorPivot.rotation.y = openAmt * 1.9;

    const loadT = smoothstep(0.34, 0.45, p);
    loadPackages.forEach((pkg, idx) => {
      if (loadT > 0.01 && loadT < 0.99) {
        pkg.visible = true;
        const it = clamp01(loadT * 1.4 - idx * 0.18);
        pkg.position.set(-3.0 + 3.0 * it, 0.98 + Math.sin(it * Math.PI) * 0.22, 20 + (idx - 1) * 0.25);
      } else {
        pkg.visible = false;
      }
    });

    const delivT = smoothstep(0.93, 1.0, p);
    if (delivT > 0.02) {
      deliveredPkg.visible = true;
      deliveredPkg.position.set(4.1 * delivT, 1.1 - 0.62 * delivT + Math.sin(delivT * Math.PI) * 0.22, 78.5 + 3.5 * delivT);
    } else {
      deliveredPkg.visible = false;
    }

    camCurve.getPointAt(p, camPos);
    lookCurve.getPointAt(p, lookPos);
    camera.position.set(camPos.x + state.mx * 0.28, camPos.y - state.my * 0.18, camPos.z);
    camera.lookAt(lookPos);

    renderer.render(scene, camera);
  }
  animate();

  return {
    usingRealGlb,
    dispose: () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', updateScroll);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('resize', onResize);
      pmrem?.dispose();
      renderer.dispose();
    },
  };
}
