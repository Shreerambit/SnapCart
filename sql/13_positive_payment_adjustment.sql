begin;
alter table public.orders add column if not exists upi_adjustment_paise integer not null default 0 check(upi_adjustment_paise between 0 and 99);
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
  max_offset := least(cfg.max_discount_paise,2147483647-base);
  if not cfg.unique_amounts then max_offset:=0;
  elsif max_offset<cfg.min_discount_paise then raise exception 'No payable amount available' using errcode='P0011'; end if;
  select base+offset_paise into payable from generate_series(
      case when max_offset>0 then cfg.min_discount_paise else 0 end,max_offset) offset_paise
  where not exists(select 1 from public.upi_payments p where p.expected_amount_paise=base+offset_paise and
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
  if payable<>base then update public.orders set upi_adjustment_paise=payable-base,total=payable/100.0 where order_id=p_order; end if;
  return result;
end $$;
commit;
