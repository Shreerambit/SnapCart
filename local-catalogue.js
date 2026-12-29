// Run with node local-catalogue.js. This loopback preview never loads .env.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync,mkdirSync,existsSync,statSync,createReadStream} from 'node:fs';
import {extname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const file=name=>fileURLToPath(new URL(name,import.meta.url));
const read=name=>readFileSync(file(name),'utf8');
export function catalogue(path){
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)))');
  const insert=db.prepare('INSERT INTO products VALUES(?,?,?)');
  if(!db.prepare('PRAGMA user_version').get().user_version){
    db.exec('BEGIN IMMEDIATE');
    for(const p of JSON.parse(read('lib/catalogue-seed.json')))insert.run(p.id,p.slug,JSON.stringify(p));
    db.exec('PRAGMA user_version=1;COMMIT');
  }
  return {
    close:()=>db.close(),
    list:()=>db.prepare('SELECT data FROM products ORDER BY rowid').all().map(row=>JSON.parse(row.data)),
    remove:id=>db.prepare('DELETE FROM products WHERE id=?').run(id).changes,
    save(id,changes){
      const row=id && db.prepare('SELECT data FROM products WHERE id=?').get(id);
      if(id&&!row)throw Error('Product no longer exists');
      const now=new Date().toISOString();
      const p={...(row?JSON.parse(row.data):{created_at:now}),...changes,id:id||'sc-'+randomUUID(),updated_at:now};
      if(!p.name?.trim()||!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug)||!Number.isFinite(p.price)||p.price<=0||
        !Number.isSafeInteger(p.stock)||p.stock<0||!Array.isArray(p.images)||!p.images.every(x=>typeof x==='string')||
        !Array.isArray(p.flags?.sizes)||!p.flags.sizes.every(x=>/^[A-Z0-9 -]{1,20}$/.test(x)))throw Error('Invalid product');
      if(row)db.prepare('UPDATE products SET slug=?,data=? WHERE id=?').run(p.slug,JSON.stringify(p),id);
      else insert.run(p.id,p.slug,JSON.stringify(p));
      return p;
    }
  };
}

export function preview(store,password,port=4199){
  const sessions=new Map(), origin='http://localhost:'+port;
  const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.jpeg':'image/jpeg','.glb':'model/gltf-binary'};
  return createServer(async(req,res)=>{
    const send=(status,obj={})=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(obj))};
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"connect-src 'self' data: blob:; form-action 'self'; base-uri 'self'; frame-ancestors 'none'");
    if(req.headers.host!=='localhost:'+port)return send(403);
    const url=new URL(req.url,origin), route=url.pathname.slice(1)||'index.html';
    const token=req.headers.cookie?.match(/(?:^|; *)scCatalog=([a-f0-9-]+)/)?.[1];
    const admin=sessions.get(token)>Date.now();
    try{
      const writing=req.method!=='GET';
      if(writing && req.headers.origin!==origin)return send(403);
      if(writing && route!=='demo/session' && (!admin || route!=='demo/products'))return send(403);
      const body=async()=>{
        let data='';req.setEncoding('utf8');
        for await(const chunk of req){data+=chunk;if(data.length>32000000)throw Error('Too large')}
        return JSON.parse(data);
      };
      if(route==='demo/session'){
        if(!writing)return send(200,{success:admin});
        if(req.method==='DELETE'){sessions.delete(token);return send(200,{success:true})}
        const login=await body();
        if(login.email!=='demo@localhost.test'||login.password!==password)return send(403,{success:false,error:'Check your local demo credentials.'});
        const key=randomUUID();sessions.set(key,Date.now()+14400000);
        res.setHeader('Set-Cookie','scCatalog='+key+'; HttpOnly; Path=/demo; SameSite=Strict');
        return send(200,{success:true});
      }
      if(route==='demo/products'){
        if(!writing){
          const all=url.searchParams.has('admin');
          if(all&&!admin)return send(403);
          return send(200,store.list().filter(p=>all||p.active!==false));
        }
        const {id,changes}=await body();
        if(req.method==='DELETE')return send(store.remove(id)?200:404);
        if(req.method==='POST')return send(200,store.save(id,changes));
        return send(405);
      }
      if(route==='demo/feedback'){
        const p=store.list().find(item=>item.id===url.searchParams.get('id') && item.active!==false);
        const row=p && JSON.parse(read('lib/external-feedback.json')).find(r=>r.id===p.id && r.slug===p.slug);
        return send(200,row?{source:'Meesho',slug:p.slug,code:row.code,summary:row.summary,counts:row.counts}:null);
      }
      if(route==='api/meesho-reviews')return send(200,{entries:[]});
      if(!['index.html','admin.html','admin.js','supabase.js','script.js','style.css'].includes(route)&&
        !(/^(assets|js)\/[a-zA-Z0-9_./-]+$/.test(route)&&!route.includes('..')))return send(404);
      if(!existsSync(file(route))||!statSync(file(route)).isFile())return send(404);
      res.setHeader('Content-Type',types[extname(route)]||'application/octet-stream');
      if(route==='supabase.js')return res.end('window.localCatalogue=true;\n'+read(route).replace(/^const SUPABASE_(URL|ANON_KEY) = .*$/gm,"const SUPABASE_$1 = '';"));
      if(route==='index.html')return res.end(read(route).replace('</body>','<script src="js/demo-feedback.js"></script></body>'));
      if(route==='admin.html')return res.end(read(route).replace('Admin Login','Local catalogue login').replaceAll('admin@snapcart.in','demo@localhost.test'));
      createReadStream(file(route)).pipe(res);
    }catch(e){send(400,{error:e.message.includes('UNIQUE')?'Product URL already exists.':'Invalid request. Check product fields and upload size.'})}
  });
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  mkdirSync(file('.data/catalogue'),{recursive:true});
  const password=randomBytes(12).toString('hex');
  preview(catalogue(file('.data/catalogue/products.sqlite')),password,4200).listen(4200,'127.0.0.1',()=>console.log('Local catalogue http://localhost:4200/admin.html demo@localhost.test',password));
}
