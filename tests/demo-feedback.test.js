import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const load=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
const source=load('js/demo-feedback.js');
test('snapshot display is local and has no simulated authors or votes',()=>{
  assert.doesNotMatch(source,/Math.random|Fictional|Next sample|Helpful/);
  for(const [localCatalogue,hostname] of [[false,'localhost'],[true,'example.org']]){
    const original=()=>{};
    const ctx={window:{localCatalogue},location:{hostname},productDetails:original};
    vm.runInNewContext(source,ctx);
    assert.equal(ctx.productDetails,original);
  }
});
test('only six full snapshots have charts, two summaries only, no crossover',async()=>{
  const rows=JSON.parse(load('lib/external-feedback.json'));
  let panel,row;
  const ctx={window:{localCatalogue:true},location:{hostname:'localhost'},productDetails(){},
    catalogueRequest:async()=>({...row,source:'Meesho'}),
    document:{createElement:()=>({querySelector:()=>({}),remove(){panel=null}}),
      getElementById:id=>id==='listingSnapshot'?panel:{append:p=>panel=p}}};
  vm.runInNewContext(source,ctx);
  let charts=0;
  for(row of rows){
    ctx.productDetails(row);
    await new Promise(resolve=>setImmediate(resolve));
    assert.match(panel.innerHTML,/External customer feedback/);
    if(panel.innerHTML.includes('<progress')){
      charts++;
      const bins=[...panel.innerHTML.matchAll(/value="(\d+)" max="(\d+)"/g)];
      assert.equal(bins.length,5);
      assert.equal(bins.reduce((n,m)=>n+Number(m[1]),0),Number(bins[0][2]));
    }
  }
  assert.equal(charts,6);
  ctx.productDetails({id:'other',slug:'other'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(panel,null);
});
test('isolated delivered review, photo, duplicate and invalid upload checks',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000001'::uuid$$;
      create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$;
      create table auth.users(id uuid primary key);
      insert into auth.users values(auth.uid());
      create table products(id text primary key);
      insert into products values('a'),('b');
      create table orders(customer_id uuid,order_status text,payment_method text,payment_status text,products jsonb);
      alter table orders enable row level security;
      create policy payment_admin_update on orders as restrictive using(false);
    `);
    await db.exec(load('sql/16_buyer_reviews.sql'));
    await db.exec(load('sql/20_buyer_review_photos.sql'));
    const submit="select submit_buyer_photo('a',3,'Test review','/9j/2Q==')";
    await assert.rejects(db.query(submit),/Delivered purchase/);
    await db.exec(`insert into orders values(auth.uid(),'delivered','COD',null,'[{"id":"a"},{"id":"b"}]')`);
    await db.query(submit);
    await assert.rejects(db.query(submit),/duplicate key/);
    await assert.rejects(db.query("select submit_buyer_photo('b',4,'Test review','YWFh')"),/check constraint/);
    const get=async id=>(await db.query('select product_feedback_photos($1,0) as result',[id])).rows[0].result;
    assert.equal((await get('b')).count,0);
    const a=await get('a');
    assert.equal(a.average,3);
    assert.equal(a.entries[0].jpeg,'/9j/2Q==');
    assert.equal(a.entries[0].buyer,undefined);
    await db.query("select submit_buyer_review('b',2,'Test text')");
    assert.equal((await get('b')).entries[0].jpeg,null);
  }finally{await db.close();}
});

test('buyer filters use review content and preserve neutral scores in Latest',()=>{
  const script=load('script.js');
  const ctx={};
  vm.runInNewContext(script.slice(script.indexOf('function reviewTopics'),script.indexOf('async function reviewPhoto')),ctx);
  const rows=[{rating:4,body:'Good fabric and colour'},{rating:3,body:'Size fits'},{rating:2,body:'Loose threads'}];
  const filters=ctx.buyerFilters(rows);
  assert.equal(rows.filter(filters.Latest).length,3);
  assert.deepEqual(rows.filter(filters.Positive),[rows[0]]);
  assert.deepEqual(rows.filter(filters.Negative),[rows[2]]);
  assert.deepEqual(rows.filter(filters.Stitching),[rows[2]]);
  assert.deepEqual(rows.filter(filters.Fabric),[rows[0]]);
  assert.equal(filters.Fragrance,undefined);
});
