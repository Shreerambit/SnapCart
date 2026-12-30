import {rtcAsset} from './lib/tryon-assets.js';
import { configurePublicClient } from './lib/public-client.js';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
mkdirSync('public', { recursive:true });
for (const asset of ['assets','js','admin.html','index.html','admin.js','script.js','sw.js','style.css','supabase.js','robots.txt','sitemap.xml']) {
  cpSync(asset, 'public/' + asset, { recursive:true });
}

writeFileSync('public/supabase.js',configurePublicClient(readFileSync('supabase.js','utf8')));

mkdirSync('public/js/vendor',{recursive:true});
for(const file of ['tryon-emitter','tryon-artc']){
  const path='/js/vendor/'+file+'.js';
  writeFileSync('public'+path,rtcAsset(path));
}
