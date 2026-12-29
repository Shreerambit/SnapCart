import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const load=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
const sql=load('sql/21_kurti_feedback.sql');
const js=load('js/kurti-feedback.js');
const product={id:'sc-kurti-i8j83g',slug:'womens-mixed-print-short-kurtis-pack-of-4'};
test('Supabase import requires exact product, preserves other ratings and is repeatable',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon;create role authenticated;create table products(id text primary key,slug text,active boolean);grant select on products to anon;');
  await db.exec(sql);
  assert.equal((await db.query('select * from external_review_highlights')).rows.length,0);
  await db.query('insert into products values($1,$2,true)',[product.id,product.slug]);
  await db.exec(sql);
  await db.exec("insert into external_review_highlights(product_id,source_code,posted,rating,summary) values('sc-kurti-i8j83g','i8j83g','2025-01-01',2,'Fixture')");
  await db.exec(sql);
  await db.exec('set role anon');
  const rows=(await db.query('select posted::text,rating,summary from external_review_highlights order by posted desc')).rows;
  assert.deepEqual(rows.map(r=>r.rating),[4,4,5,5,2]);
  assert.deepEqual(rows.slice(0,4),JSON.parse(js.split('const previews = ')[1].split(';\n  const original')[0])[product.slug].cards);
  await db.exec('reset role;update products set active=false;set role anon');
  assert.equal((await db.query('select * from external_review_highlights')).rows.length,0);
 }finally{await db.close()}
});
test('local product shows one approved photo and four external summaries once and clears on navigation',async()=>{
 const panels=[];
 class Element{
   children=[]; nodes={};isConnected=true;
   append(x){this.children.push(x)}
   querySelector(s){return this.nodes[s]??=new Element()}
   remove(){panels.splice(panels.indexOf(this),1)}
 }
 const ctx={window:{localCatalogue:true},location:{hostname:'localhost'},productDetails(){},catalogueRequest:async()=>{throw Error('duplicate retrieval')},
 document:{createElement:()=>new Element(),getElementById:id=>id==='pdpReviewsSection'?{append:p=>panels.push(p)}:panels.find(p=>p.id===id)}};
 vm.runInNewContext(js,ctx);
 vm.runInNewContext(load('js/demo-feedback.js'),ctx);
 ctx.productDetails(product);ctx.productDetails(product);
 assert.equal(panels.length,1);
 assert.match(panels[0].innerHTML,/External customer feedback.*partial selection/);
 const [photo,...cards]=panels[0].querySelector('.buyer-cards').children;
 assert.match(photo.innerHTML,/Priya.*★★★★★.*Purchase unverified by SnapCart.*i8j83g-photo-review.png/);
 assert.equal(cards.length,4);
 assert.ok(cards.every(card=>!card.innerHTML.includes('<img')));
 assert.ok(readFileSync(new URL('../assets/i8j83g-photo-review.png',import.meta.url)).length>0);
 assert.deepEqual(cards.map(c=>c.querySelector('b').textContent),['4 ★','4 ★','5 ★','5 ★']);
 assert.equal(new Set(cards.map(c=>c.querySelector('p').textContent)).size,4);
 ctx.productDetails({...product,slug:'other'});
 assert.equal(panels.length,0);
 ctx.productDetails({id:'sc-kurti-iyxlao',slug:'womens-square-neck-short-kurtis-pack-of-3'});
 assert.ok(panels[0].querySelector('.buyer-cards').children.every(c=>!c.innerHTML.includes('Priya')));
});
