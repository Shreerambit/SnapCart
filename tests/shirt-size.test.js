import {test} from 'node:test';
import assert from 'node:assert/strict';
import { prepareCheckout } from '../lib/upi-checkout.js';
const fixture = products => prepareCheckout({usesSupabase:true,_sbFetch:async (url,opt)=>{
  if(opt) return [JSON.parse(opt.body)];
  if(url.startsWith('products?')) return [{id:'tee',slug:'damn-gud-branded-mens-stripes-half-sleeve-tshirt',price:350,name:'Test',stock:2}];
  return [];
}}, {checkoutKey:'b'.repeat(64),order:{phone:'fixture',customer_name:'fixture',pincode:'fixture',products}});
const line = size=>({id:'tee',qty:1,size,price:1});
test('Distinct sizes keep their selection and use the same catalog price',async()=>{
 const result=await fixture([line('SM'),line('XL')]);
 assert.equal(result.total,700);
 assert.deepEqual(result.products.map(p=>p.size),['SM','XL']);
});
test('Reject missing, invalid and duplicate sizes and excess combined quantities',async()=>{
 for(const size of [undefined,'XXL',''])await assert.rejects(fixture([line(size)]),/size/);
 await assert.rejects(fixture([line('S'),line('S')]),/cart item/);
 await assert.rejects(fixture([line('S'),line('L'),line('M')]),/stock/);
});
