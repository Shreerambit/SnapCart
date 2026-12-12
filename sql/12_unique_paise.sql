begin;
alter table public.upi_gmail_tokens add column if not exists history_cursor text, add column if not exists scan_history_cursor text;
alter table public.upi_config add column if not exists unique_amounts boolean not null default false,
  add column if not exists reservation_hours integer not null default 48 check(reservation_hours between 24 and 720),
  add column if not exists max_discount_paise integer not null default 99 check(max_discount_paise between 1 and 99);
alter table public.upi_payments add column if not exists base_amount_paise integer,
  add column if not exists reserved_until timestamptz, add column if not exists intent_reference text unique;
create index if not exists upi_payment_reserved_amount on public.upi_payments(expected_amount_paise,reserved_until);
create index if not exists upi_credit_amount_time on public.upi_bank_emails(amount_paise,gmail_received_at);

-- This upgrade also supplies migration 11 on installations currently at 10.
-- Change defaults once. Replaying the migration preserves subsequent admin choices.
do $$ begin
  if not exists(select 1 from information_schema.columns where table_schema='public'
      and table_name='upi_config' and column_name='min_discount_paise') then
    alter table public.upi_config add column min_discount_paise integer not null default 1
      check(min_discount_paise between 1 and max_discount_paise);
    update public.upi_config set unique_amounts=true,reservation_hours=24 where id='main';
  end if;
end $$;
alter table public.upi_config alter column unique_amounts set default true,
  alter column reservation_hours set default 24,
  add column if not exists session_minutes integer not null default 15 check(session_minutes between 1 and 60),
  add column if not exists reconciliation_hours integer not null default 24 check(reconciliation_hours between 1 and 720),
  add column if not exists minimum_payable_paise integer not null default 100 check(minimum_payable_paise>=1);
alter table public.upi_payments add column if not exists reconcile_until timestamptz;
alter table public.orders add column if not exists upi_discount_paise integer not null default 0 check(upi_discount_paise>=0);
create index if not exists upi_reservation_lookup on public.upi_payments
  (merchant_bank_name,merchant_account_last4,expected_amount_paise,created_at);

create or replace function public.upi_allocate_intent(p_order text,p_token text,p_reference text)
returns public.upi_payments language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  cfg public.upi_config%rowtype;
  ord public.orders%rowtype;
  result public.upi_payments%rowtype;
  base integer;
  payable integer;
  deadline timestamptz;
  max_offset integer;
begin
  -- All issuers serialize on the same configuration row, including exact-price checkouts.
  select * into strict cfg from public.upi_config where id='main' for update;
  select * into strict ord from public.orders where order_id=p_order for update;
  select * into result from public.upi_payments where order_id=p_order;
  if found then return result; end if;
  if ord.payment_method is distinct from 'UPI' or ord.order_status is distinct from 'pending_payment'
     or p_reference !~ '^SP[A-F0-9]{32}$' then raise exception 'Invalid payment intent'; end if;
  base := round(ord.total*100);
  if base < cfg.minimum_payable_paise then raise exception 'Below minimum UPI amount' using errcode='P0013'; end if;
  deadline := clock_timestamp()+make_interval(mins=>cfg.session_minutes);
  max_offset := least(cfg.max_discount_paise,base-cfg.minimum_payable_paise);
  if not cfg.unique_amounts or max_offset<cfg.min_discount_paise then max_offset:=0; end if;
  select base-offset_paise into payable from generate_series(
      case when max_offset>0 then cfg.min_discount_paise else 0 end,max_offset) offset_paise
  where not exists(select 1 from public.upi_payments p where p.expected_amount_paise=base-offset_paise and
    (p.reserved_until>now() or (cfg.unique_amounts and
      p.expires_at+make_interval(hours=>cfg.reservation_hours)>now())))
  order by random() limit 1;
  if payable is null then raise exception 'No payable amount available' using errcode='P0011'; end if;
  insert into public.upi_payments(order_id,payment_token,intent_reference,expected_amount_paise,base_amount_paise,
    reserved_until,reconcile_until,merchant_upi_id,merchant_bank_name,merchant_account_last4,customer_phone,expires_at)
  values(p_order,p_token,p_reference,payable,base,
    case when cfg.unique_amounts then deadline+make_interval(hours=>cfg.reservation_hours) end,
    deadline+make_interval(hours=>cfg.reconciliation_hours),cfg.merchant_upi_id,cfg.merchant_bank_name,cfg.merchant_account_last4,ord.phone,deadline)
  returning * into result;
  if payable<>base then update public.orders set upi_discount_paise=base-payable,total=payable/100.0,
    discount_amount=coalesce(discount_amount,0)+(base-payable)/100.0 where order_id=p_order; end if;
  return result;
end $$;
revoke all on function public.upi_allocate_intent(text,text,text) from public,anon,authenticated;
grant select, update(stock) on public.products to service_role;
grant execute on function public.upi_allocate_intent(text,text,text) to service_role;

-- Revisit expired sessions during their reconciliation period.
create or replace function public.upi_claim_retries()
returns setof public.upi_payments language sql security invoker set search_path='' as $$
  update public.upi_payments p set retry_at=now()+interval '1 minute'
  where p.id in (select id from public.upi_payments where retry_at<=now()
    and payment_status in ('pending','checking','awaiting_confirmation','manual_review','expired')
    and coalesce(reconcile_until,reserved_until,expires_at+interval '48 hours')>=now()
    order by retry_at for update skip locked limit 10)
  returning p.*
$$;

-- Prefer independently referenced exact-amount credits. Unlabelled candidates go to review.
create or replace function public.upi_credit_candidates(target_order text)
returns setof public.upi_bank_emails language sql stable security invoker set search_path=public,pg_temp as $$
  select e.* from public.upi_payments p join public.upi_bank_emails e on e.amount_paise=p.expected_amount_paise
  where p.order_id=target_order and e.auth_passed and e.evidence_version=2 and e.tx_type='CREDIT'
    and (e.order_ref in (p.intent_reference,p.order_id) or
         (coalesce(e.order_ref,'')='' and coalesce(e.tx_timestamp,e.gmail_received_at) between p.created_at and coalesce(p.reconcile_until,p.reserved_until,p.expires_at+interval '48 hours')
          and (lower(e.receiving_account)=lower(p.merchant_upi_id) or
            (e.bank_name=p.merchant_bank_name and e.sender_email='bankalerts@kotak.bank.in'
             and e.receiving_account='kotak-account-ending:'||p.merchant_account_last4))))
    and not exists(select 1 from public.upi_payments paid where paid.payment_status in ('verified','manual_verified')
       and (paid.utr=e.utr or paid.gmail_message_id=e.gmail_message_id))
    and not exists(select 1 from public.upi_email_rejections r where r.gmail_message_id=e.gmail_message_id and r.parser_version>=e.parser_version)
  order by (coalesce(e.order_ref,'')<>'') desc,e.gmail_message_id limit 2
$$;
revoke all on function public.upi_credit_candidates(text) from public,anon,authenticated;
grant execute on function public.upi_credit_candidates(text) to service_role;

create or replace function public.verify_upi_payment_atomic(
  p_order_id text,
  p_utr text,
  p_received_paise integer,
  p_gmail_message_id text,
  p_bank_tx_ref text,
  p_tx_timestamp timestamptz,
  p_method text default 'gmail_api',
  p_actor text default 'system'
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_payment public.upi_payments%rowtype;
  v_norm_utr text := upper(trim(p_utr));
  v_existing_order text;
  purchased jsonb;
  item record;
begin
  -- Lock the target payment row
  select * into v_payment
  from public.upi_payments
  where order_id = p_order_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'ORDER_NOT_FOUND');
  end if;

  -- Idempotent return if already verified with the same UTR
  if v_payment.payment_status in ('verified', 'manual_verified') then
    if upper(trim(coalesce(v_payment.utr, ''))) = v_norm_utr then
      return jsonb_build_object('ok', true, 'code', 'ALREADY_VERIFIED', 'status', v_payment.payment_status);
    else
      return jsonb_build_object('ok', false, 'code', 'ORDER_ALREADY_PAID');
    end if;
  end if;

  if v_payment.expires_at < now() and p_method = 'gmail_api' then
    update public.upi_payments
      set payment_status = 'expired',
          verification_failure_reason = 'Payment window expired',
          updated_at = now()
      where id = v_payment.id;
    return jsonb_build_object('ok', false, 'code', 'EXPIRED');
  end if;

  -- Serialize settlement with evidence repairs, then validate the locked version.
  perform 1 from public.upi_bank_emails where gmail_message_id=p_gmail_message_id for share;
  if p_method is null or p_method not in ('manual_admin','gmail_api') or p_received_paise is null or
     v_norm_utr is null or v_norm_utr !~ '^[A-Z0-9]{10,24}$' or not exists (
       select 1 from public.upi_bank_emails e where gmail_message_id=p_gmail_message_id
       and not exists (select 1 from public.upi_email_rejections r where r.gmail_message_id=e.gmail_message_id and r.parser_version >= e.parser_version)
       and upper(trim(e.utr))=v_norm_utr and e.amount_paise=p_received_paise and e.auth_passed and e.evidence_version=2 and e.parser_version=3
       and e.tx_type='CREDIT' and (
         (e.sender_email <> 'bankalerts@kotak.bank.in' and position('@' in v_payment.merchant_upi_id)>0 and lower(trim(e.receiving_account))=lower(trim(v_payment.merchant_upi_id)))
         or (e.sender_email='bankalerts@kotak.bank.in' and e.bank_name='Kotak Mahindra Bank'
             and lower(trim(v_payment.merchant_bank_name))='kotak mahindra bank'
             and v_payment.merchant_account_last4 ~ '^[0-9]{4}$'
             and e.receiving_account='kotak-account-ending:' || v_payment.merchant_account_last4)
       )
       and e.tx_timestamp is not distinct from p_tx_timestamp and (
         e.tx_timestamp between v_payment.created_at and v_payment.expires_at or
         (e.tx_timestamp is null and e.sender_email='bankalerts@kotak.bank.in' and e.order_ref=v_payment.intent_reference
          and e.gmail_received_at between v_payment.created_at and v_payment.expires_at
          and e.tx_date=(e.gmail_received_at at time zone 'Asia/Kolkata')::date
          and e.tx_date=(v_payment.created_at at time zone 'Asia/Kolkata')::date)
       )
       and (e.order_ref=v_payment.intent_reference or upper(e.order_ref)=upper(p_order_id) or (p_method='manual_admin' and coalesce(e.order_ref,'')=''))
     ) then return jsonb_build_object('ok',false,'code','INSUFFICIENT_EVIDENCE'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_norm_utr,0));
  -- Check if UTR was already used by another order
  select order_id into v_existing_order
  from public.upi_payments
  where upper(trim(utr)) = v_norm_utr
    and payment_status in ('verified', 'manual_verified')
    and order_id <> p_order_id
  limit 1;

  if v_existing_order is not null then
    insert into public.upi_verification_attempts (order_id, utr, attempt_status, reason, expected_paise, received_paise, actor)
    values (p_order_id, v_norm_utr, 'duplicate_utr', 'UTR already used for order ' || v_existing_order, v_payment.expected_amount_paise, p_received_paise, p_actor);
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE_UTR', 'used_by', v_existing_order);
  end if;

  -- Exact integer paise check
  if p_received_paise <> v_payment.expected_amount_paise then
    update public.upi_payments
      set payment_status = 'amount_mismatch',
          received_amount_paise = p_received_paise,
          utr = v_norm_utr,
          verification_failure_reason = 'Received ' || p_received_paise || ' paise, expected ' || v_payment.expected_amount_paise || ' paise',
          updated_at = now()
      where id = v_payment.id;
    insert into public.upi_verification_attempts (order_id, utr, attempt_status, reason, expected_paise, received_paise, actor)
    values (p_order_id, v_norm_utr, 'amount_mismatch', 'Amount mismatch', v_payment.expected_amount_paise, p_received_paise, p_actor);
    return jsonb_build_object('ok', false, 'code', 'AMOUNT_MISMATCH');
  end if;

  -- New checkouts use server-priced product IDs and quantities. Lock items in
  -- stable order. A failed fulfilment check must roll back every stock change.
  if v_payment.intent_reference is not null then
    select products into strict purchased from public.orders where order_id=p_order_id for update;
    begin
      for item in select id,sum(qty) as qty from jsonb_to_recordset(purchased)
        as lines(id text,qty integer) group by id order by id loop
        update public.products set stock=stock-item.qty
        where id=item.id and item.qty>0 and stock>=item.qty;
        if not found then raise exception 'Stock unavailable' using errcode='P0012'; end if;
      end loop;
    exception when sqlstate 'P0012' then
      update public.upi_payments set payment_status='manual_review',
        verification_failure_reason='Matched credit requires fulfilment review',utr=v_norm_utr,updated_at=now()
        where id=v_payment.id;
      return jsonb_build_object('ok',false,'code','STOCK_REVIEW');
    end;
  end if;

  -- Atomically mark payment verified and order confirmed/paid
  update public.upi_payments
    set payment_status = case when p_method = 'manual_admin' then 'manual_verified' else 'verified' end,
        received_amount_paise = p_received_paise,
        utr = v_norm_utr,
        bank_tx_ref = coalesce(p_bank_tx_ref, ''),
        gmail_message_id = coalesce(p_gmail_message_id, gmail_message_id),
        tx_timestamp = p_tx_timestamp,
        verification_method = p_method,
        verification_failure_reason = '',
        verification_timestamp = now(),
        updated_at = now()
    where id = v_payment.id;

  update public.orders
    set order_status = 'confirmed', payment_status='paid'
    where order_id = p_order_id and order_status='pending_payment' and payment_method='UPI' and round(total*100)=p_received_paise;
  if not found then raise exception 'Order no longer payable'; end if;

  insert into public.upi_verification_attempts (order_id, utr, attempt_status, reason, expected_paise, received_paise, actor)
  values (p_order_id, v_norm_utr, 'verified', 'Verified via ' || p_method, v_payment.expected_amount_paise, p_received_paise, p_actor);

  return jsonb_build_object('ok', true, 'code', 'VERIFIED', 'status', case when p_method = 'manual_admin' then 'manual_verified' else 'verified' end);
end;
$$;

-- Reconcile stored credits independently of whether this request imported them.
create or replace function public.upi_assess_candidates(target_order text)
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
  with candidates as materialized (select * from public.upi_credit_candidates(target_order)),
  stats as (select count(*) as n,count(nullif(order_ref,'')) as referenced from candidates)
  select jsonb_build_object('email',case when referenced=1 then
    (select to_jsonb(c) from candidates c where nullif(order_ref,'') is not null limit 1) end,
    'ambiguous',n>0 and referenced<>1,'reason',case
      when referenced>1 then 'Multiple bank credits carry this payment reference'
      when n=0 or referenced=1 then null
      when n>1 then 'Multiple unused credits match the payable amount'
      when exists(select 1 from public.upi_payments other join public.upi_payments current_payment
        on current_payment.order_id=target_order and other.order_id<>target_order
        and other.expected_amount_paise=current_payment.expected_amount_paise
        and other.merchant_bank_name=current_payment.merchant_bank_name
        and other.merchant_account_last4=current_payment.merchant_account_last4
        where other.created_at<coalesce(current_payment.reconcile_until,current_payment.expires_at+interval '24 hours'))
        then 'Current or historical reservations share this credit amount'
      else 'Exact amount and receiver matched; independent order association required' end)
  from stats
$$;
revoke all on function public.upi_assess_candidates(text) from public,anon,authenticated;
grant execute on function public.upi_assess_candidates(text) to service_role;

create or replace function public.upi_queue_credit() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if new.auth_passed and new.tx_type='CREDIT' then
    update public.upi_payments set retry_at='-infinity' where expected_amount_paise=new.amount_paise
      and payment_status in ('pending','checking','awaiting_confirmation','manual_review','expired')
      and coalesce(reconcile_until,expires_at+interval '24 hours')>=now();
  end if;
  return new;
end $$;
create or replace trigger upi_queue_received_credit after insert on public.upi_bank_emails
  for each row execute function public.upi_queue_credit();
revoke all on function public.upi_queue_credit() from public,anon,authenticated;
grant execute on function public.upi_queue_credit() to service_role;

commit;
