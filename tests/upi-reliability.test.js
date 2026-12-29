import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {generateKeyPairSync,sign} from 'node:crypto';
import {authorizedPush} from '../lib/gmail-push.js';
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
  const adjusted=vm.runInNewContext(source.slice(start,end)+'upiUri',{session:{expectedAmountPaise:49899,baseAmountPaise:49900,merchantReference:'SP'+'A'.repeat(32),upiId:'merchant@upi'},orderId:'SC-TEST'});
  const adjustedParams=new URL(adjusted).searchParams;
  assert.equal(adjustedParams.get('tr'),'SP'+'A'.repeat(32));
  assert.equal(adjustedParams.get('am'),'498.99');
  assert.match(source,/qrImg.src.*encodeURIComponent\(upiUri\)/);
});
test('admin Gmail and payment endpoints require authentication',async()=>{
  for(const [method,path] of [['GET','/api/gmail/status'],['GET','/api/gmail/auth-url'],['POST','/api/gmail/sync'],['POST','/api/admin/upi/manual-approve']]){
    let status;
    await handleUpiApiRequest({method,headers:{host:'localhost'}},{writeHead(s){status=s},end(){}},path,new URL('http://localhost'+path),{store:{}});
    assert.equal(status,401);
  }
});

test('Gmail push accepts the configured signed identity and audience only',async t=>{
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const jwk={...publicKey.export({format:'jwk'}),kid:'fixture',use:'sig'};
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs');
    return Response.json({keys:[jwk]});
  });
  const audience='https://example.test/hook', email='push@example.test';
  const now=Math.floor(Date.now()/1000);
  const claims={iss:'https://accounts.google.com',aud:audience,email,email_verified:true,iat:now,exp:now+3600};
  const encode=obj=>Buffer.from(JSON.stringify(obj)).toString('base64url');
  const jwt=changes=>{
    const payload=encode({alg:'RS256',kid:'fixture'})+'.'+encode({...claims,...changes});
    return 'Bearer '+payload+'.'+sign('RSA-SHA256',Buffer.from(payload),privateKey).toString('base64url');
  };
  assert.equal(await authorizedPush(jwt({}),audience,email),true);
  for(const invalid of [{aud:'another'},{email:'other@example.test'},{exp:now-1},{email_verified:false}]) {
    assert.equal(await authorizedPush(jwt(invalid),audience,email),false);
  }
});

test('stale Gmail history falls back to sender search and commits the replacement after pagination',async t=>{
  const {store,dir}=fixture(t);
  const oldTopic=process.env.GMAIL_WATCH_TOPIC;
  t.after(()=>{if(oldTopic===undefined) delete process.env.GMAIL_WATCH_TOPIC; else process.env.GMAIL_WATCH_TOPIC=oldTopic;});
  process.env.GMAIL_WATCH_TOPIC='projects/fixture/topics/credits';
  await store.saveGmailToken({status:'connected',refresh_token_enc:encryptSecret('refresh',dir),access_token_enc:encryptSecret('access',dir),
    expiry_date:Date.now()+600000,history_cursor:'100',last_sync_at:new Date().toISOString()});
  t.mock.method(globalThis,'fetch',async url=>{
    const u=new URL(url);
    if(u.pathname.endsWith('/history')) return u.searchParams.get('startHistoryId')==='100' ? Response.json({},{status:404}) : Response.json({});
    if(u.pathname.endsWith('/profile')) return Response.json({historyId:'200'});
    assert.ok(u.searchParams.get('q').includes('from:'));
    return Response.json(u.searchParams.has('pageToken') ? {} : {nextPageToken:'second'});
  });
  assert.equal((await syncBankEmailsFromGmail(store,dir)).more,true);
  assert.equal((await store.getGmailToken()).history_cursor,'100');
  await store.patchToken({next_sync_at:null});
  assert.equal((await syncBankEmailsFromGmail(store,dir)).more,false);
  assert.equal((await store.getGmailToken()).history_cursor,'200');
  await store.patchToken({next_sync_at:null});
  assert.equal((await syncBankEmailsFromGmail(store,dir)).diagnostics.mode,'history');
});

test('returning from a UPI app immediately checks server status without overlapping requests',async()=>{
  const src=readFileSync(new URL('../script.js',import.meta.url),'utf8');
  const js=src.slice(src.indexOf('  const startPolling ='),src.indexOf('  startPolling();'))+'startPolling();';
  let calls=0,finish,visible,shown,verified=false;
  const ctx={setInterval:()=>1,clearInterval(){},pollTimer:null,pollEvents:new AbortController(),AbortSignal,
    session:{paymentToken:'fixture'},orderId:'SC-TEST',expiresMs:Date.now()+900000,backdrop:{hidden:false},
    document:{hidden:true,getElementById:()=>({textContent:'SC-TEST'}),addEventListener(_e,fn){visible=fn}},
    window:{addEventListener(_e,fn){shown=fn}},fetch:()=>{calls++;return new Promise(resolve=>{finish=resolve})},
    handleVerifyResult(result){verified=result.status==='verified' && result.ok}};
  vm.runInNewContext(js,ctx);
  ctx.document.hidden=false;
  const returning=visible();
  shown();
  assert.equal(calls,1);
  finish(Response.json({status:'verified',ok:true}));
  await returning;
  assert.equal(verified,true);
});
for (const [platform, apps] of [
  ['Android', ['PhonePe','Google Pay','Paytm','Other UPI apps']],
  ['iPhone', ['Google Pay','Other UPI apps']],
  ['Desktop', []],
]) {
  test(platform+' uses one reserved session for QR, app handoff and return',async()=>{
    const source=readFileSync(new URL('../script.js',import.meta.url),'utf8');
    const modal=source.slice(source.indexOf('function mobileUpiLinks'),source.indexOf('function finishCheckoutSuccess'));
    const elements={}, events={}, requests=[];
    let scanned=false, success=false, verified=false;
    const node=id=>elements[id] ??= {
      children:[], reset(){}, querySelector(){return {};},
      removeAttribute(key){delete this[key]}, append(child){this.children.push(child)},
      replaceChildren(){this.children=[]}, scrollIntoView(){scanned=true}
    };
    const subscribe=(name,fn)=>{events[name]=fn};
    const ctx=vm.createContext({
      navigator:{userAgent:platform}, performance, AbortController, AbortSignal,
      window:{addEventListener:subscribe}, document:{getElementById:node,createElement:()=>({}),addEventListener:subscribe},
      localStorage:{getItem:()=>null,removeItem(){}},sessionStorage:{removeItem(){}},
      INR:String,paymentAdjustmentLabel:String,clearInterval(){},setInterval:()=>1,setTimeout:fn=>fn(),
      finishCheckoutSuccess(){success=true},
      fetch:async(path,opts)=>{
        requests.push([path,opts.headers['X-Payment-Token']]);
        return Response.json({ok:verified,status:verified?'verified':'pending',receivedPaise:49925});
      }
    });
    vm.runInContext(modal,ctx);
    const session={paymentToken:'fixture',merchantReference:'SP'+'C'.repeat(32),upiId:'test@upi',
      payeeName:'Test & Shop',expectedAmountPaise:49925,baseAmountPaise:49900,status:'pending',
      expiresAt:new Date(Date.now()+900000).toISOString()};
    await ctx.openDirectUpiModal({session,orderId:'SC-TEST'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(node('upiQrImg').src,undefined);
    node('upiConfirmAmount').onclick();
    const uri=node('upiAppLink').href;
    assert.equal(new URL(node('upiQrImg').src).searchParams.get('data'),uri);
    assert.deepEqual(Object.fromEntries(new URL(uri).searchParams),{pa:'test@upi',pn:'Test & Shop',am:'499.25',
      cu:'INR',tr:session.merchantReference,tn:'Order SC-TEST'});
    const choices=node('upiAppChoices').children;
    assert.deepEqual(choices.map(a=>a.textContent),apps);
    for (const link of choices) assert.equal(new URL(link.href).search,new URL(uri).search);
    if (platform==='Android') {
      ['com.phonepe.app','com.google.android.apps.nbu.paisa.user','net.one97.paytm'].forEach((pkg,i)=>{
        assert.ok(choices[i].href.endsWith('#Intent;scheme=upi;package='+pkg+';end'));
      });
    }
    if (platform==='iPhone') assert.ok(choices[0].href.startsWith('gpay://upi/pay?'));
    if (apps.length) {
      assert.equal(choices.at(-1).href,uri);
      node('upiScanCode').onclick();
      assert.equal(scanned,true);
    }
    await events.focus();
    assert.equal(success,false);
    verified=true;
    await events.visibilitychange();
    assert.equal(success,true);
    assert.equal(node('upiMobileOptions').hidden,true);
    assert.equal(node('upiAppChoices').children.length,0);
    assert.equal(requests.length,3);
    for(const request of requests) assert.deepEqual(request,['/api/upi/payment-status?orderId=SC-TEST','fixture']);
  });
}

test('active checkout finds delayed credit on next five-second search despite unchanged history',async t=>{
  const {store,dir}=fixture(t);
  await seed(store,dir);
  const topic=process.env.GMAIL_WATCH_TOPIC;
  process.env.GMAIL_WATCH_TOPIC='projects/test/topics/checkout';
  t.after(()=>{if(topic===undefined)delete process.env.GMAIL_WATCH_TOPIC;else process.env.GMAIL_WATCH_TOPIC=topic;});
  let now=Date.now(), searches=0;
  t.mock.method(Date,'now',()=>now);
  await store.patchToken({history_cursor:'123',last_sync_at:new Date(now).toISOString()});
  const message={id:'late-credit',payload:{mimeType:'text/plain',headers:[
    {name:'From',value:'alerts@hdfcbank.net'},
    {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=hdfcbank.net'}],
    body:{data:Buffer.from('Rs. 8.15 credited to test@upi. Order SC-E2E1 UTR: 123456789012 Transaction time: '+new Date(now).toISOString()).toString('base64url')}}};
  t.mock.method(globalThis,'fetch',async url=>{
    if(String(url).includes('/messages/'))return json(message);
    assert.ok(new URL(url).searchParams.get('q').includes('from:'));
    return json({messages:++searches>1?[{id:message.id}]:[]});
  });
  const poll=()=>syncBankEmailsFromGmail(store,dir,{poll:true});
  assert.equal((await poll()).synced,0);
  now+=4999;
  assert.equal((await poll()).deferred,true);
  now++;
  assert.equal((await poll()).synced,1);
  assert.equal((await store.getGmailToken()).history_cursor,'123');
  now+=5000;
  assert.equal((await poll()).synced,0);
  assert.equal(searches,3);
});

test('active Gmail checks respect provider retry-after and recover',async t=>{
  const {store,dir}=fixture(t);
  await seed(store,dir);
  let now=Date.now(),calls=0;
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async()=>++calls===1?
    Response.json({},{status:429,headers:{'Retry-After':'45'}}):json({}));
  const poll=()=>syncBankEmailsFromGmail(store,dir,{poll:true});
  assert.equal((await poll()).temporary,true);
  now+=44000;
  assert.equal((await poll()).deferred,true);
  assert.equal(calls,1);
  now+=1000;
  assert.equal((await poll()).connected,true);
  assert.equal(calls,2);
  assert.equal((await store.getGmailToken()).sync_failures,0);
});

test('checkout checks every five seconds in minute three and recovers after temporary errors',async()=>{
  const src=readFileSync(new URL('../script.js',import.meta.url),'utf8');
  const js=src.slice(src.indexOf('  const startPolling ='),src.indexOf('  startPolling();'))+'startPolling();';
  let now=120000,calls=0,tick,focus;
  const ctx={Date:{now:()=>now,parse:Date.parse},setInterval:f=>{tick=f},clearInterval(){},pollTimer:null,
    pollEvents:new AbortController(),AbortSignal,session:{paymentToken:'test'},expiresMs:900000,orderId:'test',
    document:{hidden:true,getElementById:()=>({textContent:'test'}),addEventListener(){}},
    window:{addEventListener(_,f){focus=f}},backdrop:{hidden:false},setStatus(){},
    fetch:async()=>{
      calls++;
      if(calls===2)throw Error('offline');
      if(calls===4)return Response.json({},{status:429,headers:{'Retry-After':'20'}});
      now+=1500;
      return json({status:'pending'});
    }};
  vm.runInNewContext(js,ctx);
  ctx.document.hidden=false;
  await tick();
  now=124999;await tick();assert.equal(calls,1);
  now=125000;await tick();assert.equal(calls,2);
  now=130000;await tick();assert.equal(calls,3);
  now=135000;await tick();assert.equal(calls,4);
  now=154999;await focus();assert.equal(calls,4);
  now=155000;await tick();assert.equal(calls,5);
});
