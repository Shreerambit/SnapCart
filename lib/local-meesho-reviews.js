import {mkdir,readdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {isAuthorizedAdmin,sendJson} from './upi-router.js';

export const slug='damn-gud-branded-mens-stripes-half-sleeve-tshirt';
const source='https://www.meesho.com/damn-gud-branded-mens-stripes-half-sleeve-tshirt/p/7v83p7';

function record(input) {
  const {name,date,rating,text,photos=[],excerpt=false}=input || {};
  if(typeof name!=='string'||!name.trim()||name.length>120||
     typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
     new Date(date).toISOString().slice(0,10)!==date||Date.parse(date)>Date.now()||
     !Number.isInteger(rating)||rating<1||rating>5||
     typeof text!=='string'||text.length>10000||
     !Array.isArray(photos)||photos.length>12||photos.some(url=>{
       if(typeof url!=='string'||url.length>2048||!URL.canParse(url))return true;
       const parsed=new URL(url);
       return parsed.origin!=='https://images.meesho.com'||parsed.username||parsed.password;
     })) throw new Error('invalid');
  const id=createHash('sha256').update(JSON.stringify([slug,name.trim().toLowerCase(),date,rating,text.trim().replace(/\s+/g,' ')])).digest('hex');
  return {id,slug,source,name:name.trim(),date,rating,text,photos,excerpt:excerpt===true,visible:true};
}

export async function importOne(dir,input){
  const row=record(input);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,row.id+'.json'),JSON.stringify(row,null,2),{flag:'wx'});
  return row;
}

async function list(dir,admin){
  let files;
  try{files=await readdir(dir);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  const entries=[];
  for(const file of files){
    if(!/^[a-f0-9]{64}\.json$/.test(file))continue;
    const row=JSON.parse(await readFile(join(dir,file),'utf8'));
    if(row.slug===slug&&row.source===source&&(admin||row.visible))entries.push(row);
  }
  // Keep the original order of the pasted modal, with later manual imports above it.
  let ids=[];
  try{ids=JSON.parse(await readFile(join(dir,'source-order.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const rank=new Map(ids.map((id,index)=>[id,index]));
  return entries.sort((a,b)=>(rank.get(a.id)??-1)-(rank.get(b.id)??-1)||b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
}

export async function marketplaceReviews(req,res,url,dir) {
  const reply=(status,data)=>sendJson(res,status,data);
  if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||
     !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host))return reply(403,{});
  if(url.searchParams.get('slug')!==slug)return reply(404,{});
  try{
    if(req.method==='GET'&&!url.searchParams.has('admin'))return reply(200,{entries:[]});
    if(!['GET','POST'].includes(req.method))return reply(405,{});
    if(req.method==='POST'&&req.headers.origin!=='http://'+req.headers.host)return reply(403,{});
    if(!(await isAuthorizedAdmin(req)).ok)return reply(403,{});
    if(req.method==='GET')return reply(200,{entries:await list(dir,true)});
    const chunks=[];
    let length=0;
    for await(const chunk of req){
      length+=chunk.length;
      if(length>70000)return reply(413,{});
      chunks.push(chunk);
    }
    const input=JSON.parse(Buffer.concat(chunks).toString());
    if(input?.action==='import')return reply(201,{entry:await importOne(dir,input.entry)});
    if(!/^[a-f0-9]{64}$/.test(input?.id)||input.action!=='visibility'||typeof input.visible!=='boolean')return reply(400,{});
    const file=join(dir,input.id+'.json');
    const entry=JSON.parse(await readFile(file,'utf8'));
    entry.visible=input.visible;
    const temp=file+'.'+randomUUID();
    try{await writeFile(temp,JSON.stringify(entry,null,2));await rename(temp,file);}
    finally{await rm(temp,{force:true});}
    return reply(200,{entry});
  }catch(e){
    if(e.code==='EEXIST')return reply(409,{});
    if(e.code==='ENOENT')return reply(404,{});
    if(e instanceof SyntaxError||e.message==='invalid')return reply(400,{});
    return reply(500,{});
  }
}
