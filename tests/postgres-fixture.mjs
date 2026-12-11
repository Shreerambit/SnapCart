import {PGlite} from '@electric-sql/pglite';
import {readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const db=new PGlite();
await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
create schema auth; create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql as 'select null::uuid';
create function auth.jwt() returns jsonb language sql as 'select jsonb_build_object()';`);
const root=new URL('../sql/',import.meta.url);
for(const f of readdirSync(root).sort()){
  const sql=readFileSync(new URL(f,root),'utf8').replaceAll('create extension if not exists "pgcrypto";','');
  try{await db.exec(sql);console.log('Applied',f);}catch(e){console.error(f,e.message);process.exit(1);}
}
const val=async(sql,params=[])=>Object.values((await db.query(sql,params)).rows[0])[0];
await db.exec("grant all on public.orders to service_role;set role service_role");
const lease="select public.upi_gmail_lease($1,$2)";
const a='00000000-0000-4000-8000-000000000001', b='00000000-0000-4000-8000-000000000002';
assert.equal(await val(lease,[a,true]),true);assert.equal(await val(lease,[b,true]),false);assert.equal(await val(lease,[b,false]),false);assert.equal(await val(lease,[a,false]),true);
assert.equal(await val("select public.upi_allow_request('fixture',1)"),true);assert.equal(await val("select public.upi_allow_request('fixture',1)"),false);
await db.exec(`insert into public.orders(order_id,customer_name,phone,total,payment_method,order_status) values('SC-TEST','fixture','fixture',1,'UPI','pending_payment');
insert into public.upi_payments(order_id,payment_token,expected_amount_paise,merchant_upi_id,expires_at) values('SC-TEST','test',100,'merchant@upi',now()+interval '15 minutes');`);
assert.equal(await val('select count(*)::int from public.upi_claim_retries()'),1);
assert.equal(await val('select count(*)::int from public.upi_claim_retries()'),0);
const tx=await val("select now()::text");
const rpc="select public.verify_upi_payment_atomic('SC-TEST','123456789012',100,'m','bank',$1,'gmail_api','fixture')";
assert.equal((await val(rpc,[tx])).code,'INSUFFICIENT_EVIDENCE');
await db.query("insert into public.upi_bank_emails(gmail_message_id,sender_email,utr,amount_paise,tx_type,tx_timestamp,receiving_account,order_ref,auth_passed,evidence_version) values('m','bank','123456789012',100,'CREDIT',$1,'merchant@upi','SC-TEST',true,2)",[tx]);
assert.equal((await val(rpc,[tx])).ok,true);
assert.equal((await val(rpc,[tx])).code,'ALREADY_VERIFIED');
assert.equal(await val("select payment_status from public.orders where order_id='SC-TEST'"),'paid');
assert.equal(await val('select count(*)::int from public.upi_verification_attempts'),1);
await db.exec('reset role;set role authenticated');
await assert.rejects(val(rpc,[tx]),/permission denied/);
await assert.rejects(val('select * from public.upi_gmail_tokens'),/permission denied/);
await db.close();
console.log('PostgreSQL lease, rate limit, retry claim, evidence, atomic order update, audit, replay and privileges passed');
