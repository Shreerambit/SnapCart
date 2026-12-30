-- ============================================================
-- Step 6: Customer Accounts, Saved Addresses, Carts, Order Snapshots & Requests
-- Run AFTER 05_storefront_2_0.sql in Supabase SQL Editor
-- Backward-compatible: preserves all existing orders & records
-- ============================================================

create extension if not exists "pgcrypto";

-- 1. EXTEND ORDERS WITH CUSTOMER OWNERSHIP, PRICE BREAKDOWN & TRACKING
alter table public.orders
  add column if not exists customer_id uuid references auth.users(id) on delete set null,
  add column if not exists customer_email text default '',
  add column if not exists original_total numeric default 0,
  add column if not exists discount_amount numeric default 0,
  add column if not exists shipping_amount numeric default 0,
  add column if not exists payment_status text default 'pending',
  add column if not exists courier_name text default '',
  add column if not exists tracking_number text default '',
  add column if not exists estimated_delivery text default '',
  add column if not exists status_history jsonb default '[]'::jsonb;

create index if not exists orders_customer_id_idx on public.orders (customer_id);

-- 2. CUSTOMER PROFILES
create table if not exists public.customer_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text default '',
  phone text default '',
  email text default '',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- 3. SAVED DELIVERY ADDRESSES
create table if not exists public.customer_addresses (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users(id) on delete cascade,
  label text default 'Home',
  full_name text not null,
  phone text not null,
  alternate_phone text default '',
  house text not null,
  street text not null,
  landmark text default '',
  city text not null,
  state text not null,
  pincode text not null,
  is_default boolean default false,
  created_at timestamptz default now()
);

create index if not exists customer_addresses_uid_idx on public.customer_addresses (customer_id);

-- 4. SYNCED CUSTOMER CARTS
create table if not exists public.customer_carts (
  customer_id uuid primary key references auth.users(id) on delete cascade,
  items jsonb not null default '[]'::jsonb,
  updated_at timestamptz default now()
);

-- 5. CANCELLATION & RETURN REQUESTS
create table if not exists public.order_requests (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.orders(order_id) on delete cascade,
  customer_id uuid references auth.users(id) on delete set null,
  request_type text not null check (request_type in ('cancel', 'return')),
  reason text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  admin_note text default '',
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists order_requests_order_idx on public.order_requests (order_id);

-- 6. STRICT ROW LEVEL SECURITY
alter table public.customer_profiles enable row level security;
alter table public.customer_addresses enable row level security;
alter table public.customer_carts enable row level security;
alter table public.order_requests enable row level security;

do $$ begin
  drop policy if exists "profiles_own_all" on public.customer_profiles;
  drop policy if exists "addresses_own_all" on public.customer_addresses;
  drop policy if exists "carts_own_all" on public.customer_carts;
  drop policy if exists "order_requests_own_select" on public.order_requests;
  drop policy if exists "order_requests_own_insert" on public.order_requests;
end $$;

create policy "profiles_own_all" on public.customer_profiles
  for all to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create policy "addresses_own_all" on public.customer_addresses
  for all to authenticated
  using (auth.uid() = customer_id)
  with check (auth.uid() = customer_id);

create policy "carts_own_all" on public.customer_carts
  for all to authenticated
  using (auth.uid() = customer_id)
  with check (auth.uid() = customer_id);

create policy "order_requests_own_select" on public.order_requests
  for select to authenticated
  using (auth.uid() = customer_id);

create policy "order_requests_own_insert" on public.order_requests
  for insert to authenticated
  with check (auth.uid() = customer_id);
