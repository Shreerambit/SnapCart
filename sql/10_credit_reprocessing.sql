begin;

alter table public.upi_gmail_tokens add column last_scan jsonb;

alter table public.upi_bank_emails
  add column payer_name text,
  add column tx_date date,
  add column gmail_received_at timestamptz,
  add column parser_version integer not null default 0;

create table public.upi_email_rejections (
  gmail_message_id text primary key,
  parser_version integer not null,
  reason text not null,
  last_checked timestamptz not null default now()
);
alter table public.upi_email_rejections enable row level security;
revoke all on public.upi_email_rejections from public,anon,authenticated;
grant select,insert,update on public.upi_email_rejections to service_role;

create table public.upi_credit_revisions (
  id bigint generated always as identity primary key,
  gmail_message_id text not null references public.upi_bank_emails(gmail_message_id),
  previous_record jsonb not null,
  changed_fields text[] not null,
  revised_at timestamptz not null default now()
);
alter table public.upi_credit_revisions enable row level security;
revoke all on public.upi_credit_revisions from public, anon, authenticated;
grant select,insert on public.upi_credit_revisions to service_role;

create function public.upi_reprocess_credit(candidate jsonb, apply_change boolean default false)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  original public.upi_bank_emails%rowtype;
  proposed public.upi_bank_emails%rowtype;
  fields text[];
begin
  proposed := jsonb_populate_record(null::public.upi_bank_emails,candidate);
  select * into original from public.upi_bank_emails where gmail_message_id=proposed.gmail_message_id for update;
  if not found then return jsonb_build_object('status','missing'); end if;
  if exists(select 1 from public.upi_payments where payment_status in ('verified','manual_verified') and
    (gmail_message_id=original.gmail_message_id or upper(trim(utr))=upper(trim(original.utr)))) then
    return jsonb_build_object('status','protected');
  end if;
  if proposed.auth_passed is distinct from true or proposed.tx_type is distinct from 'CREDIT'
    or proposed.parser_version is distinct from 3 or proposed.evidence_version is distinct from 2
    or proposed.utr is distinct from original.utr or proposed.sender_email is distinct from original.sender_email
    or proposed.amount_paise is distinct from original.amount_paise then
    return jsonb_build_object('status','identity_conflict');
  end if;
  select array_agg(key order by key) into fields from jsonb_each(to_jsonb(proposed))
    where key in ('payer_name','parser_version','bank_name','receiving_account','order_ref','tx_date','gmail_received_at',
                  'tx_timestamp','auth_passed','evidence_version')
    and value is distinct from (to_jsonb(original)->key);
  if exists(select 1 from public.upi_email_rejections where gmail_message_id=original.gmail_message_id and parser_version >= proposed.parser_version) then
    return jsonb_build_object('status','conflicting_parser_outcomes');
  end if;
  if fields is null then return jsonb_build_object('status','unchanged'); end if;
  if apply_change is true then
    insert into public.upi_credit_revisions(gmail_message_id,previous_record,changed_fields)
      values(original.gmail_message_id,to_jsonb(original),fields);
    update public.upi_bank_emails set parser_version=3,payer_name=proposed.payer_name,bank_name=proposed.bank_name,
      receiving_account=proposed.receiving_account,order_ref=proposed.order_ref,tx_date=proposed.tx_date,
      gmail_received_at=proposed.gmail_received_at,tx_timestamp=proposed.tx_timestamp,
      auth_passed=true,evidence_version=2 where gmail_message_id=original.gmail_message_id;
  end if;
  return jsonb_build_object('status',case when apply_change then 'updated' else 'would_update' end,'fields',fields);
end $$;
revoke all on function public.upi_reprocess_credit(jsonb,boolean) from public,anon,authenticated;
grant execute on function public.upi_reprocess_credit(jsonb,boolean) to service_role;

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
       and e.tx_timestamp=p_tx_timestamp and e.tx_timestamp between v_payment.created_at and v_payment.expires_at
       and (upper(e.order_ref)=upper(p_order_id) or (p_method='manual_admin' and coalesce(e.order_ref,'')=''))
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

  -- Atomically mark payment verified and order confirmed/paid
  update public.upi_payments
    set payment_status = case when p_method = 'manual_admin' then 'manual_verified' else 'verified' end,
        received_amount_paise = p_received_paise,
        utr = v_norm_utr,
        bank_tx_ref = coalesce(p_bank_tx_ref, ''),
        gmail_message_id = coalesce(p_gmail_message_id, gmail_message_id),
        tx_timestamp = coalesce(p_tx_timestamp, now()),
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

commit;
