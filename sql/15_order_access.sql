begin;
-- Verified payments and their order projection are committed in the same transaction.
create or replace function public.guard_upi_fulfillment() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.payment_method='UPI' and new.payment_method is distinct from 'UPI' then
    raise exception 'Cannot change UPI payment method';
  end if;
  if new.payment_method='UPI' and (new.order_status in ('confirmed','packed','shipped','out_for_delivery','delivered')
    or new.payment_status='paid' or coalesce(new.courier_name,'')<>'' or coalesce(new.tracking_number,'')<>'') and not exists(select from public.upi_payments p where p.order_id=new.order_id
      and p.payment_status in ('verified','manual_verified')) then raise exception 'Payment confirmation required'; end if;
  return new;
end $$;
create or replace trigger guard_upi_fulfillment before insert or update of order_status,payment_status,payment_method,courier_name,tracking_number on public.orders
 for each row execute function public.guard_upi_fulfillment();

create or replace function public.customer_order_document(target_order text, purpose text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.orders%rowtype; owned boolean;
begin
 select * into o from public.orders where order_id=target_order;
 if not found then return null; end if;
 owned := auth.uid() is not null and o.customer_id is not distinct from auth.uid();
 if purpose not in ('invoice','tracking') or purpose is null or (purpose='invoice' and not owned) then return null; end if;
 if o.payment_method='UPI' and not exists(select from public.upi_payments p where p.order_id=o.order_id
   and p.payment_status in ('verified','manual_verified')) then
   if purpose='tracking' then return jsonb_build_object('payment_method','UPI','payment_status','pending'); end if;
   return null;
 end if;
 if owned or o.payment_method='COD' then return to_jsonb(o); end if;
 return jsonb_build_object('order_id',o.order_id,'created_at',o.created_at,'order_status',o.order_status,
   'payment_method',o.payment_method,'payment_status',o.payment_status,'total',o.total,'quantity',o.quantity);
end $$;
revoke all on function public.customer_order_document(text,text) from public;
grant execute on function public.customer_order_document(text,text) to anon,authenticated;
drop policy if exists upi_private_order on public.orders;
create policy upi_private_order on public.orders as restrictive for select to anon,authenticated
 using(payment_method is distinct from 'UPI' or customer_id=auth.uid() or auth.jwt()->'app_metadata'->>'snapcart_admin'='true');
commit;
