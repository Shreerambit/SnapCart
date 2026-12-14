import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {parseBankEmail} from '../lib/bank-email-parser.js';
import {bankRescanWindow,encryptSecret,syncBankEmailsFromGmail} from '../lib/gmail-oauth.js';
import {UpiStore} from '../lib/upi-store.js';
import {UpiVerifier,bankEvidenceProblem} from '../lib/upi-verifier.js';

const sender = 'bankalerts@kotak.bank.in';
const content = 'Rs.1.00 has been successfully credited to your Kotak Bank Account ending XX1234 on 11-12-26 from Fixture Payer under UPI Reference Number (RRN) 123456789012.';
const encoded = value => Buffer.from(value).toString('base64url');
function message(body=content, auth='mx.google.com; dmarc=pass header.from=kotak.bank.in') {
  return {id:'fixture-id',payload:{mimeType:'multipart/mixed',headers:[
    {name:'From',value:'Kotak Bank <'+sender+'>'},{name:'Authentication-Results',value:auth}],
    parts:[{mimeType:'multipart/alternative',parts:[{mimeType:'text/html; charset=UTF-8',body:{
      data:encoded('<p>'+body.replace('Rs.1.00','Rs.<b>1.00</b>').replace('successfully credited','successfully&nbsp;credited')+'</p>')
    }}]}, {mimeType:'application/octet-stream',filename:'attachment.bin',body:{data:encoded('Rs.500 credited')}}]}};
}
const parse = m => parseBankEmail(m,{trustedSenders:[sender]});
test('Kotak HTML credit yields exact paise, date and RRN without inventing order or time',()=>{
  for(const label of ['UPI Reference Number (RRN)','UPI Reference']){
    const result=parse(message(content.replace('UPI Reference Number (RRN)',label)));
    assert.equal(result.valid,true,result.reason);
    assert.equal(result.parsed.amountPaise,100);
    assert.equal(result.parsed.utr,'123456789012');
    assert.equal(result.parsed.txDate,'2026-12-11');
    assert.equal(result.parsed.txTimestamp,null);
    assert.equal(result.parsed.orderRef,'');
    assert.ok(!result.parsed.rawSnippet.includes('Fixture Payer'));
  }
  assert.equal(parse(message(content.replace('11-12-26','31-02-26'))).parsed.txDate,null);
});
test('untrusted sender, failed authentication, unrelated DMARC and debit are rejected',()=>{
  const wrong=message();wrong.payload.headers[0].value='untrusted@example.test';
  for(const m of [wrong,message(content,'mx.google.com; dmarc=fail header.from=kotak.bank.in'),
    message(content,'mx.google.com; dmarc=pass header.from=example.test'),message(content.replace('credited','debited'))]){
    assert.equal(parse(m).valid,false);
  }
});
test('date rescan reads saved senders, revisits skipped messages, deduplicates and preserves incremental cursor',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'kotak-rescan-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  process.env.TOKEN_ENCRYPTION_KEY='isolated-fixture-key';
  const store=new UpiStore({local:true,dataDir:dir,supabaseUrl:'',serviceRoleKey:''});
  await store.saveUpiConfig({trusted_senders:[sender]});
  const cursor={last_sync_at:'2026-12-12T00:00:00.000Z',page_token:'incremental-page',scan_until:1797120000};
  await store.saveGmailToken({...cursor,status:'connected',email:'fixture@example.test',expiry_date:Date.now()+600000,
    access_token_enc:encryptSecret('access',dir),refresh_token_enc:encryptSecret('refresh',dir)});
  const logs=[];
  t.mock.method(console,'info',(...args)=>logs.push(JSON.stringify(args)));
  t.mock.method(globalThis,'fetch',async value=>{
    const url=new URL(value);
    if(url.pathname.endsWith('/messages')){
      const {since,until}=bankRescanWindow('2026-12-11');
      assert.equal(until-since,86401);
      assert.equal(url.searchParams.get('q'),'after:'+since+' before:'+until+' {from:'+sender+'}');
      const next=url.searchParams.get('pageToken');
      assert.ok(next===null || next==='next');
      return Response.json(next ? {messages:[{id:'duplicate'},{id:'debit'}]} : {messages:[{id:'fixture-id'}],nextPageToken:'next'});
    }
    const id=url.pathname.split('/').pop();
    return Response.json({...message(id==='debit'?content.replace('credited','debited'):content),id});
  });
  const options={rescanDate:'2026-12-11'};
  const verifier=new UpiVerifier({store,dataDir:dir,syncFn:async()=>({connected:true})});
  const intents=await Promise.all(['SC-TESTA','SC-TESTB'].map(orderId=>verifier.createIntent({orderId,amountRupees:1})));
  const first=await syncBankEmailsFromGmail(store,dir,options);
  assert.equal(first.synced,1);assert.equal(first.diagnostics.parsed,1);
  const second=await syncBankEmailsFromGmail(store,dir,{...options,pageToken:first.nextPageToken});
  assert.deepEqual(second.diagnostics,{mode:'rescan',found:2,rejected:1,parsed:1,skipped:2,stored:0,reasons:{'Duplicate message or UTR':1,'Debit transaction ignored':1}});
  const third=await syncBankEmailsFromGmail(store,dir,options);
  assert.equal(third.diagnostics.reasons['Already stored message'],1);
  t.mock.method(store,'reprocessBankEmail',async (parsed,apply)=>{
    assert.equal(parsed.gmailMessageId,'fixture-id');
    return {status:apply?'updated':'would_update',fields:['receiving_account','parser_version']};
  });
  for (const mode of ['preview','apply']) {
    const result=await syncBankEmailsFromGmail(store,dir,{...options,reprocess:mode});
    assert.equal(result.diagnostics.reprocessed,1);
    assert.equal(result.diagnostics[mode==='apply'?'updated':'would_update'],1);
    assert.equal(result.diagnostics.fields.receiving_account,1);
    assert.equal(result.synced,0);
    assert.equal(result.nextPageToken,'next');
  }
  const token=await store.getGmailToken();
  for(const [k,v] of Object.entries(cursor)) assert.equal(token[k],v);
  assert.equal(token.status,'connected');
  assert.equal((await store.findBankEmailByUtr('123456789012')).tx_timestamp,null);
  for(const intent of intents) {
    const result=await verifier.checkAutoPayment({orderId:intent.order_id,paymentToken:intent.payment_token});
    assert.equal(result.ok,false);
    assert.equal((await store.getPayment(intent.order_id)).payment_status,'manual_review');
  }
  assert.doesNotMatch(logs.join(''),/123456789012|Fixture Payer|fixture-id|bankalerts@|XX1234/);
  assert.throws(()=>bankRescanWindow('2026-02-31'));
});

test('Supabase store writes a date-only Kotak credit into the migrated PostgreSQL schema',async t=>{
  const {PGlite}=await import('@electric-sql/pglite');
  const {readFileSync}=await import('node:fs');
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec('create table public.orders(order_id text primary key)');
  const schema=readFileSync(new URL('../sql/02_upi_tables.sql',import.meta.url),'utf8');
  await db.exec(schema.replace('create extension if not exists "pgcrypto";',''));
  await db.exec('alter table public.upi_bank_emails add column evidence_version integer default 1, add column payer_name text, add column tx_date date, add column gmail_received_at timestamptz, add column parser_version integer');
  const store=new UpiStore({supabaseUrl:'https://fixture.invalid',serviceRoleKey:'sb_secret_fixture'});
  t.mock.method(globalThis,'fetch',async (resource,opts)=>{
    assert.ok(resource.endsWith('/rest/v1/upi_bank_emails'));assert.equal(opts.method,'POST');
    const row=JSON.parse(opts.body);
    const keys=Object.keys(row);
    const result=await db.query('insert into public.upi_bank_emails ('+keys.join(',')+') values ('+
      keys.map((_,i)=>'$'+(i+1)).join(',')+') on conflict do nothing returning *', Object.values(row));
    return Response.json(result.rows);
  });
  const credit=parse(message()).parsed;
  const first=await store.saveBankEmail(credit);
  assert.equal(first.amount_paise,100);assert.equal(first.auth_passed,true);
  assert.equal(first.tx_timestamp,null);assert.equal(first.order_ref,'');
  assert.match(first.raw_snippet,/2026-12-11/);
  assert.equal(await store.saveBankEmail(credit),null);
  assert.equal((await db.query('select count(*)::int as n from public.upi_bank_emails')).rows[0].n,1);
});



test('sender changes and manual recent scans recover older credits across pages and restarts',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'kotak-recent-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const opts={local:true,dataDir:dir,supabaseUrl:'',serviceRoleKey:''};
  const store=new UpiStore(opts);
  process.env.TOKEN_ENCRYPTION_KEY='isolated-fixture-key';
  const watermark=new Date().toISOString();
  await store.saveGmailToken({status:'connected',refresh_token_enc:encryptSecret('refresh',dir),
    access_token_enc:encryptSecret('access',dir),expiry_date:Date.now()+600000,
    last_sync_at:watermark,page_token:'old-incremental',scan_until:42});
  let saved=await store.saveUpiConfig({trusted_senders:[sender]});
  assert.ok(saved.recent_bank_scan.id);
  const end=saved.recent_bank_scan.until;
  const mock=t.mock.method(globalThis,'fetch',async value=>{
    const url=new URL(value);
    if(url.pathname.endsWith('/messages')){
      const params=url.searchParams;
      assert.equal(params.get('q'),'after:'+(end-172801)+' before:'+end+' {from:'+sender+'}');
      assert.equal(params.get('maxResults'),'5');
      assert.notEqual(params.get('pageToken'),'old-incremental');
      return Response.json(params.has('pageToken') ? {messages:[{id:'debit'}]} :
        {messages:[{id:'fixture-id'}],nextPageToken:'older'});
    }
    const id=url.pathname.split('/').pop();
    return Response.json({...message(id==='debit'?content.replace('credited','debited'):content),id});
  });
  const first=await syncBankEmailsFromGmail(store,dir);
  assert.equal(first.synced,1);assert.equal(first.more,true);assert.equal(first.diagnostics.mode,'recent');
  await store.startRecentScan(); // Repeated clicks preserve pagination.
  saved=await store.saveUpiConfig({trusted_senders:[sender.toUpperCase(),sender]});
  assert.equal(saved.recent_bank_scan.page,'older');
  const nextStore=new UpiStore(opts);
  const second=await syncBankEmailsFromGmail(nextStore,dir,{recentOnly:true});
  assert.equal(second.diagnostics.rejected,1);assert.equal(second.more,false);
  assert.equal((await nextStore.getUpiConfig()).recent_bank_scan,null);
  const done=await syncBankEmailsFromGmail(nextStore,dir,{recentOnly:true});assert.equal(done.complete,true);
  assert.equal(mock.mock.callCount(),4);
  const row=await nextStore.getGmailToken();
  assert.equal(row.last_sync_at,watermark);assert.equal(row.page_token,'old-incremental');assert.equal(row.scan_until,42);
  await nextStore.startRecentScan();
  const newer=(await nextStore.getUpiConfig()).recent_bank_scan;
  await nextStore.saveUpiConfig({trusted_senders:[sender,'extra@example.test']});
  await nextStore.advanceRecentScan(newer,null);
  assert.notEqual((await nextStore.getUpiConfig()).recent_bank_scan.id,newer.id);
});



test('Kotak account ending identifies the receiver independently of the QR VPA', () => {
  const parsed = parse(message(content.replace('XX1234', 'XXXX6716'))).parsed;
  assert.equal(parsed.receivingAccount, 'kotak-account-ending:6716');
  const payment = {merchant_upi_id:'fixture@ibl', merchant_bank_name:'Kotak Mahindra Bank', merchant_account_last4:'6716'};
  const email = {receiving_account:parsed.receivingAccount, sender_email:sender, bank_name:parsed.bankName,
    auth_passed:true, evidence_version:2, parser_version:3, tx_type:'CREDIT', tx_timestamp:'2026-12-11T10:00:00Z'};
  assert.equal(bankEvidenceProblem(payment,email),'');
  for (const change of [{sender_email:'other@example.test'}, {bank_name:'Other'}, {auth_passed:false},
    {tx_timestamp:null}, {receiving_account:'fixture@ibl'}, {receiving_account:'kotak-account-ending:9999'}, {tx_type:'DEBIT'}, {receiving_account:'6716'}]) {
    assert.ok(bankEvidenceProblem(payment,{...email,...change}));
  }
  assert.ok(bankEvidenceProblem({...payment,merchant_account_last4:'9999'},email));
});

test('Kotak references must be unambiguous and payer text cannot bind an order', () => {
  const credit = message(content.replace('Fixture Payer','SC-ORDER1234'));
  credit.internalDate = String(Date.now());
  assert.equal(parse(credit).parsed.orderRef,'');
  assert.equal(parse(credit).parsed.txTimestamp,null);
  for (const body of [content + ' RRN: 112233445566',
    content.replace('123456789012','1234567890123'),content.replace('123456789012','ABCDEFGHIJKL')]) {
    assert.equal(parse(message(body)).valid,false);
  }
  assert.equal(parse(message(content.replace('Reference Number (RRN)','Transaction Ref No.'))).parsed.utr,'123456789012');
});

test('customer UTR identifies a credit for review, including after expiry, without granting ownership',async t => {
  const dir=mkdtempSync(path.join(os.tmpdir(),'kotak-review-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new UpiStore({local:true,dataDir:dir,supabaseUrl:'',serviceRoleKey:''});
  const verifier=new UpiVerifier({store,dataDir:dir});
  await store.saveUpiConfig({merchant_bank_name:'Kotak Mahindra Bank',merchant_account_last4:'1234'});
  const p=await verifier.createIntent({orderId:'SC-ORDER1234',amountRupees:1});
  const parsed=parse(message()).parsed;
  await store.saveBankEmail(parsed);
  const claim={orderId:p.order_id,paymentToken:p.payment_token,utr:parsed.utr};
  assert.equal((await verifier.submitCustomerReference({...claim,paymentToken:'incorrect'})).code,'INVALID_TOKEN');
  assert.equal((await verifier.submitCustomerReference({...claim,utr:'000000000000'})).code,'WAITING_FOR_CREDIT');
  const different=await verifier.createIntent({orderId:'SC-DIFFERENT',amountRupees:2});
  assert.equal((await verifier.submitCustomerReference({...claim,orderId:different.order_id,paymentToken:different.payment_token})).status,'invalid_reference');
  await store.updatePaymentFields(p.order_id,{expires_at:new Date(0).toISOString()});
  for(let i=0;i<2;i++) assert.equal((await verifier.submitCustomerReference(claim)).status,'manual_review');
  assert.equal((await verifier.checkAutoPayment(claim)).status,'manual_review');
  assert.equal((await store.getPayment(p.order_id)).utr,parsed.utr);
  await store.updatePaymentFields(different.order_id,{payment_status:'verified',utr:parsed.utr});
  assert.equal((await verifier.submitCustomerReference(claim)).status,'invalid_reference');
});

test('Kotak multipart alternatives agree on account, leading-zero UTR and date; receipt time is separate',()=>{
  const body=content.replace('XX1234','XX6716').replace('11-12-26','11/12/2026')
    .replace('Rs.1.00','INR 1,200.50').replace('UPI Reference Number (RRN) 123456789012','UTR: 001234567890');
  const m=message(body);
  m.internalDate='1797033600000';
  m.payload.parts[0].parts.push({mimeType:'text/plain',body:{data:encoded(body)}});
  const {parsed}=parse(m);
  assert.equal(parsed.utr,'001234567890');
  assert.equal(parsed.amountPaise,120050);
  assert.equal(parsed.receivingAccount,'kotak-account-ending:6716');
  assert.equal(parsed.txDate,'2026-12-11');
  assert.equal(parsed.txTimestamp,null);
  assert.equal(parsed.gmailReceivedAt,new Date(Number(m.internalDate)).toISOString());
  assert.equal(parsed.payerName,'Fixture Payer');
});

test('invalid incremental token retries the same fixed range and keeps Gmail connected',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'kotak-cursor-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  process.env.TOKEN_ENCRYPTION_KEY='isolated-fixture-key';
  const store=new UpiStore({local:true,dataDir:dir,supabaseUrl:'',serviceRoleKey:''});
  await store.saveUpiConfig({trusted_senders:[sender]});
  await store.advanceRecentScan((await store.getUpiConfig()).recent_bank_scan,null);
  const until=1797120000;
  await store.saveGmailToken({status:'connected',scan_until:until,page_token:'stale',
    last_sync_at:new Date((until-120)*1000).toISOString(),refresh_token_enc:encryptSecret('refresh',dir),
    access_token_enc:encryptSecret('access',dir),expiry_date:Date.now()+600000});
  t.mock.method(globalThis,'fetch',async url=>{
    const params=new URL(url).searchParams;
    assert.ok(params.get('q').includes('before:'+until));
    return params.get('pageToken') ? Response.json({},{status:400}) : Response.json({});
  });
  const failed=await syncBankEmailsFromGmail(store,dir);
  assert.equal(failed.connected,true);assert.equal(failed.temporary,true);
  const row=await store.getGmailToken();
  assert.equal(row.page_token,'');assert.equal(row.scan_until,until);
  await store.patchToken({next_sync_at:null});
  assert.equal((await syncBankEmailsFromGmail(store,dir)).more,false);
  assert.equal((await store.getGmailToken()).last_sync_at,new Date(until*1000).toISOString());
});

test('stored Kotak credit can settle an exact merchant reference without an order ID or bank clock time',async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'kotak-reference-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new UpiStore({local:true,dataDir:dir,supabaseUrl:'',serviceRoleKey:''});
  await store.saveUpiConfig({merchant_bank_name:'Kotak Mahindra Bank',merchant_account_last4:'1234'});
  const verifier=new UpiVerifier({store,dataDir:dir,syncFn:async()=>assert.fail('stored evidence should suffice')});
  const intent=await verifier.createIntent({orderId:'SC-FIXTURE',amountRupees:1});
  const now=Date.now();
  const day=new Date(now+19800000).toISOString().slice(0,10).split('-').reverse().join('-');
  const text=content.replace('11-12-26',day)+'\nMerchant Transaction Reference: '+intent.intent_reference;
  const m=message();
  m.payload={headers:m.payload.headers,mimeType:'text/plain',body:{data:encoded(text)}};
  m.internalDate=String(now);
  const parsed=parse(m).parsed;
  assert.equal(parsed.orderRef,intent.intent_reference);
  assert.equal(parsed.txTimestamp,null);
  await store.saveBankEmail(parsed);
  assert.equal((await verifier.checkAutoPayment({orderId:intent.order_id,paymentToken:intent.payment_token})).status,'verified');
  assert.equal((await store.getPayment(intent.order_id)).tx_timestamp,null);
});
