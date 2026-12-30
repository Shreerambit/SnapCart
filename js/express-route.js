import * as THREE from 'three';

const { smoothstep, lerp } = THREE.MathUtils;
const bend = x => x < 56 || x > 128 ? 0 : 4*(1-Math.cos((x-56)*Math.PI/36));
const yaw = x => -Math.atan((bend(x+.1)-bend(x-.1))/.2);

function paint(width, height, draw) {
  const board = document.createElement('canvas');
  board.width = width;
  board.height = height;
  draw(board.getContext('2d'),width,height);
  const texture = new THREE.CanvasTexture(board);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function gradient(ctx,h,colors) {
  const g = ctx.createLinearGradient(0,0,0,h);
  colors.forEach((c,i)=>g.addColorStop(i/(colors.length-1),c));
  return g;
}

export function buildRoute(scene, truck) {
  let seed = 428;
  const random = () => (seed = seed*16807%2147483647)/2147483647;
  const plane = new THREE.PlaneGeometry();
  const box = new THREE.BoxGeometry();
  const basic = options => new THREE.MeshBasicMaterial(options);
  function mesh(group,geometry,material,x,y,z,w=1,h=1,d=1) {
    const m = new THREE.Mesh(geometry,material);
    m.position.set(x,y,z);
    m.scale.set(w,h,d);
    group.add(m);
    return m;
  }
  const steel = new THREE.MeshLambertMaterial({color:0x415269});
  const frost = basic({color:0x86dfff});
  const warm = basic({color:0xffad65});
  const blue = basic({color:0x247fff});
  const bloom = paint(128,128,ctx=>{
    const g = ctx.createRadialGradient(64,64,0,64,64,64);
    ['#ffffff','#6ccfff62','#3d94ff18','#3d94ff00'].forEach((c,i)=>g.addColorStop([0,.09,.39,1][i],c));
    ctx.fillStyle=g;
    ctx.fillRect(0,0,128,128);
  });
  const halo = basic({map:bloom,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending});
  const sky = paint(8,512,(ctx,w,h)=>{
    ctx.fillStyle=gradient(ctx,h,['#03091a','#0e203f','#225489','#487cab','#142439','#061225']);
    ctx.fillRect(0,0,w,h);
  });
  scene.background = sky;
  scene.fog = new THREE.FogExp2(0x183961,.021);

  // Distant glass towers and window lights grouped into two parallax layers.
  function skyline(depth, height, frequency) {
    const map = paint(1536,384,(ctx,w,h)=>{
      for(let x=0;x<w;){
        const size = 24+Math.floor(random()*57);
        const y = 56+Math.floor(238*random());
        ctx.fillStyle='#091225';
        ctx.fillRect(x,y,size,h-y);
        ctx.fillStyle='#1e3d5b';
        ctx.fillRect(x,y,3,h-y);
        if(random()>.42) {
          ctx.fillRect(x+size*.5,y-28,1,29);
          ctx.fillStyle='#ffa365';
          ctx.fillRect(x+size*.5,y-28,3,3);
        }
        for(let a=x+5;a<x+size-3;a+=6) for(let b=y+6;b<h;b+=8) {
          ctx.fillStyle=random()>.83?'#ffa85b':random()>.5?'#7cd6fc':'#346796';
          if(random()>.55) ctx.fillRect(a,b,3,4);
        }
        x+=size+random()*9;
      }
    });
    map.wrapS=THREE.RepeatWrapping;
    map.repeat.x=frequency;
    mesh(scene,plane,basic({map,alphaTest:.25}),74,height/2-2,depth,470,height);
  }
  skyline(-57,44,3);
  skyline(-34,21,5);

  const surface = paint(768,512,(ctx,w,h)=>{
    ctx.fillStyle=gradient(ctx,h,['#0b1827','#26394f','#142237','#20314a','#0b1425']);
    ctx.fillRect(0,0,w,h);
    for(let i=0;i<21000;i++) {
      ctx.fillStyle=random()>.5?'#bbd4ee12':'#050c1850';
      ctx.fillRect(random()*w,random()*h,random()*6+1,1);
    }
    for(const y of [104,405]) {
      ctx.fillStyle='#6496ba';
      ctx.fillRect(0,y,w,3);
      ctx.fillStyle='#1563ad';
      ctx.fillRect(0,y+6,w,1);
    }
    for(const y of [196,318]){
      ctx.fillStyle='#92abc3';
      for(let x=0;x<w;x+=256) ctx.fillRect(x,y,130,3);
    }
  });
  surface.wrapS = THREE.RepeatWrapping;
  surface.repeat.x = 15;
  const road = new THREE.PlaneGeometry(270,20,200,1);
  road.rotateX(-Math.PI/2);
  const pos = road.attributes.position;
  for(let i=0;i<pos.count;i++) pos.setZ(i,pos.getZ(i)+bend(pos.getX(i)+70));
  mesh(scene,road,basic({map:surface}),70,-.025,0);
  const ground = mesh(scene,plane,basic({color:0x091321}),70,-.062,0,350,180);
  ground.rotation.x=-Math.PI/2;
  // Batch railings, cantilevered lights and bridge cables; no shadow-map passes.
  function batch(group,build) {
    const batches = new Map(), cursor = new THREE.Object3D();
    function place(material,x,y,z,w,h,d=1,angle=0,geometry=box) {
      cursor.position.set(x,y,z);
      cursor.scale.set(w,h,d);
      cursor.rotation.z=angle;
      cursor.updateMatrix();
      const key = material.id+':'+geometry.id;
      if(!batches.has(key)) batches.set(key,{material,geometry,matrices:[]});
      batches.get(key).matrices.push(cursor.matrix.clone());
    }
    build(place);
    for(const {material,geometry,matrices} of batches.values()){
      const instances = new THREE.InstancedMesh(geometry,material,matrices.length);
      matrices.forEach((m,i)=>instances.setMatrixAt(i,m));
      group.add(instances);
    }
  }
  batch(scene,place=>{
    for(let x=-35;x<190;x+=10) {
      if((x>20 && x<56) || (x>130 && x<159)) continue;
      const z = bend(x)-6.6;
      place(steel,x,3.2,z,.085,6.5,.085);
      place(steel,x+.83,6.5,z,1.8,.081,.09,.18);
      place(frost,x+1.34,6.53,z+.025,.8,.067,.1,.18);
      place(halo,x+1.34,6.53,z+.12,5,3,1,0,plane);
      place(halo,x,.06,z+.2,6,.85,1,0,plane);
    }
    for(const center of [-7,91,114]){
      const z = bend(center)-13;
      for(const side of [-1,1]){
        place(steel,center+side*.64,8,z,.72,17,.88,side*.06);
        place(blue,center+side*.64,8,z+.46,.06,17,.08,side*.06);
        for(let i=1;i<=13;i++){
          const dx=side*(1+i*1.38), dy=15-i*.33;
          place(i%4?steel:frost,center+dx/2,dy/2,z,.038,Math.hypot(dx,dy),.038,Math.atan2(dx,dy));
        }
      }
      place(steel,center,.2,z,39,.68,1.2);
      place(frost,center,.55,z+.64,39,.054,.05);
    }
    for(let x=-38;x<180;x+=2){
      if(x>17 && x<57 || x>128 && x<164) continue;
      const z=bend(x)-6;
      place(steel,x,.46,z,.09,.93,.09);
      place(warm,x,.85,z+.12,.13,.064,.04);
    }
  });
  for(const [a,b] of [[-40,17],[57,128],[164,190]]){
    const curve = new THREE.CatmullRomCurve3(Array.from({length:b-a+1},(_,i)=>new THREE.Vector3(a+i,.73,bend(a+i)-6)));
    mesh(scene,new THREE.TubeGeometry(curve,b-a,.084,6),steel,0,0,0);
    mesh(scene,new THREE.TubeGeometry(curve,b-a,.022,4),blue,0,.14,0);
  }

  const front = basic({map:bloom,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending});
  const rear = front.clone();
  rear.color.set(0xff3e16);
  for(const side of [-1,1]){
    mesh(truck,plane,front,3.82,.68,side*.82,5.6,1.4).rotation.x=-Math.PI/2;
    mesh(truck,plane,rear,-3.56,.79,side*.79,1.3,1.3).rotation.y=-Math.PI/2;
    mesh(truck,plane,front,3.79,.9,side*.78,1.5,1.3).rotation.y=Math.PI/2;
  }
  // A textured loading terminal and a warm, recessed residential entrance.
  function building(x, residential) {
    const group = new THREE.Group();
    group.position.set(x,0,-8);
    scene.add(group);
    const w=residential?21:38, h=residential?8:10;
    const map = paint(1024,384,(ctx,W,H)=>{
      ctx.fillStyle=gradient(ctx,H,['#162539','#324867','#0d1423']);
      ctx.fillRect(0,0,W,H);
      for(let i=0;i<W;i+=5){
        ctx.fillStyle=residential?'#ce8f5726':'#7595b515';
        ctx.fillRect(i,0,2,H);
      }
      for(let i=0;i<12;i++){
        ctx.fillStyle=gradient(ctx,H,residential?['#69412a','#ffbf73','#502718']:['#264569','#111a2a','#68b7c9']);
        ctx.fillRect(8+i*85,70,79,88);
        ctx.fillStyle='#101e34';
        ctx.fillRect(8+i*85,130,79,3);
        ctx.fillRect(47+i*85,70,2,88);
      }
      if(!residential){
        ctx.font='600 31px Arial';
        ctx.fillStyle='#b6e7ff';
        ctx.fillText('SnapCart   /   EXPRESS',300,47);
      }
    });
    mesh(group,plane,basic({map}),0,h/2,0,w,h);
    for (const side of [-1,1]) {
      mesh(group,plane,basic({map}),side*w/2,h/2,-6,12,h).rotation.y=side*Math.PI/2;
    }
    batch(group,place=>{
      place(steel,0,h,0,w+.7,.27,1.4);
      place(residential?warm:blue,0,h-.18,.72,w+.6,.044,.07);
      place(steel,0,h*.51,1,w+.24,.24,2.55);
      place(residential?warm:frost,0,h*.5-.14,2.25,w,.046,.06);
      const count=residential?3:7;
      for(let i=0;i<count;i++){
        const dx=(i-(count-1)/2)*w/count;
        place(steel,dx-w/count*.47,h*.25,1.55,.19,h*.5,.21);
        place(residential?warm:frost,dx,h*.47,1.6,2,.09,.23);
        place(halo,dx,h*.43,1.85,6,3,1,0,plane);
        if(!residential){
          for(let j=0;j<17;j++) place(steel,dx,.21+j*.246,.1,4.18,.218,.13);
          for(const s of [-1,1])place(warm,dx+s*2.23,.68,1,.12,1.35,.13);
        }
      }
      if(residential){
        place(steel,-3,1.78,.43,2.5,3.55,.71);
        place(warm,-2.18,1.62,.83,.06,.91,.06);
        place(steel,-3,.16,1.5,4,.32,2.4);
        for(let j=0;j<7;j++) place(warm,j*1.3,1.98,.14,1.16,3.2,.1);
      }
    });
    return group;
  }
  const parcels=[];
  function parcel(){
    const group = new THREE.Group();
    mesh(group,box,new THREE.MeshStandardMaterial({color:0xc68c53,roughness:.86}),0,0,0,1,.86,.9);
    mesh(group,box,blue,0,0,0,.17,.87,.91);
    const mark = paint(256,64,ctx=>{
      ctx.fillStyle='#073770';ctx.fillRect(0,0,256,64);
      ctx.fillStyle='white';ctx.font='bold 43px Arial';ctx.fillText('SnapCart',22,48);
    });
    const label=basic({map:mark});
    mesh(group,plane,label,0,0,.46,.8,.2);
    mesh(group,plane,label,-.51,0,0,.8,.2).rotation.y=-Math.PI/2;
    scene.add(group);
    return group;
  }
  const doors = ['DoorNear','DoorFar'].map(name=>truck.getObjectByName(name));
  let hub, house, lift;
  function loadingLift() {
    const group = new THREE.Group();
    scene.add(group);
    batch(group,place=>{
      place(steel,36.52,.5,0,3.82,.96,1.43);
      place(blue,36.52,.83,.72,3.8,.056,.02);
      for(let i=0;i<16;i++)place(steel,34.76+i*.235,1,0,.196,.11,1.49);
    });
    return group;
  }
  const lengths=[0];
  for(let i=1;i<=1480;i++) lengths.push(lengths[i-1]+Math.hypot(.1,bend(i/10)-bend((i-1)/10)));
  return (p,x)=>{
    if(!hub && x>5) hub=building(37,false);
    if(!house && x>88) house=building(143,true);
    if(!parcels.length && p>1.25) {
      lift=loadingLift();
      parcels.push(parcel(),parcel(),parcel());
    }
    if(lift) {
      lift.visible=p>1.63 && p<2.45;
      lift.position.y=-1.13*(1-smoothstep(p,1.63,1.78)+smoothstep(p,2.24,2.45));
    }
    const open=smoothstep(p,1.63,1.82)-smoothstep(p,2.23,2.45)+smoothstep(p,4.46,4.66);
    doors.forEach((door,i)=>door.rotation.y=(i?-1:1)*open*2.28);
    parcels.forEach((item,i)=>{
      const f=smoothstep(p,1.76+i*.09,2.05+i*.09);
      item.visible=p>1.63 && p<2.39;
      item.position.set(37.6-i*1.2+4*f,1.51-2.1*(1-smoothstep(p,1.63,1.78))+.22*Math.sin(Math.PI*f),0);
      if(i===0 && p>4.6) {
        const out=smoothstep(p,4.6,4.79), drop=smoothstep(p,4.79,4.99);
        item.visible=true;
        item.position.set(143.6-3.6*out,1.51-.76*drop+.7*Math.sin(drop*Math.PI),-6.12*drop);
      }
    });
    front.opacity=.69+.2*Math.sin(x*.33);
    rear.opacity=.16+.84*(smoothstep(p,1.32,1.63)-smoothstep(p,2.45,2.67)+smoothstep(p,4.12,4.44));
    truck.position.set(x,.013*Math.sin(x*1.8),bend(x));
    truck.rotation.y=yaw(x);
    const i=Math.floor(x*10);
    return { distance:lerp(lengths[i],lengths[i+1],x*10-i), steer:Math.atan(2.4*(yaw(x+1)-yaw(x-1))) };
  };
}

