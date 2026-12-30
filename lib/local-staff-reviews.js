import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {isAuthorizedAdmin,sendJson} from './upi-router.js';

// Local preview only. No write to the connected store.
export async function staffPreview(req,res,url,dir) {
  const pid=url.searchParams.get('pid') || '';
  res.setHeader('Cache-Control','no-store');
  if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host)) return sendJson(res,403,{});
  if(!pid.trim() || pid.length>150) return sendJson(res,400,{});
  const file=join(dir,createHash('sha256').update(pid).digest('hex')+'.json');
  try {
    if(req.method==='GET'){
      try {return sendJson(res,200,{entry:JSON.parse(await readFile(file,'utf8'))});}
      catch(e){if(e.code==='ENOENT')return sendJson(res,200,{entry:null});throw e;}
    }
    if(req.method!=='POST')return sendJson(res,405,{});
    if(req.headers.origin!=='http://'+req.headers.host || !(await isAuthorizedAdmin(req)).ok)return sendJson(res,403,{});
    const parts=[];
    let length=0;
    for await(const chunk of req){
      length+=chunk.length;
      if(length>400000)return sendJson(res,413,{});
      parts.push(chunk);
    }
    let data;
    try { data=JSON.parse(Buffer.concat(parts).toString()); } catch {return sendJson(res,400,{});}
    if(data?.remove===true){await rm(file,{force:true});return sendJson(res,200,{entry:null});}
    const entry={product_id:pid,rating:data?.rating,updated_at:new Date().toISOString()};
    if(!Number.isInteger(entry.rating)||entry.rating<1||entry.rating>5)return sendJson(res,400,{});
    for(const [key,max] of Object.entries({title:100,body:4000,pros:500,cons:500,verdict:300,photo:350000})){
      const val=data[key];
      if(typeof val!=='string'||val.length>max)return sendJson(res,400,{});
      entry[key]=val.trim();
    }
    if(!entry.title||entry.body.length<10||(entry.photo&&!/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(entry.photo)))return sendJson(res,400,{});
    await mkdir(dir,{recursive:true});
    const tmp=file+'.'+randomUUID();
    await writeFile(tmp,JSON.stringify(entry));
    await rename(tmp,file);
    return sendJson(res,200,{entry});
  }catch{return sendJson(res,500,{});}
}
