-- Apply after 01 through 06, first in an isolated preview database.
begin;
alter table public.upi_gmail_tokens
  add column if not exists last_attempt_at timestamptz,
  add column if not exists next_sync_at timestamptz,
  add column if not exists sync_failures integer default 0,
  add column if not exists page_token text default '',
  add column if not exists scan_until bigint,
  add column if not exists detected_count bigint default 0;
alter table public.upi_bank_emails add column if not exists evidence_version integer default 1;
alter table public.upi_payments add column if not exists retry_at timestamptz default now();
create index if not exists upi_retry_due on public.upi_payments(retry_at)
  where payment_status in ('pending','checking','awaiting_confirmation','manual_review');
create table if not exists public.upi_worker_lease (
  id boolean primary key default true check(id), owner_id uuid not null, expires_at timestamptz not null
);
alter table public.upi_worker_lease enable row level security;
create or replace function public.upi_gmail_lease(owner_id uuid, acquire boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  if acquire then
    insert into public.upi_worker_lease as l values(true,$1,now()+interval '5 minutes')
    on conflict(id) do update set owner_id=excluded.owner_id,expires_at=excluded.expires_at
    where l.expires_at <= now();
  else
    delete from public.upi_worker_lease l where l.owner_id=$1;
  end if;
  return found;
end $$;

create or replace function public.upi_claim_retries()
returns setof public.upi_payments language sql security invoker set search_path='' as $$
  update public.upi_payments p set retry_at=now()+interval '1 minute'
  where p.id in (select id from public.upi_payments where retry_at <= now()
    and payment_status in ('pending','checking','awaiting_confirmation','manual_review')
    order by retry_at for update skip locked limit 10)
  returning p.*;
$$;
create table if not exists public.upi_request_limits (
 bucket text primary key, started timestamptz not null, hits integer not null
);
alter table public.upi_request_limits enable row level security;
create or replace function public.upi_allow_request(bucket_key text, ceiling integer)
returns boolean language sql security invoker set search_path='' as $$
 insert into public.upi_request_limits as r values(bucket_key,now(),1)
 on conflict(bucket) do update set
   hits=case when r.started < now()-interval '1 minute' then 1 else least(r.hits+1,ceiling+1) end,
   started=case when r.started < now()-interval '1 minute' then now() else r.started end
 returning hits <= ceiling;
$$;
revoke all on public.upi_payments,public.upi_bank_emails,public.upi_gmail_tokens,public.upi_config,
  public.upi_verification_attempts,public.upi_worker_lease,public.upi_request_limits from public,anon,authenticated;
grant all on public.upi_payments,public.upi_bank_emails,public.upi_gmail_tokens,public.upi_config,
  public.upi_verification_attempts,public.upi_worker_lease,public.upi_request_limits to service_role;
grant usage,select on sequence public.upi_verification_attempts_id_seq to service_role;
revoke all on function public.upi_claim_retries(), public.upi_gmail_lease(uuid,boolean),
 public.upi_allow_request(text,integer),public.verify_upi_payment_atomic(text,text,integer,text,text,timestamptz,text,text)
 from public,anon,authenticated;
grant execute on function public.upi_claim_retries(), public.upi_gmail_lease(uuid,boolean),
 public.upi_allow_request(text,integer),public.verify_upi_payment_atomic(text,text,integer,text,text,timestamptz,text,text)
 to service_role;

-- Preserve storefront reads and COD inserts. Database-managed app_metadata protects admin writes.
drop policy if exists upi_order_insert_guard on public.orders;
create policy upi_order_insert_guard on public.orders as restrictive for insert to anon,authenticated
 with check(payment_method='COD' and order_status='pending' and coalesce(payment_status,'cod_due') in ('cod_due','pending'));
do $$
declare target text; verb text; clause text;
begin
 foreach target in array array['orders','products'] loop
  foreach verb in array array['update','delete','insert'] loop
   if target='orders' and verb='insert' then continue; end if;
   clause := case when verb='insert' then 'with check' else 'using' end;
   execute format('drop policy if exists %I on public.%I','payment_admin_'||verb,target);
   execute format('create policy %I on public.%I as restrictive for %s to anon,authenticated %s ((auth.jwt()->''app_metadata''->>''snapcart_admin'') = ''true'')',
     'payment_admin_'||verb,target,verb,clause);
  end loop;
 end loop;
end $$;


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
       and e.tx_type='CREDIT' and lower(e.receiving_account)=lower(v_payment.merchant_upi_id)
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
