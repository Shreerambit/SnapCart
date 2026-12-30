import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';

const topics = ['Delivery','Payments','Returns','Account','Product','Other'];
const loopback = new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);

// Local preview inbox, outside the static site, the cloud-synced project and the payment store.
export async function receiveSupport(req,res) {
  const reply = (status,body) => {
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'POST') return reply(405,{ok:false});
  if (!loopback.has(req.socket.remoteAddress) || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host) ||
      req.headers.origin !== 'http://' + req.headers.host) return reply(403,{ok:false});
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return reply(415,{ok:false});
  let data;
  try {
    const parts=[];
    let length=0;
    for await (const chunk of req) {
      length+=chunk.length;
      if (length>16384) return reply(413,{ok:false});
      parts.push(chunk);
    }
    data=JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch { return reply(400,{ok:false}); }
  const entry={};
  for (const [field,max] of Object.entries({name:100,email:254,topic:24,order:60,message:2500})) {
    const value=data?.[field] ?? '';
    if (typeof value!=='string'||value.length>max) return reply(422,{ok:false});
    entry[field]=value.trim();
  }
  if (!entry.name || !topics.includes(entry.topic) || entry.message.length<10 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry.email) || !/^[\w-]*$/.test(entry.order))
    return reply(422,{ok:false});
  const id=randomUUID();
  const inbox=process.env.SNAPCART_SUPPORT_INBOX || join(homedir(),'.snapcart','support');
  try {
    await mkdir(inbox,{recursive:true,mode:0o700});
    await writeFile(join(inbox,id+'.json'),JSON.stringify({id,created:new Date().toISOString(),...entry}),{flag:'wx',mode:0o600});
    reply(201,{ok:true,id,local:true});
  } catch { reply(503,{ok:false}); }
}
