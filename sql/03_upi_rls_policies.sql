-- ============================================================
-- Step 3: Strict Row Level Security (RLS) Policies for UPI
-- Run AFTER 02_upi_tables.sql in Supabase SQL Editor
-- ============================================================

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
