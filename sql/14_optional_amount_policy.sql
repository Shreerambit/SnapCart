begin;
alter table public.upi_config add column if not exists auto_verify_reserved_amount boolean not null default false;
update public.upi_config set trusted_senders=(select coalesce(jsonb_agg(address order by address),'[]'::jsonb)
  from (select distinct lower(trim(value)) as address from jsonb_array_elements_text(trusted_senders) where trim(value)<>'') normalized) where id='main';
update public.upi_payments p set reserved_until=greatest(p.reserved_until,p.expires_at+make_interval(hours=>c.reservation_hours)),
  reconcile_until=greatest(p.reconcile_until,p.expires_at+make_interval(hours=>c.reconciliation_hours))
  from public.upi_config c where c.id='main' and p.reserved_until is not null
  and (p.reserved_until<=p.expires_at or p.reconcile_until<=p.expires_at);
create or replace function public.upi_amount_candidate(target_order text)
returns text language sql stable security invoker set search_path=public,pg_temp as $$
 select min(e.gmail_message_id) from public.upi_payments p join public.upi_config c on c.id='main'
 join public.upi_bank_emails e on e.amount_paise=p.expected_amount_paise
 where p.order_id=target_order and c.auto_verify_reserved_amount and p.intent_reference is not null
 and p.base_amount_paise<>p.expected_amount_paise and p.reserved_until>p.expires_at and now()<=p.expires_at
 and p.payment_status in ('pending','checking','awaiting_confirmation','manual_review')
 and e.auth_passed and e.evidence_version=2 and e.parser_version=3 and e.tx_type='CREDIT'
 and e.sender_email='bankalerts@kotak.bank.in' and c.trusted_senders ? e.sender_email
 and lower(p.merchant_bank_name)='kotak mahindra bank' and e.bank_name='Kotak Mahindra Bank'
 and p.merchant_account_last4 ~ '^[0-9]{4}$' and e.receiving_account='kotak-account-ending:'||p.merchant_account_last4
 and coalesce(e.order_ref,'')='' and e.utr ~ '^[0-9]{12}$'
 and e.gmail_received_at between p.created_at and least(now(),p.expires_at)
 and e.tx_date=(e.gmail_received_at at time zone 'Asia/Kolkata')::date
 and e.tx_date=(p.created_at at time zone 'Asia/Kolkata')::date
 and (e.tx_timestamp is null or e.tx_timestamp between p.created_at and least(now(),p.expires_at))
 and not exists(select from public.upi_payments other where other.order_id<>p.order_id and other.expected_amount_paise=p.expected_amount_paise
 and coalesce(other.reserved_until,other.expires_at+interval '24 hours')>=p.created_at-interval '24 hours')
 and not exists(select from public.upi_email_rejections r where r.gmail_message_id=e.gmail_message_id and r.parser_version>=e.parser_version)
 and not exists(select from public.upi_payments paid where paid.payment_status in ('verified','manual_verified') and (paid.utr=e.utr or paid.gmail_message_id=e.gmail_message_id))
 and (select count(*) from public.upi_credit_candidates(target_order))=1
 having count(*)=1
$$;
revoke all on function public.upi_amount_candidate(text) from public,anon,authenticated;
grant execute on function public.upi_amount_candidate(text) to service_role;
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
       and e.tx_timestamp is not distinct from p_tx_timestamp and ((p_method='gmail_api' and public.upi_amount_candidate(p_order_id)=e.gmail_message_id) or ((
         e.tx_timestamp between v_payment.created_at and v_payment.expires_at or
         (e.tx_timestamp is null and e.sender_email='bankalerts@kotak.bank.in' and e.order_ref=v_payment.intent_reference
          and e.gmail_received_at between v_payment.created_at and v_payment.expires_at
          and e.tx_date=(e.gmail_received_at at time zone 'Asia/Kolkata')::date
          and e.tx_date=(v_payment.created_at at time zone 'Asia/Kolkata')::date)
       )
       and (e.order_ref=v_payment.intent_reference or upper(e.order_ref)=upper(p_order_id) or (p_method='manual_admin' and coalesce(e.order_ref,'')=''))))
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

create or replace function public.upi_assess_candidates(target_order text)
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
  with candidates as materialized (select * from public.upi_credit_candidates(target_order)),
  stats as (select count(*) as n,count(nullif(order_ref,'')) as referenced from candidates)
  select jsonb_build_object('amount_policy',eligible.id is not null,'email',case when eligible.id is not null then (select to_jsonb(c) from candidates c where c.gmail_message_id=eligible.id) when referenced=1 then
    (select to_jsonb(c) from candidates c where nullif(order_ref,'') is not null limit 1) end,
    'ambiguous',eligible.id is null and n>0 and referenced<>1,'reason',case
      when eligible.id is not null then null when referenced>1 then 'Multiple bank credits carry this payment reference'
      when n=0 or referenced=1 then null
      when n>1 then 'Multiple unused credits match the payable amount'
      when exists(select 1 from public.upi_payments other join public.upi_payments current_payment
        on current_payment.order_id=target_order and other.order_id<>target_order
        and other.expected_amount_paise=current_payment.expected_amount_paise
        and other.merchant_bank_name=current_payment.merchant_bank_name
        and other.merchant_account_last4=current_payment.merchant_account_last4
        where other.created_at<coalesce(current_payment.reconcile_until,current_payment.expires_at+interval '24 hours'))
        then 'Current or historical reservations share this credit amount'
      else 'UNBOUND_CREDIT: Exact amount and receiver matched; independent order association required' end)
  from stats cross join (select public.upi_amount_candidate(target_order) as id) eligible
$$;
revoke all on function public.upi_assess_candidates(text) from public,anon,authenticated;
grant execute on function public.upi_assess_candidates(text) to service_role;

commit;
