import { configurePublicClient } from './lib/public-client.js';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
mkdirSync('public', { recursive:true });
for (const asset of ['assets','js','admin.html','index.html','admin.js','script.js','style.css','supabase.js','robots.txt','sitemap.xml']) {
  cpSync(asset, 'public/' + asset, { recursive:true });
}

writeFileSync('public/supabase.js',configurePublicClient(readFileSync('supabase.js','utf8')));
