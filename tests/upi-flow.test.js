import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {UpiStore} from '../lib/upi-store.js';
import {createUpiContext,handleUpiApiRequest} from '../lib/upi-router.js';
import {encryptSecret} from '../lib/gmail-oauth.js';
import {parseAmountPaise} from '../lib/bank-email-parser.js';

for (const background of [false,true]) test(background ? 'scheduled worker settles a stored order after the browser closes' : 'manual sync and checkout polling share bank evidence across cold starts',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'upi-flow-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  process.env.TOKEN_ENCRYPTION_KEY='isolated';
  process.env.ADMIN_API_SECRET='fixture-admin';
  const options={dataDir:dir,local:true,supabaseUrl:'',serviceRoleKey:''};
  function context(){return createUpiContext({dataDir:dir,store:new UpiStore(options)});}
  async function route(ctx,method,pathname,headers={}){
    const url=new URL('http://localhost'+pathname);
    let status,body;
    const res={writeHead(s){status=s},end(data){body=JSON.parse(data)}};
    await handleUpiApiRequest({method,headers},res,url.pathname,url,ctx);
    assert.equal(status,200);
    return body;
  }
  const ctx=context();
  await ctx.store.saveGmailToken({email:'fixture@example.test',status:'connected',
    access_token_enc:encryptSecret('access',dir),refresh_token_enc:encryptSecret('refresh',dir),expiry_date:Date.now()+600000});
  const intent=await ctx.verifier.createIntent({orderId:'SC-E2E1',amountRupees:1});
  const body='Rs. 1.00 credited to '+intent.merchant_upi_id+'. Order SC-E2E1 UTR: 123456789012 Transaction time: '+new Date().toISOString();
  const message={id:'fixture-message',payload:{mimeType:'text/plain',headers:[
    {name:'From',value:'alerts@hdfcbank.net'},
    {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=hdfcbank.net'}],
    body:{data:Buffer.from(body).toString('base64url')}}};
  let delivered=false, rateLimited=false;
  t.mock.method(globalThis,'fetch',async url=>rateLimited ? Response.json({}, {status:429}) : Response.json(String(url).includes('/messages/')?message:{messages:delivered?[{id:message.id}]:[]}));
  const admin={'x-admin-secret':'fixture-admin'};
  assert.equal((await route(ctx,'POST','/api/gmail/sync',admin)).synced,0);
  delivered=true;
  await ctx.store.patchToken({next_sync_at:null});
  const poll='/api/upi/payment-status?orderId=SC-E2E1';
  rateLimited=true;
  const before=await ctx.store.getGmailToken();
  const pending=await route(context(),'GET',poll,{'x-payment-token':intent.payment_token});
  assert.equal(pending.status,'temporary_issue');
  const status=await route(context(),'GET','/api/gmail/status',admin);
  assert.equal(status.connected,true);
  assert.equal(status.lastError,'Gmail HTTP 429');
  assert.equal((await ctx.store.getGmailToken()).refresh_token_enc,before.refresh_token_enc);
  rateLimited=false;
  await ctx.store.patchToken({next_sync_at:null});
  if (background) {
    const worker=context();
    worker.store._sbFetch=async path=>{
      assert.equal(path,'rpc/upi_claim_retries');
      return [await worker.store.getPayment('SC-E2E1')];
    };
    process.env.CRON_SECRET='fixture-only';
    const outcome=await route(worker,'GET','/api/upi/reconcile',{authorization:'Bearer fixture-only'});
    assert.equal(outcome.statuses.verified,1);
  }
  const verified=await route(context(),'GET',poll,{'x-payment-token':intent.payment_token});
  assert.equal(verified.status,'verified');
  assert.equal((await route(context(),'GET',poll,{'x-payment-token':intent.payment_token})).status,'verified');
  await ctx.store.patchToken({next_sync_at:null});
  assert.equal((await route(ctx,'POST','/api/gmail/sync',admin)).synced,0);
  const overview=await route(context(),'GET','/api/admin/upi/overview',admin);
  assert.equal(overview.gmail.connected,true);
  assert.equal(overview.gmail.detected,1);
  assert.equal(overview.payments[0].payment_status,'verified');
  assert.equal(overview.payments[0].payment_token,undefined);
  assert.ok(!JSON.stringify(overview).includes('refresh_token_enc'));
});
test('amount parser reads the credit amount independently of displayed account balance',()=>{
  assert.equal(parseAmountPaise('Balance Rs. 100. INR 1200.50 credited to payee.'),120050);
  assert.equal(parseAmountPaise('INR 1 credited. INR 100 credited.'),null);
});
