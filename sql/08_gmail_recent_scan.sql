-- The config PATCH saves a sender change and its independent 48-hour scan together.
alter table public.upi_config add column if not exists recent_bank_scan jsonb;

