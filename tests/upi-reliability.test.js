import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {UpiStore} from '../lib/upi-store.js';
import {encryptSecret,decryptSecret,exchangeCodeForTokens,getValidAccessToken,syncBankEmailsFromGmail} from '../lib/gmail-oauth.js';
import {prepareCheckout} from '../lib/upi-checkout.js';
import {handleUpiApiRequest} from '../lib/upi-router.js';

function fixture(t) {
  const dir=mkdtempSync(path.join(tmpdir(),'upi-reliability-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const config={local:true,dataDir:dir,supabaseUrl:'',serviceRoleKey:''};
  const store=new UpiStore(config);
  return {store,dir,config};
}
const key='isolated stable token key';
process.env.TOKEN_ENCRYPTION_KEY=key;
process.env.GMAIL_USER_EMAIL='bank@example.test';
const json=(data,status=200)=>Response.json(data,{status});
async function seed(store,dir,expired=false){
  await store.saveGmailToken({email:'bank@example.test',status:'connected',
    access_token_enc:encryptSecret('access',dir),refresh_token_enc:encryptSecret('refresh',dir),
    expiry_date:Date.now()+(expired?-1000:600000)});
}

test('OAuth callback encrypts tokens and preserves the refresh token on repeat consent',async t=>{
  const {store,dir,config}=fixture(t);
  await seed(store,dir);
  t.mock.method(globalThis,'fetch',async url=>String(url).endsWith('/profile')?json({emailAddress:'bank@example.test'}):json({access_token:'replacement'}));
  await exchangeCodeForTokens('code',store,dir);
  const row=await new UpiStore(config).getGmailToken();
  assert.equal(decryptSecret(row.refresh_token_enc,dir),'refresh');
  assert.equal(decryptSecret(row.access_token_enc,dir),'replacement');
  assert.ok(!row.access_token_enc.includes('replacement'));
  assert.equal(decryptSecret(row.access_token_enc,dir+'/another-instance'),'replacement');
});
test('concurrent expired access tokens refresh once and preserve rotation',async t=>{
  const {store,dir}=fixture(t);await seed(store,dir,true);
  const fetch=t.mock.method(globalThis,'fetch',async()=>json({access_token:'fresh',refresh_token:'rotated'}));
  const values=await Promise.all([getValidAccessToken(store,dir),getValidAccessToken(store,dir)]);
  assert.equal(fetch.mock.callCount(),1);
  assert.ok(values.every(v=>v.accessToken==='fresh'));
  assert.equal(decryptSecret((await store.getGmailToken()).refresh_token_enc,dir),'rotated');
});
for(const failure of ['429','network']){
  test('temporary '+failure+' preserves authorization and throttles the next sync',async t=>{
    const {store,dir}=fixture(t);await seed(store,dir);
    const fetch=t.mock.method(globalThis,'fetch',async()=>{if(failure==='network')throw Error('network');return json({},429)});
    const result=await syncBankEmailsFromGmail(store,dir);
    assert.equal(result.temporary,true);
    assert.equal((await store.getGmailToken()).status,'connected');
    assert.equal((await syncBankEmailsFromGmail(store,dir)).deferred,true);
    assert.equal(fetch.mock.callCount(),1);
    await store.patchToken({next_sync_at:null});
    fetch.mock.mockImplementation(async()=>json({messages:[]}));
    assert.equal((await syncBankEmailsFromGmail(store,dir)).connected,true);
    assert.ok((await store.getGmailToken()).last_sync_at);
  });
}
test('401 refreshes once and pagination resumes after restart',async t=>{
  const {store,dir,config}=fixture(t);await seed(store,dir);
  let n=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if(String(url).includes('oauth2.'))return json({access_token:'new'});
    if(++n===1)return json({},401);
    if(n===2)return json({messages:[],nextPageToken:'second'});
    assert.equal(new URL(url).searchParams.get('pageToken'),'second');
    return json({messages:[]});
  });
  assert.equal((await syncBankEmailsFromGmail(store,dir)).more,true);
  await store.patchToken({next_sync_at:null});
  assert.equal((await syncBankEmailsFromGmail(new UpiStore(config),dir)).more,false);
});
test('invalid_grant requires reconnection',async t=>{
  const {store,dir}=fixture(t);await seed(store,dir,true);
  t.mock.method(globalThis,'fetch',async()=>json({error:'invalid_grant'},400));
  assert.equal((await syncBankEmailsFromGmail(store,dir)).connected,false);
  assert.equal((await store.getGmailToken()).status,'revoked');
});
test('database errors cannot consult disk or confirm payment',async t=>{
  const {dir}=fixture(t);const store=new UpiStore({dataDir:dir,supabaseUrl:'https://db.example.test',serviceRoleKey:'sb_secret_fixture'});
  t.mock.method(globalThis,'fetch',async (_url,opts)=>{assert.equal(opts.headers.Authorization,undefined);return json({},503)});
  await assert.rejects(store.getGmailToken(),/database/);
  await assert.rejects(store.verifyAtomic({orderId:'SC-TEST',utr:'123456789012'}),/database/);
  assert.equal(existsSync(store.filePath),false);
});
test('customer checkout uses catalog prices, discounts and free shipping',async()=>{
  let saved;
  const store={usesSupabase:true,_sbFetch:async(url,options)=>{
    if(url.startsWith('products?'))return [{id:'item',stock:3,price:249.99,original_price:300}];
    if(options){saved=JSON.parse(options.body);return [saved];}return [];
  }};
  const body={checkoutKey:'a'.repeat(64),order:{products:[{id:'item',qty:2,price:0.01}],phone:'fixture',customer_name:'fixture',pincode:'fixture',total:0.02}};
  const order=await prepareCheckout(store,body);
  assert.deepEqual([order.total,order.discount_amount,order.shipping_amount],[499.98,100.02,0]);
  await assert.rejects(prepareCheckout(store,{orderId:order.order_id,amount:0.02}),/session/);
});
test('QR and app link carry the authoritative amount and unique order reference',()=>{
  const source=readFileSync(new URL('../script.js',import.meta.url),'utf8');
  const start=source.indexOf('  const upiId = session.upiId');
  const end=source.indexOf('  const backdrop',start);
  const uri=vm.runInNewContext(source.slice(start,end)+'upiUri',{session:{expectedAmountPaise:24999,upiId:'merchant@upi',payeeName:'Shop'},orderId:'SC-TEST'});
  const params=new URL(uri).searchParams;
  assert.equal(params.get('am'),'249.99');assert.equal(params.get('tr'),'SC-TEST');assert.equal(params.get('pa'),'merchant@upi');
  assert.match(source,/qrImg.src.*encodeURIComponent\(upiUri\)/);
});
test('admin Gmail and payment endpoints require authentication',async()=>{
  for(const [method,path] of [['GET','/api/gmail/status'],['GET','/api/gmail/auth-url'],['POST','/api/gmail/sync'],['POST','/api/admin/upi/manual-approve']]){
    let status;
    await handleUpiApiRequest({method,headers:{host:'localhost'}},{writeHead(s){status=s},end(){}},path,new URL('http://localhost'+path),{store:{}});
    assert.equal(status,401);
  }
});
