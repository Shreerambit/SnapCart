-- ============================================================
-- Step 2: UPI Payment Verification Tables & Unique Indexes
-- Run AFTER 01_base_schema.sql in Supabase SQL Editor
-- ============================================================

create extension if not exists "pgcrypto";

-- 1. UPI PAYMENTS (Server-controlled payment state, integer paise)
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

-- 2. PARSED BANK CREDIT EMAILS (Deduplicated by Gmail message ID & UTR)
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

-- 3. VERIFICATION & ADMIN AUDIT LOGS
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

-- 4. GMAIL OAUTH TOKENS & UPI CONFIG (Server-side only)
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
