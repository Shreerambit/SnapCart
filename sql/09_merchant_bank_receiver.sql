begin;

alter table public.upi_config
  add column merchant_bank_name text not null default '',
  add column merchant_account_last4 text not null default '',
  add constraint upi_config_receiver_pair check (
    (merchant_bank_name='' and merchant_account_last4='') or
    (trim(merchant_bank_name)<>'' and merchant_account_last4 ~ '^[0-9]{4}$')
  );

alter table public.upi_payments
  add column merchant_bank_name text not null default '',
  add column merchant_account_last4 text not null default '';

update public.upi_config set merchant_bank_name='Kotak Mahindra Bank', merchant_account_last4='6716'
where id='main' and lower(trim(merchant_upi_id))='6364541826-2@ibl';

-- Snapshot the confirmed mapping for unsettled intents issued to this exact VPA.
update public.upi_payments p set merchant_bank_name=c.merchant_bank_name,
  merchant_account_last4=c.merchant_account_last4 from public.upi_config c
where c.id='main' and c.merchant_account_last4='6716'
  and lower(trim(p.merchant_upi_id))=lower(trim(c.merchant_upi_id))
  and p.payment_status in ('pending','checking','awaiting_confirmation','manual_review');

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

  if p_method is null or p_method not in ('manual_admin','gmail_api') or p_received_paise is null or
     v_norm_utr is null or v_norm_utr !~ '^[A-Z0-9]{10,24}$' or not exists (
       select 1 from public.upi_bank_emails e where gmail_message_id=p_gmail_message_id
       and upper(trim(e.utr))=v_norm_utr and e.amount_paise=p_received_paise and e.auth_passed and e.evidence_version=2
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
          gmail_message_id = coalesce(p_gmail_message_id, gmail_message_id),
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
