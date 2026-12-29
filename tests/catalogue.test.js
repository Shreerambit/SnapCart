import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalogue} from '../local-catalogue.js';
import {prepareCheckout} from '../lib/upi-checkout.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
test('catalogue preserves edits, hidden products and deletions across restart',()=>{
  const dir=mkdtempSync(join(tmpdir(),'snap-test-')),path=join(dir,'test.sqlite');
  let db=catalogue(path);
  try{
    const rows=db.list();
    assert.equal(new Set(rows.map(p=>p.slug)).size,rows.length);
    const ivory=rows.find(p=>p.id==='sc-kurta-b3lsq2');
    assert.deepEqual(ivory.flags.sizes,['S','M','L','XL','XXL']);
    assert.deepEqual([ivory.price,ivory.original_price,ivory.images.length,ivory.package_includes.length],[1400,2999,4,3]);
    const shirt=rows.find(p=>p.id==='sc-shirt-gxzvha');
    assert.deepEqual(shirt.flags.sizes,['XS','S','M','L','XL']);
    assert.deepEqual([shirt.price,shirt.original_price,shirt.images.length],[350,999,7]);
    const black=rows.find(p=>p.id==='sc-shirt-2gam5s');
    assert.deepEqual(black.flags.sizes,['FREE SIZE']);
    assert.deepEqual([black.price,black.original_price,black.images.length],[450,1299,2]);
    const item=db.save(null,{name:'Fixture',slug:'fixture',stock:3,price:20,images:['test.png'],flags:{sizes:['S']}});
    db.save(item.id,{price:40,active:false,flags:{sizes:['L']}});
    assert.throws(()=>db.save(null,item),/UNIQUE/);
    db.close();db=catalogue(path);
    const saved=db.list().find(p=>p.id===item.id);
    assert.deepEqual(saved.images,['test.png']);
    assert.equal(saved.active,false);
    assert.equal(saved.price,40);
    assert.deepEqual(saved.flags.sizes,['L']);
    db.remove(item.id);
    db.close();db=catalogue(path);assert.deepEqual(db.list(),rows);
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
});
test('checkout uses stored sizes for a new product',async()=>{
  const store={usesSupabase:true,_sbFetch:async(url,opt)=>opt?[JSON.parse(opt.body)]:url.startsWith('products?')?[{id:'fixture',slug:'fixture',name:'Test',price:44,stock:2,flags:{sizes:['XL']}}]:[]};
  const run=size=>prepareCheckout(store,{checkoutKey:'b'.repeat(64),order:{phone:'fixture',customer_name:'fixture',pincode:'fixture',products:[{id:'fixture',qty:1,size}]}});
  assert.equal((await run('XL')).total,44);
  await assert.rejects(run('S'),/size/);
  await assert.rejects(run(undefined),/size/);
});
