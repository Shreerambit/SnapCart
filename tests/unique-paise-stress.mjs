import {UpiStore} from '../lib/upi-store.js';
import {handleUpiApiRequest} from '../lib/upi-router.js';
import assert from 'node:assert/strict';

export async function stressReservations(query) {
  const rows = async (sql, args = []) => (await query(sql,args)).rows;
  const first = async (sql,args) => (await rows(sql,args))[0];
  await query("update public.upi_config set unique_amounts=true,min_discount_paise=1,max_discount_paise=99,merchant_bank_name='Kotak Mahindra Bank',merchant_account_last4='6716' where id='main'");
  const insertOrder = "insert into public.orders(order_id,customer_name,phone,total,payment_method,order_status) values ($1,'fixture','fixture',$2,'UPI','pending_payment') on conflict(order_id) do nothing";
  const reserve = async (n, price = '733.00') => {
    const id = 'RACE-'+n;
    await query(insertOrder,[id,price]);
    return first("select order_id,expected_amount_paise,intent_reference from public.upi_allocate_intent($1,$2,$3)",
      [id,'fixture-'+n,'SP'+n.toString(16).toUpperCase().padStart(32,'0')]);
  };
  const timings = [];
  const start = performance.now();
  const attempts = await Promise.allSettled(Array.from({length:100},async (_,n) => {
    const t = performance.now();
    try { return await reserve(n); } finally { timings.push(performance.now()-t); }
  }));
  const allocated = attempts.filter(x=>x.status==='fulfilled').map(x=>x.value);
  const errors = attempts.filter(x=>x.status==='rejected');
  assert.equal(allocated.length,99,errors[0]?.reason?.message);
  assert.deepEqual(errors.map(x=>x.reason.code),['P0011']);
  assert.deepEqual(allocated.map(x=>x.expected_amount_paise).sort((a,b)=>a-b),
    Array.from({length:99},(_,i)=>73301+i));
  timings.sort((a,b)=>a-b);
  console.log('100 concurrent checkout attempts', {batchMs:Math.round(performance.now()-start),
    p50Ms:Math.round(timings[49]),p95Ms:Math.round(timings[94]),allocated:99,exhausted:1});
  const target=allocated[0];
  const replays=await Promise.all(Array.from({length:10},()=>reserve(Number(target.order_id.slice(5)))));
  assert.ok(replays.every(r=>r.expected_amount_paise===target.expected_amount_paise));
  assert.equal((await first("select count(*)::int as n from public.orders where order_id=$1",[target.order_id])).n,1);
  assert.equal((await reserve(100,'733.01')).expected_amount_paise,73400);
  await query("update public.upi_config set minimum_payable_paise=200 where id='main'");
  await query("update public.upi_config set min_discount_paise=25,max_discount_paise=25 where id='main'");
  assert.equal((await reserve(101,'2.00')).expected_amount_paise,225);
  assert.equal((await reserve(104,'499.00')).expected_amount_paise,49925);
  await assert.rejects(reserve(102,'2.00'),e=>e.code==='P0011');
  await assert.rejects(reserve(103,'1.99'),e=>e.code==='P0013');
  await query("update public.upi_config set minimum_payable_paise=100 where id='main'");

  const amount=target.expected_amount_paise;
  const insertCredit="insert into public.upi_bank_emails(gmail_message_id,sender_email,utr,amount_paise,tx_type,tx_date,gmail_received_at,receiving_account,bank_name,auth_passed,evidence_version,parser_version,order_ref) values ('race-credit','bankalerts@kotak.bank.in','100000000001',$1,'CREDIT',(now() at time zone 'Asia/Kolkata')::date,now(),'kotak-account-ending:6716','Kotak Mahindra Bank',true,2,3,'') on conflict do nothing returning gmail_message_id";
  const imports=await Promise.all(Array.from({length:12},()=>rows(insertCredit,[amount])));
  assert.equal(imports.flat().length,1);
  const assess = "select public.upi_assess_candidates($1) as assessment";
  const uncorrelated=(await first(assess,[target.order_id])).assessment;
  assert.equal(uncorrelated.email,null);
  assert.match(uncorrelated.reason,/independent order association/);
  const settle = "select public.verify_upi_payment_atomic($1,'100000000001',$2,'race-credit','Kotak',null,'gmail_api','fixture') as result";
  assert.equal((await first(settle,[target.order_id,amount])).result.code,'INSUFFICIENT_EVIDENCE');
  await query("update public.upi_config set auto_verify_reserved_amount=true,trusted_senders='[\"bankalerts@kotak.bank.in\"]' where id='main'");
  assert.equal((await first(assess,[target.order_id])).assessment.amount_policy,true);
  assert.equal((await first(assess,[target.order_id])).assessment.email.gmail_message_id,'race-credit');
  const beforeSettle=performance.now();
  const verified=await Promise.all(Array.from({length:12},()=>first(settle,[target.order_id,amount])));
  const codes=verified.map(x=>x.result.code);
  assert.equal(codes.filter(c=>c==='VERIFIED').length,1);
  assert.equal(codes.filter(c=>c==='ALREADY_VERIFIED').length,11);
  assert.equal((await first("select payment_status,total from public.orders where order_id=$1",[target.order_id])).payment_status,'paid');
  assert.equal((await first("select count(*)::int as n from public.upi_payments where utr='100000000001' and payment_status='verified'")).n,1);
  // Save through the authenticated admin route, using the fixture DB in place of PostgREST.
  const configStore = () => {
    const store = new UpiStore({supabaseUrl:'https://fixture.invalid',serviceRoleKey:'fixture'});
    store._sbFetch = async (path,opts={}) => {
      assert.ok(path.startsWith('upi_config?id=eq.main'));
      if (opts.method==='PATCH') {
        const fields=JSON.parse(opts.body);
        await query("update public.upi_config set auto_verify_reserved_amount=$1,trusted_senders=$2::jsonb where id='main'",
          [fields.auto_verify_reserved_amount,JSON.stringify(fields.trusted_senders)]);
      }
      return rows("select * from public.upi_config where id='main'");
    };
    return store;
  };
  const previousSecret=process.env.ADMIN_API_SECRET;
  process.env.ADMIN_API_SECRET='isolated-fixture-admin';
  try {
    const path='/api/admin/upi/config';
    const setMode=async enabled=>{
      const req={method:'POST',headers:{'x-admin-secret':'isolated-fixture-admin'},body:{
        auto_verify_reserved_amount:enabled,trusted_senders:['bankalerts@kotak.bank.in',' BANKALERTS@KOTAK.BANK.IN ']}};
      const res={writeHead(code){assert.equal(code,200)},end(data){assert.equal(JSON.parse(data).ok,true)}};
      await handleUpiApiRequest(req,res,path,new URL(path,'https://fixture.invalid'),{store:configStore()});
      const reloaded=await configStore().getUpiConfig();
      assert.equal(reloaded.auto_verify_reserved_amount,enabled);
      assert.deepEqual(reloaded.trusted_senders,['bankalerts@kotak.bank.in']);
    };
    await query("update public.upi_config set min_discount_paise=15,max_discount_paise=15 where id='main'");
    const session=await reserve(106,'8.00');
    assert.equal(session.expected_amount_paise,815);
    await query(insertCredit.replaceAll('race-credit','815-credit').replaceAll('100000000001','100000000003'),[815]);
    const settle815=settle.replaceAll('race-credit','815-credit').replaceAll('100000000001','100000000003');
    await setMode(false);
    assert.match((await first(assess,[session.order_id])).assessment.reason,/UNBOUND_CREDIT/);
    assert.equal((await first(settle815,[session.order_id,815])).result.code,'INSUFFICIENT_EVIDENCE');
    await setMode(true);
    const match=(await first(assess,[session.order_id])).assessment;
    assert.equal(match.reason,null);
    assert.equal(match.amount_policy,true);
    assert.equal((await first(settle815,[session.order_id,815])).result.code,'VERIFIED');
    assert.equal((await first(settle815,[session.order_id,815])).result.code,'ALREADY_VERIFIED');
    assert.equal((await first("select payment_status from orders where order_id=$1",[session.order_id])).payment_status,'paid');
    console.log('Admin save/reload, sender normalization and INR 8.15 settlement passed');
  } finally {
    if(previousSecret===undefined) delete process.env.ADMIN_API_SECRET;
    else process.env.ADMIN_API_SECRET=previousSecret;
  }
  await query("update public.upi_config set min_discount_paise=25,max_discount_paise=25 where id='main'");
  const small = await reserve(105,'7.56');
  assert.equal(small.expected_amount_paise,781);
  const smallInsert = insertCredit.replaceAll('race-credit','small-credit').replaceAll('100000000001','100000000002');
  await query(smallInsert,[781]);
  const smallSettle = settle.replaceAll('race-credit','small-credit').replaceAll('100000000001','100000000002');
  await query("update public.upi_bank_emails set gmail_received_at=now()-interval '1 day' where gmail_message_id='small-credit'");
  assert.equal((await first(smallSettle,[small.order_id,781])).result.code,'INSUFFICIENT_EVIDENCE');
  await query("update public.upi_bank_emails set gmail_received_at=now() where gmail_message_id='small-credit'");
  assert.equal((await first(smallSettle,[small.order_id,781])).result.code,'VERIFIED');
  console.log('12 concurrent imports and settlements',{imported:1,verified:1,idempotentReplays:11,settlementBatchMs:Math.round(performance.now()-beforeSettle)});
}
