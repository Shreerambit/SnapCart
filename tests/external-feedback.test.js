import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {catalogue,preview} from '../local-catalogue.js';
const load=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const data=JSON.parse(load('lib/external-feedback.json'));
test('Meesho samples have unique mappings and identical SQL rating counts',()=>{
  const sql=load('sql/19_external_feedback.sql');
  assert.equal(new Set(data.map(r=>r.id)).size,data.length);
  assert.equal(new Set(data.map(r=>r.code)).size,data.length);
  assert.ok(!data.some(r=>['j9uapx','7671o2','703ms'].includes(r.code)));
  for(const r of data){
    assert.ok(sql.includes("('"+r.id+"','"+r.slug+"','"+r.code+"',array["+r.counts+"],'"+r.summary+"')"));
    assert.equal(r.counts.length,5);
  }
  assert.deepEqual(data.filter(r=>r.evidence==='ZIP').map(r=>r.counts),[[3,1,0,0,0],[6,1,0,0,0],[2,2,0,0,0]]);
});
test('local preview returns summary-only data and no legacy media',async()=>{
  const db=catalogue(':memory:');
  const server=preview(db,'fixture',0);
  try{
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const get=async path=>{
      const http=await import('node:http');
      return new Promise((resolve,reject)=>http.get({host:'127.0.0.1',port:server.address().port,path,headers:{host:'localhost:0'}},r=>{
        let body='';r.on('data',chunk=>body+=chunk);
        r.on('end',()=>resolve(JSON.parse(body)));
      }).on('error',reject));
    };
    for(const row of data){
      const {source,slug,code,summary,counts,...extra}=await get('/demo/feedback?id='+row.id);
      assert.deepEqual({source,slug,code,summary,counts},{source:'Meesho',slug:row.slug,code:row.code,summary:row.summary,counts:row.counts});
      assert.deepEqual(extra,{});
    }
    assert.deepEqual(await get('/api/meesho-reviews'),{entries:[]});
    db.save(data[0].id,{active:false});
    assert.equal(await get('/demo/feedback?id='+data[0].id),null);
    assert.equal(await get('/demo/feedback?id=sc-soundbook-01'),null);
  }finally{server.close();db.close()}
});

test('product pages omit the external summary and its network request',()=>{
  const code=load('script.js');
  assert.doesNotMatch(code,/meeshoFeedback|external_feedback_for_product|feedback\?id=|External feedback from Meesho/);
  assert.match(code,/showStaffReview\(p.id\)/);
  assert.match(code,/product_feedback/);
});
