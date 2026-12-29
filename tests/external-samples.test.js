import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
const evidence=JSON.parse(read('lib/external-samples.json'));
const sql=read('sql/22_external_samples.sql')+'\n'+read('sql/23_kurti_samples.sql')+'\n'+read('sql/24_iyxlao_feedback.sql')+'\n'+read('sql/25_hjqqmz_feedback.sql');
test('all twelve references retain dates and stars with uncertain pairs held separately',()=>{
 assert.equal(new Set(evidence.map(x=>x.code)).size,12);
 const entries=evidence.flatMap(d=>d.records);
 assert.equal(entries.length,483);
 assert.equal(entries.flatMap(r=>r.duplicates||[]).length,3);
 assert.equal(evidence.filter(d=>d.localId).flatMap(d=>d.records).length,478);
 for(const d of evidence){
   assert.equal(new Set(d.records.map(r=>r.ref)).size,d.records.length);
   assert.ok(d.url.endsWith('/'+d.code));
   for(const r of d.records){
     assert.ok(r.rating>=1&&r.rating<=5&&Number.isInteger(r.rating));
     assert.equal(new Date(r.posted).toISOString().slice(0,10),r.posted);
   }
 }
 assert.doesNotMatch(read('js/kurti-feedback.js'),/meesho|\.json|https:|customer_name/i);
});
test('Supabase migration is repeatable, limits public fields and excludes absent listings',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon;create role authenticated;create table products(id text primary key,slug text,active boolean);');
  const shirt=evidence.find(d=>d.code==='7v83p7');
  await db.query("insert into products values('sc-1796872188639',$1,true),('other','other',true)",[shirt.slug]);
  await db.exec(sql);await db.exec(sql);
  assert.equal((await db.query('select * from products')).rows.length,2);
  assert.equal((await db.query('select * from external_samples')).rows.length,1);
  await db.exec('set role anon');
  await assert.rejects(db.query('select * from external_samples'),/permission denied/);
  const fetch=async id=>(await db.query('select shop_external_sample($1) as s',[id])).rows[0].s;
  assert.equal((await fetch('sc-1796872188639')).count,397);
  assert.equal(await fetch('other'),null);
  await db.exec('reset role;delete from external_samples;delete from products');
  for(const d of evidence.filter(x=>x.localId))await db.query('insert into products values($1,$2,true)',[d.localId,d.slug]);
  await db.exec(sql);await db.exec(sql);
  assert.equal((await db.query('select * from external_samples')).rows.length,10);
  await db.exec('set role anon');
  for(const d of evidence.filter(x=>x.localId)){
    const s=await fetch(d.localId);
    if(!d.summary){assert.equal(s,null);continue}
    assert.equal(s.count,d.records.length||2);
    assert.doesNotMatch(JSON.stringify(s),/meesho|\.json|https:|customer_name/i);
    assert.equal(s.cards.length,d.records.filter(x=>Object.hasOwn(x,'summary')).length);
    if(['iyxlao','hjqqmz'].includes(d.code)){
      const views=JSON.parse(read('js/kurti-feedback.js').split('const previews = ')[1].split(';\n  const original')[0]);
      assert.deepEqual(s.cards,views[d.slug].cards);
      assert.equal(s.count,d.code==='iyxlao'?40:20);
    }
  }
 }finally{await db.close()}
});
test('kurti drawer updates retain both December 17 ratings, votes and previous references',()=>{
 const views=JSON.parse(read('js/kurti-feedback.js').split('const previews = ')[1].split(';\n  const original')[0]);
 for(const [code,votes] of Object.entries({i93bq4:[1,6,21,28]})){
  const d=evidence.find(x=>x.code===code);
  assert.deepEqual(d.records.map(r=>r.helpful).sort((a,b)=>a-b),votes);
  assert.deepEqual(views[d.slug].cards,[...d.records].sort((a,b)=>b.posted.localeCompare(a.posted)).map(({posted,rating,summary})=>({posted,rating,summary})));
 }
 assert.equal(evidence.find(x=>x.code==='hjqqmz').records.filter(r=>r.ref.startsWith('snapshot-')).length,2);
 assert.deepEqual(evidence.find(x=>x.code==='iyxlao').records.filter(r=>r.posted==='2026-12-17').map(r=>r.rating),[5,3,4]);
});

test('iyxlao ZIP preserves dates, ratings, helpful counts and distinct observations',()=>{
 const d=evidence.find(x=>x.code==='iyxlao');
 assert.deepEqual(d.records.map(r=>[r.posted,r.rating,r.helpful]),[["2026-12-22",5,0],["2026-12-17",5,1],["2026-12-17",3,0],["2026-12-28",5,0],["2026-12-28",5,0],["2026-12-28",5,0],["2026-12-27",5,0],["2026-12-27",5,0],["2026-12-27",5,0],["2026-12-26",5,0],["2026-12-26",5,0],["2026-12-24",5,0],["2026-12-23",5,0],["2026-12-21",5,0],["2026-12-20",5,0],["2026-12-19",5,0],["2026-12-18",5,2],["2026-12-17",4,0],["2026-12-15",4,0],["2026-12-12",5,0],["2026-12-12",5,0],["2026-12-11",3,0],["2026-12-01",4,1],["2026-11-29",5,1],["2026-11-22",5,3],["2026-11-25",4,0],["2026-11-22",4,0],["2026-11-19",4,0],["2026-12-02",2,0],["2026-11-17",4,2],["2026-12-06",5,0],["2026-12-02",5,0],["2026-11-28",5,0],["2026-11-26",5,0],["2026-11-23",5,0],["2026-11-20",5,0],["2026-11-20",3,0],["2026-11-19",5,0],["2026-12-21",1,0],["2026-11-26",1,0]]);
 assert.equal(d.records.filter(r=>r.zipRef).length,3);
 assert.equal(d.records.filter(r=>r.posted==='2026-12-27'&&r.summary==='Emoji-only feedback.').length,2);
 assert.match(d.records.find(r=>r.rating===2).summary,/rough.*finishing.*maroon/);
 assert.equal(d.records.filter(r=>r.rating===1).length,2);
 assert.ok(d.records.every(r=>r.summary&&!r.photos&&!r.name));
});

test('floral four-pack retains complaints and rating-only rows without private photos',()=>{
 const rows=evidence.find(x=>x.code==='hjqqmz').records;
 assert.equal(new Set(rows.map(x=>x.alias)).size,20);
 assert.equal(rows.filter(x=>x.summary===null).length,6);
 assert.match(rows.find(x=>x.rating===2).summary,/colour/);
 assert.ok(rows.every(x=>!x.name&&!x.images&&!x.text));
 assert.doesNotMatch(read('js/kurti-feedback.js'),/thumbnail-|private-evidence/);
});
