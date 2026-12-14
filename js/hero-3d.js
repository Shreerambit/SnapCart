/**
 * SnapCart 2.0 — Cinematic Three.js 3D Showroom Hero
 * - Lazy-loaded Three.js WebGL scene with DPR cap (<= 2)
 * - Pauses automatically when scrolled outside viewport
 * - Falls back gracefully to CSS 3D on mobile, reduced-motion, or when WebGL is unavailable
 */
export async function initHero3D(canvasId = 'hero3dCanvas') {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  if (window.innerWidth < 768) return null; // Keep mobile ultra-fast

  // Quick WebGL support check
  let gl = null;
  try {
    gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  } catch (_) {}
  if (!gl) return null;

  let THREE;
  try {
    THREE = await import('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js');
  } catch (err) {
    console.warn('[SnapCart 3D] Three.js unavailable, using CSS 3D fallback');
    return null;
  }

  const host = canvas.parentElement;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || 640, false);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, (host.clientWidth || 1200) / (host.clientHeight || 640), 0.1, 100);
  camera.position.set(0, 0.2, 8.5);

  // Studio Lighting (Electric Blue + Vibrant Orange + Soft White)
  const ambient = new THREE.AmbientLight(0xffffff, 0.75);
  scene.add(ambient);

  const keyLight = new THREE.DirectionalLight(0x3b82f6, 2.2);
  keyLight.position.set(5, 6, 6);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0xff6b2c, 1.8);
  rimLight.position.set(-6, -3, 4);
  scene.add(rimLight);

  const group = new THREE.Group();
  scene.add(group);

  // Floating 3D Geometric Showroom Objects
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x1e3a8a,
    metalness: 0.15,
    roughness: 0.15,
    transmission: 0.35,
    transparent: true,
    opacity: 0.85,
  });

  const accentBlueMat = new THREE.MeshStandardMaterial({
    color: 0x0071e3,
    metalness: 0.65,
    roughness: 0.22,
  });

  const accentOrangeMat = new THREE.MeshStandardMaterial({
    color: 0xff6b2c,
    metalness: 0.55,
    roughness: 0.28,
  });

  const wireMat = new THREE.MeshBasicMaterial({
    color: 0x60a5fa,
    wireframe: true,
    transparent: true,
    opacity: 0.16,
  });

  // Stylized 3D SnapCart Shopping Bag Sculpture
  const bagGroup = new THREE.Group();
  bagGroup.position.set(2.4, -0.1, -0.3);
  group.add(bagGroup);

  const bagBody = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.9, 0.75), glassMat);
  bagGroup.add(bagBody);

  const bagHandle = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.06, 16, 48, Math.PI), accentOrangeMat);
  bagHandle.position.set(0, 0.95, 0);
  bagGroup.add(bagHandle);

  const icosaWire = new THREE.Mesh(new THREE.IcosahedronGeometry(1.95, 1), wireMat);
  icosaWire.position.copy(bagGroup.position);
  group.add(icosaWire);

  const torus = new THREE.Mesh(new THREE.TorusGeometry(2.45, 0.045, 16, 80), accentBlueMat);
  torus.position.copy(bagGroup.position);
  torus.rotation.x = Math.PI * 0.32;
  torus.rotation.y = Math.PI * 0.14;
  group.add(torus);

  const torusOrange = new THREE.Mesh(new THREE.TorusGeometry(2.0, 0.03, 12, 64), accentOrangeMat);
  torusOrange.position.copy(bagGroup.position);
  torusOrange.rotation.x = -Math.PI * 0.28;
  torusOrange.rotation.z = Math.PI * 0.2;
  group.add(torusOrange);

  const cube = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), accentOrangeMat);
  cube.position.set(-3.2, -1.3, -1.2);
  group.add(cube);

  const octa = new THREE.Mesh(new THREE.OctahedronGeometry(0.55, 0), accentBlueMat);
  octa.position.set(-2.4, 1.8, -1.6);
  group.add(octa);

  // Subtle ambient particles
  const pCount = 70;
  const pGeo = new THREE.BufferGeometry();
  const pPos = new Float32Array(pCount * 3);
  for (let i = 0; i < pCount; i++) {
    pPos[i * 3] = (Math.random() - 0.5) * 14;
    pPos[i * 3 + 1] = (Math.random() - 0.5) * 8;
    pPos[i * 3 + 2] = (Math.random() - 0.5) * 6 - 1;
  }
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({ color: 0x93c5fd, size: 0.045, transparent: true, opacity: 0.55 });
  const particles = new THREE.Points(pGeo, pMat);
  scene.add(particles);

  let mouseX = 0;
  let mouseY = 0;
  const onMove = (e) => {
    mouseX = (e.clientX / window.innerWidth - 0.5) * 2;
    mouseY = (e.clientY / window.innerHeight - 0.5) * 2;
  };
  window.addEventListener('pointermove', onMove, { passive: true });

  const onResize = () => {
    const w = host.clientWidth || window.innerWidth;
    const h = host.clientHeight || 640;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  window.addEventListener('resize', onResize, { passive: true });

  let isVisible = true;
  let rafId = 0;
  const io = new IntersectionObserver(
    ([entry]) => {
      isVisible = entry.isIntersecting;
      if (isVisible && !rafId) loop();
    },
    { threshold: 0.05 }
  );
  io.observe(host);

  const clock = new THREE.Clock();
  function loop() {
    if (!isVisible) {
      rafId = 0;
      return;
    }
    rafId = requestAnimationFrame(loop);
    const t = clock.getElapsedTime();

    bagGroup.rotation.y = t * 0.28;
    bagGroup.rotation.x = Math.sin(t * 0.45) * 0.16;
    bagGroup.position.y = -0.1 + Math.sin(t * 1.2) * 0.14;
    icosaWire.rotation.y = -t * 0.14;
    torus.rotation.z = t * 0.18;
    torusOrange.rotation.z = -t * 0.22;
    cube.rotation.x = t * 0.35;
    cube.rotation.y = t * 0.45;
    cube.position.y = -1.3 + Math.sin(t * 1.1) * 0.22;
    octa.rotation.y = -t * 0.4;
    octa.position.y = 1.8 + Math.cos(t * 0.9) * 0.2;
    particles.rotation.y = t * 0.03;

    // Smooth camera parallax
    camera.position.x += (mouseX * 0.55 - camera.position.x) * 0.04;
    camera.position.y += (-mouseY * 0.35 + 0.2 - camera.position.y) * 0.04;
    camera.lookAt(0, 0, 0);

    renderer.render(scene, camera);
  }
  loop();

  return () => {
    cancelAnimationFrame(rafId);
    io.disconnect();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('resize', onResize);
    renderer.dispose();
  };
}
