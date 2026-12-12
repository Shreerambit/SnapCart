import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { readJsonBody } from '../lib/upi-router.js';

const source = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('large catalog image stays out of UPI checkout and retries reuse the key', async () => {
  const script = source('script.js');
  const js = script.slice(script.indexOf('async function beginUpiCheckout'), script.indexOf('async function openDirectUpiModal'));
  const requests = [];
  const storage = new Map();
  const ctx = vm.createContext({crypto:webcrypto, TextEncoder,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},getCustomerSession:async()=>null,
    sessionStorage:{getItem:()=>null},
    fetch:async(_url,opts)=>{requests.push(opts.body);return Response.json({orderId:'SC-fixture',paymentToken:'fixture'})}
  });
  vm.runInContext(js,ctx);
  const order = {customer_name:'Test',phone:'1234567890',house:'1',street:'Road',city:'Test',state:'Test',pincode:'123456',
    products:[{id:'p1',qty:2,price:1,name:'Test',image:'data:image/png;base64,'+'A'.repeat(220000)}],total:2};
  await ctx.beginUpiCheckout(order);
  await ctx.beginUpiCheckout(order);
  assert.equal(requests[0],requests[1]);
  const body = JSON.parse(requests[0]);
  const old = JSON.stringify({order,checkoutKey:body.checkoutKey});
  await assert.rejects(readJsonBody({body:JSON.parse(old)}),/too large/);
  assert.deepEqual((await readJsonBody({body})).order.products,[{id:'p1',qty:2}]);
  assert.ok(Buffer.byteLength(requests[0]) < 512);
  console.log('Checkout fixture bytes before/after:',Buffer.byteLength(old),Buffer.byteLength(requests[0]));
});

const product = {id:'p1',name:'Book',slug:'book',description:'Original',stock:9,price:10,original_price:20,
  active:false,variants:[{name:'Blue'}],images:['original.png'],specs:{size:'small'},features:['A'],flags:{custom:true}};
function editor() {
  const nodes = new Map([...source('admin.html').matchAll(/\bid="([^"]+)"/g)].map(([,id])=>[id,{
    value:'',style:{},dataset:{},scrollIntoView(){},checked:false,disabled:false
  }]));
  const writes=[], notices=[];
  const api = {from:()=>{
    let action='read', payload, target;
    const query={select(){return query},eq(key,id){assert.equal(key,'id');target=id;return query},
      update(data){action='update';payload=data;return query},insert(data){action='insert';payload=data;return query},
      async single(){if(action==='read'){assert.equal(target,product.id);return {data:structuredClone(product)}}
        writes.push({action,target,payload:JSON.parse(JSON.stringify(payload))});return {data:{id:target || payload.id}}}};
    return query;
  }};
  const ctx=vm.createContext({window:{},document:{getElementById:id=>nodes.get(id),addEventListener(){}},crypto:webcrypto,api,notices});
  vm.runInContext(source('supabase.js'),ctx);
  vm.runInContext(source('admin.js'),ctx);
  vm.runInContext("sb=api; loadProds=async()=>{}; toast=s=>notices.push(s);",ctx);
  return {ctx,nodes,writes,notices};
}
for(const [field,column,value] of [['pPrice','price',12],['pName','name','New title'],['pDesc','description','New description'],['pStock','stock',0]]){
  test('editing only '+column+' preserves other product fields and images',async()=>{
    const {ctx,nodes,writes,notices}=editor();
    await ctx.editProd('p1');
    assert.equal(nodes.get('pName').value,'Book');
    assert.equal(nodes.get('saveProd').textContent,'Update Product');
    assert.equal(nodes.get('pActive').checked,false);
    assert.match(nodes.get('pImgs').innerHTML,/original.png/);
    assert.deepEqual(JSON.parse(nodes.get('pSpecs').value),product.specs);
    nodes.get(field).value=String(value);
    await ctx.saveProd();
    assert.equal(writes.length,1);
    const {action,target,payload}=writes[0];
    assert.equal(action,'update');assert.equal(target,'p1');
    assert.ok(payload.updated_at);delete payload.updated_at;
    assert.deepEqual(payload,{[column]:value});assert.equal(notices.at(-1),'Product updated');
  });
}
test('cancel and unchanged edit perform no writes',async()=>{
  const {ctx,nodes,writes}=editor();await ctx.editProd('p1');
  nodes.get('pName').value='Discard me';ctx.closeProductEditor();
  assert.equal(nodes.get('prodEditor').style.display,'none');
  await ctx.editProd('p1');await ctx.saveProd();assert.equal(writes.length,0);
});
test('add mode inserts a separate product',async()=>{
  const {ctx,nodes,writes}=editor();await ctx.editProd('p1');ctx.openProd(null);
  assert.equal(nodes.get('saveProd').textContent,'Add Product');
  nodes.get('pName').value='New product';await ctx.saveProd();
  assert.equal(writes[0].action,'insert');assert.notEqual(writes[0].payload.id,'p1');
});


for (const reload of [false,true]) test(reload ? 'mobile reload automatically resumes the original payment' : 'reopening a saved payment checks server status before showing its review form',async()=>{
  const script=source('script.js');
  const js=script.slice(script.indexOf('function initPaymentRecovery'),script.indexOf('async function beginUpiCheckout'));
  const saved={orderId:'SC-RECOVERY',paymentToken:'test-token',savedAt:Date.now(),owner:null};
  const button={hidden:true};
  let opened;
  const ctx=vm.createContext({location:{hash:'#checkout'},document:{getElementById:()=>button},localStorage:{getItem:()=>JSON.stringify(saved)},
    AbortSignal,getCustomerSession:async()=>null,openDirectUpiModal:async params=>{opened=params},
    toast: msg=>assert.fail(msg),fetch:async(url,opts)=>{
      assert.match(url,/payment-status.*SC-RECOVERY/);
      assert.equal(opts.headers['X-Payment-Token'],saved.paymentToken);
      return Response.json({ok:false,status:'manual_review'});
    }});
  vm.runInContext(js,ctx);
  ctx.initPaymentRecovery(reload);
  if (reload) await new Promise(resolve=>setImmediate(resolve));
  else await button.onclick();
  assert.equal(opened.recovered,true);
  assert.equal(opened.session.status,'manual_review');
});

test('My Orders checks a pending payment using the owner session, refreshes history and throttles repeats',async()=>{
  const script=source('script.js');
  const js=script.slice(script.indexOf('function upiUnpaid'),script.indexOf('function renderMyOrdersList'));
  const state={user:{id:'owner'},page:'orders'};
  let requests=0, reads=0;
  const ctx=vm.createContext({state,document:{getElementById:()=>({})},renderMyOrdersList(){},AbortSignal,
    getCustomerSession:async()=>({access_token:'fixture',user:state.user}),
    fetchCustomerOrders:async()=>[{order_id:'A',payment_method:'UPI',payment_status:++reads===1?'pending':'paid'}],
    fetch:async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer fixture');assert.match(url,/payment-status/);
      requests++;return Response.json({ok:true,status:'verified'});}});
  vm.runInContext(js,ctx);
  await ctx.renderMyOrdersPage();
  await new Promise(resolve=>setImmediate(resolve));
  await ctx.checkOrderPayment('A');
  assert.equal(requests,1);
  assert.equal(state.customerOrders[0].payment_status,'paid');
});
