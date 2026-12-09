-- ============================================================
-- SnapCart — Secure UPI Payment Verification Migration
-- Run in: Supabase Dashboard -> SQL Editor -> New query
-- ============================================================

create extension if not exists "pgcrypto";

-- ------------------------------------------------------------
-- 1. UPI PAYMENTS (Server-controlled payment state, integer paise)
-- ------------------------------------------------------------
create table if not exists public.upi_payments (
  id uuid primary key default gen_random_uuid(),
  order_id text unique not null references public.orders(order_id) on delete cascade,
  payment_token text not null,
  expected_amount_paise integer not null check (expected_amount_paise > 0),
  received_amount_paise integer,
  utr text,
  bank_tx_ref text default '',
  gmail_message_id text,
  tx_timestamp timestamptz,
  payment_status text not null default 'pending'
    check (payment_status in (
      'pending',
      'checking',
      'awaiting_confirmation',
      'verified',
      'manual_verified',
      'manual_review',
      'failed',
      'expired',
      'amount_mismatch',
      'duplicate_utr'
    )),
  verification_method text default 'gmail_api'
    check (verification_method in ('gmail_api', 'manual_admin')),
  verification_failure_reason text default '',
  verification_timestamp timestamptz,
  merchant_upi_id text not null,
  customer_phone text default '',
  expires_at timestamptz not null,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- Prevent a single UTR from ever verifying multiple orders
create unique index if not exists upi_payments_verified_utr_uidx
  on public.upi_payments (upper(trim(utr)))
  where payment_status in ('verified', 'manual_verified') and utr is not null;

-- Prevent the same Gmail message from verifying multiple orders
create unique index if not exists upi_payments_gmail_msg_uidx
  on public.upi_payments (gmail_message_id)
  where gmail_message_id is not null;

create index if not exists upi_payments_status_idx on public.upi_payments (payment_status);
create index if not exists upi_payments_utr_idx on public.upi_payments (upper(trim(utr)));

-- ------------------------------------------------------------
-- 2. PARSED BANK CREDIT EMAILS (Deduplicated by Gmail message ID & UTR)
-- ------------------------------------------------------------
create table if not exists public.upi_bank_emails (
  gmail_message_id text primary key,
  sender_email text not null,
  bank_name text default '',
  utr text not null,
  amount_paise integer not null check (amount_paise > 0),
  tx_type text not null check (tx_type = 'CREDIT'),
  tx_timestamp timestamptz,
  receiving_account text default '',
  order_ref text default '',
  auth_passed boolean default false,
  raw_snippet text default '',
  processed_at timestamptz default now()
);

create unique index if not exists upi_bank_emails_utr_uidx
  on public.upi_bank_emails (upper(trim(utr)));

-- ------------------------------------------------------------
-- 3. VERIFICATION & ADMIN AUDIT LOGS
-- ------------------------------------------------------------
create table if not exists public.upi_verification_attempts (
  id bigserial primary key,
  order_id text not null,
  utr text default '',
  attempt_status text not null,
  reason text default '',
  expected_paise integer,
  received_paise integer,
  actor text default 'system',
  ip_address text default '',
  created_at timestamptz default now()
);

create index if not exists upi_attempts_order_idx on public.upi_verification_attempts (order_id, created_at desc);

-- ------------------------------------------------------------
-- 4. GMAIL OAUTH TOKENS & UPI CONFIG (Server-side only!)
-- ------------------------------------------------------------
create table if not exists public.upi_gmail_tokens (
  id text primary key default 'primary',
  email text not null,
  access_token_enc text not null,
  refresh_token_enc text not null,
  expiry_date bigint not null,
  status text not null default 'connected',
  last_sync_at timestamptz,
  last_error text default '',
  updated_at timestamptz default now()
);

create table if not exists public.upi_config (
  id text primary key default 'main',
  merchant_upi_id text not null default '6364541826-2@ibl',
  merchant_payee_name text not null default 'SnapCart',
  trusted_senders jsonb not null default '["alerts@hdfcbank.net","alerts@icicibank.com","sbi@sbi.co.in","alerts@axisbank.com","alerts@kotak.com","noreply@phonepe.com","alerts@yesbank.in","upi@sbi.co.in"]'::jsonb,
  updated_at timestamptz default now()
);

insert into public.upi_config (id, merchant_upi_id, merchant_payee_name)
values ('main', '6364541826-2@ibl', 'SnapCart')
on conflict (id) do nothing;

-- ------------------------------------------------------------
-- 5. STRICT ROW LEVEL SECURITY (RLS)
-- ------------------------------------------------------------
alter table public.upi_payments enable row level security;
alter table public.upi_bank_emails enable row level security;
alter table public.upi_verification_attempts enable row level security;
alter table public.upi_gmail_tokens enable row level security;
alter table public.upi_config enable row level security;

do $$ begin
  drop policy if exists "upi_payments_no_anon" on public.upi_payments;
  drop policy if exists "upi_payments_auth_read" on public.upi_payments;
  drop policy if exists "upi_bank_emails_no_anon" on public.upi_bank_emails;
  drop policy if exists "upi_attempts_auth_read" on public.upi_verification_attempts;
  drop policy if exists "upi_config_auth_read" on public.upi_config;
  drop policy if exists "orders_anon_insert" on public.orders;
end $$;

-- Only backend (service_role) bypasses RLS to insert/update/verify payments.
-- Authenticated admin can read payment records & logs; anon has NO direct access.
create policy "upi_payments_auth_read" on public.upi_payments
  for select to authenticated
  using (true);

create policy "upi_attempts_auth_read" on public.upi_verification_attempts
  for select to authenticated
  using (true);

create policy "upi_config_auth_read" on public.upi_config
  for select to authenticated
  using (true);

-- Prevent guests from inserting pre-confirmed/paid orders directly into orders
create policy "orders_anon_insert" on public.orders
  for insert to anon, authenticated
  with check (
    (payment_method = 'COD' and order_status = 'pending')
    or (payment_method = 'UPI' and order_status = 'pending_payment')
  );

-- ------------------------------------------------------------
-- 6. ATOMIC VERIFICATION RPC (Concurrency & Duplicate UTR Safe)
-- ------------------------------------------------------------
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
security definer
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
    set order_status = 'confirmed'
    where order_id = p_order_id;

  insert into public.upi_verification_attempts (order_id, utr, attempt_status, reason, expected_paise, received_paise, actor)
  values (p_order_id, v_norm_utr, 'verified', 'Verified via ' || p_method, v_payment.expected_amount_paise, p_received_paise, p_actor);

  return jsonb_build_object('ok', true, 'code', 'VERIFIED', 'status', case when p_method = 'manual_admin' then 'manual_verified' else 'verified' end);
end;
$$;
