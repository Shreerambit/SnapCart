import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import { buildRoute } from './express-route.js?v=24';

const { clamp, lerp, smoothstep } = THREE.MathUtils;

export async function initDeliveryJourney3D() {
  const home = document.getElementById('page-home');
  const hero = home.querySelector('.express-hero');
  const canvas = document.getElementById('deliveryCanvas');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const compact = matchMedia('(max-width: 900px)');
  const { scene: truck } = await new GLTFLoader().loadAsync('/assets/models/express.glb?v=24');
  const renderer = new THREE.WebGLRenderer({ canvas, alpha:false, antialias:false, powerPreference:'low-power' });
  // Use a smaller moving buffer on software rasterizers; keep the same real scene.
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const software = info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, .25, 180);
  const studio = new RoomEnvironment();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(studio, .08).texture;
  studio.dispose();
  pmrem.dispose();
  scene.environmentIntensity = .76;

  // Two wide studio highlights, with the soft tyre/contact shadows baked into the GLB.
  const key = new THREE.DirectionalLight(0xfff6e9, 1.85);
  key.position.set(6, 9, 4);
  const rim = new THREE.DirectionalLight(0x96caff, 2.2);
  rim.position.set(-5, 6, -7);
  scene.add(truck, key, rim);
  const wheels = ['FrontNear','FrontFar','RearNear','RearFar'].map(name => truck.getObjectByName(name));
  truck.traverse(({ material }) => {
    if (!material) return;
    if (material.name === 'Head') material.color.setRGB(.76,.9,1);
    if (material.name === 'Brake') material.emissive?.setRGB(.65,.014,.005);
    if (material.map && !material.transparent) material.map.anisotropy = 4;
  });


  const route = buildRoute(scene,truck);
  const stops = [];
  let startX, startY, width, height, heroSize;
  function measure() {
    if (!home.offsetWidth) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const anchor = hero.getBoundingClientRect();
    startX = (anchor.left+anchor.width/2)/width;
    startY = (anchor.top+scrollY+anchor.height/2)/height;
    heroSize = anchor.width/width;
    camera.aspect = width/height;
    camera.fov = clamp(38/camera.aspect*1.26,38,72);
    const top = id => document.getElementById(id).offsetTop+home.offsetTop;
    const categories = Math.max(130,top('categories')-height*.42);
    const shop = top('shop')-height*.23;
    const load = document.getElementById('featuredShowcase').offsetHeight ?
      top('featuredShowcase')-height*.36 : (categories+shop)/2;
    stops.splice(0,stops.length,0,categories,load,shop,top('trust')-height*.3,
      document.documentElement.scrollHeight-innerHeight);
    for(let i=1;i<stops.length;i++) stops[i]=Math.max(stops[i-1]+1,stops[i]);
    schedule();
  }
  function progress(y) {
    const i=stops.findIndex((s,i)=>i && y<=s);
    return i<0 ? 5 : i-1+(y-stops[i-1])/(stops[i]-stops[i-1]);
  }
  // Screen-space composition follows the gaps in the full-width storefront.
  const desktop = [[.73,.24],[.816,.436],[.69,.57],[.74,.236],[.756,.365]];
  const mobile = [[.67,.45],[.47,.366],[.59,.222],[.68,.27],[.664,.46]];
  function compose(p) {
    const highway = smoothstep(p,2.46,4.46);
    const x = 42*smoothstep(p,0,1.63)+104*highway;
    const { distance, steer } = route(p,x);
    wheels.forEach((wheel,i)=>{
      const far=i%2;
      wheel.rotation.set(0,(far?Math.PI:0)+(i<2?steer:0),(far?1:-1)*distance/.54,'YXZ');
    });
    const hub = smoothstep(p,.6,1.95)-smoothstep(p,2.18,3.23);
    const arrive = smoothstep(p,3.93,4.83);
    const road = Math.sin(Math.PI*highway);
    const depart = smoothstep(p,0,1);
    const small = compact.matches;
    const angle = .61-1.39*hub+.4*road*Math.sin(p*4)-1.65*arrive;
    const framing = small ? mobile : desktop;
    const i = Math.min(4,Math.floor(p)), t = smoothstep(p-i,0,1);
    const cx = lerp(i ? framing[i-1][0] : startX,framing[i][0],t);
    const cy = lerp(i ? framing[i-1][1] : startY,framing[i][1],t);
    // Off-axis projection keeps the road horizon continuous across the viewport.
    const fraction = lerp(heroSize,small ? .64 : .38,depart) * (1-.15*hub-.12*arrive);
    const halfFov = Math.tan(THREE.MathUtils.degToRad(camera.fov/2));
    const distanceToTruck = Math.max(9,4.54/(fraction*camera.aspect*halfFov));
    const lift = .26+.11*hub+.07*road+.13*arrive;
    const focusX = x-1.45*hub-2.85*arrive;
    const focusZ = truck.position.z-1.45*arrive;
    camera.position.set(focusX+distanceToTruck*Math.sin(angle),1.65+distanceToTruck*lift,
      focusZ+distanceToTruck*Math.cos(angle));
    camera.lookAt(focusX,1.65,focusZ);
    camera.setViewOffset(width,height,(.5-cx)*width,(.5-cy)*height,width,height);
    key.intensity=1.72+.38*Math.cos(x*.55);
    rim.intensity=2.1+.53*road;
    rim.color.setRGB(.36+.58*arrive,.62,1-.57*arrive);
  }
  let active=false, frame=0, position, last=0, slow=0, quality=1, bufferWidth=0;
  function schedule(){
    if(active && !frame && !document.hidden && !reduce.matches) frame=requestAnimationFrame(render);
  }
  function render(now) {
    frame=0;
    if(!active || !width || !height || document.hidden || reduce.matches)return;
    const target=progress(clamp(scrollY,0,stops[5]));
    const elapsed=now-last;
    if(position===undefined)position=target;
    const moving=Math.abs(target-position)>.002;
    if(moving && last && elapsed<(compact.matches?31:15)){schedule();return;}
    slow=moving && elapsed>39 && elapsed<650 ? slow+1 : 0;
    if(slow>=3){quality=Math.max(.43,quality*.73);slow=0;}
    last=now;
    position=moving ? lerp(position,target,1-Math.exp(-Math.min(160,elapsed)/75)) : target;
    const ratio=Math.min(devicePixelRatio,compact.matches?1.32:1.12);
    const scale=moving ? quality : 1;
    const limit = software && moving && !compact.matches ? 230000 : 1550000;
    const size=Math.round(Math.min(width*ratio*scale,Math.sqrt(limit*width/height)));
    if(bufferWidth!==size || canvas.height!==Math.round(size*height/width)){
      bufferWidth=size;
      renderer.setSize(size,Math.round(size*height/width),false);
    }
    compose(position);
    renderer.render(scene,camera);
    if(!canvas.dataset.rendered)canvas.dataset.rendered='true';
    if(moving)schedule();
  }
  const size=new ResizeObserver(measure);
  [home,hero,canvas,document.querySelector('.footer')].forEach(node=>size.observe(node));
  function activate(){
    active=home.classList.contains('active') && !reduce.matches;
    if(active)measure();
    else {position=undefined;delete canvas.dataset.rendered;}
  }
  new MutationObserver(activate).observe(home,{attributes:true,attributeFilter:['class']});
  reduce.addEventListener('change',activate);
  canvas.addEventListener('webglcontextlost',()=>{active=false;delete canvas.dataset.rendered;});
  canvas.addEventListener('webglcontextrestored',activate);
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',measure);
  document.addEventListener('visibilitychange',schedule);
  activate();
}
