begin;
-- Do not expose the full order through either direct queries or the legacy RPC.
drop policy if exists upi_private_order on public.orders;
create policy upi_private_order on public.orders as restrictive for select to anon,authenticated
 using (customer_id=auth.uid() or auth.jwt()->'app_metadata'->>'snapcart_admin'='true');
drop policy if exists order_owner_insert on public.orders;
create policy order_owner_insert on public.orders as restrictive for insert to anon,authenticated
 with check (customer_id is null or customer_id=auth.uid());

create or replace function public.customer_order_document(target_order text, purpose text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.orders%rowtype; owned boolean;
begin
 select * into o from public.orders where order_id=target_order;
 if not found then return null; end if;
 owned := auth.uid() is not null and o.customer_id is not distinct from auth.uid();
 if not owned then return null; end if;
 if purpose not in ('invoice','tracking') or purpose is null then return null; end if;
 if o.payment_method='UPI' and not exists(select from public.upi_payments p where p.order_id=o.order_id
   and p.payment_status in ('verified','manual_verified')) then
   if purpose='tracking' then return jsonb_build_object('payment_method','UPI','payment_status','pending'); end if;
   return null;
 end if;
 return to_jsonb(o);
end $$;
revoke all on function public.customer_order_document(text,text) from public;
grant execute on function public.customer_order_document(text,text) to anon,authenticated;

create or replace function public.track_order_status(target_order text, phone_suffix text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.orders%rowtype;
begin
 if phone_suffix is null or phone_suffix !~ '^[0-9]{4}$' then return null; end if;
 select * into o from public.orders where order_id=target_order and right(phone,4)=phone_suffix;
 if not found then return null; end if;
 if o.payment_method='UPI' and not exists(select from public.upi_payments p where p.order_id=o.order_id
    and p.payment_status in ('verified','manual_verified')) then
    return jsonb_build_object('payment_method','UPI','payment_status','pending');
 end if;
 return jsonb_build_object('order_id',o.order_id,'created_at',o.created_at,'order_status',o.order_status,
   'payment_method',o.payment_method,'payment_status',o.payment_status,'total',o.total,'quantity',o.quantity);
end $$;
revoke all on function public.track_order_status(text,text) from public;
grant execute on function public.track_order_status(text,text) to anon,authenticated;
-- Validate guest and signed-in COD cart lines using current catalogue data.
create or replace function public.validate_cod_cart() returns trigger
language plpgsql set search_path='' as $$
declare line record; item public.products%rowtype; amount numeric:=0; units integer:=0;
begin
 if current_user not in ('anon','authenticated') or new.payment_method <> 'COD' then return new; end if;
 for line in select x->>'id' as id, sum((x->>'qty')::integer) as qty,
    bool_and(coalesce((x->>'qty')::integer>0,false)) as valid
    from jsonb_array_elements(new.products) x group by x->>'id' order by 1 loop
   select * into item from public.products where id=line.id and active;
   if not found or not line.valid or coalesce(item.stock,0)<line.qty or exists(
      select from jsonb_array_elements(new.products) x where x->>'id'=line.id and (x->>'price')::numeric is distinct from item.price
   ) then raise exception 'Unavailable cart item'; end if;
   units:=units+line.qty;
   amount:=amount+item.price*line.qty;
 end loop;
 if units=0 or units is distinct from new.quantity or amount is distinct from new.total then raise exception 'Invalid order totals'; end if;
 return new;
end $$;
create or replace trigger validate_cod_cart before insert on public.orders
 for each row execute function public.validate_cod_cart();
commit;
