-- Apply after 01–15. Keep legacy staff-entered reviews separate from verified ratings.
begin;
do $$ begin
 if not exists(select from pg_policies where schemaname='public' and tablename='orders'
   and policyname='payment_admin_update' and permissive='RESTRICTIVE') then
   raise exception 'Install the order protections in migration 07 first';
 end if;
end $$;
create table if not exists public.buyer_reviews (
 id uuid primary key default gen_random_uuid(),
 product_id text not null references public.products(id) on delete cascade,
 buyer uuid not null references auth.users(id) on delete cascade,
 rating smallint not null check(rating between 1 and 5),
 body text not null check(char_length(btrim(body)) between 3 and 1200),
 posted timestamptz not null default now(),
 reply text check(char_length(btrim(reply)) between 1 and 800),
 unique(product_id,buyer)
);
alter table public.buyer_reviews enable row level security;
revoke all on public.buyer_reviews from public,anon,authenticated;
create index if not exists buyer_review_recent on public.buyer_reviews(product_id,posted desc,id);
create or replace function public.product_feedback(pid text, page_no integer default 0)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object(
 'count',count(*),'average',round(avg(r.rating),1),
 'distribution',array[count(*) filter(where rating=5),count(*) filter(where rating=4),
 count(*) filter(where rating=3),count(*) filter(where rating=2),count(*) filter(where rating=1)],
 'submitted',coalesce(bool_or(buyer=auth.uid()),false),
 'eligible',auth.uid() is not null and coalesce(auth.jwt()->'app_metadata'->>'snapcart_admin','false') <> 'true'
 and exists(select from public.orders o where o.customer_id=auth.uid() and o.order_status='delivered'
 and (o.payment_method='COD' or (o.payment_method='UPI' and o.payment_status in ('paid','verified')))
 and o.products @> jsonb_build_array(jsonb_build_object('id',pid))),
 'entries',coalesce((select jsonb_agg(to_jsonb(v) order by v.posted desc,v.id) from
 (select id,rating,body,posted,reply from public.buyer_reviews where product_id=pid
 order by posted desc,id limit 10 offset greatest(page_no,0)::bigint*10) v),'[]'::jsonb))
 from public.buyer_reviews r where r.product_id=pid
$$;
create or replace function public.submit_buyer_review(pid text, stars integer, message text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not (public.product_feedback(pid,0)->>'eligible')::boolean then
   raise exception 'Delivered purchase required';
 end if;
 insert into public.buyer_reviews(product_id,buyer,rating,body) values(pid,auth.uid(),stars,btrim(message));
end $$;
create or replace function public.reply_to_buyer(rid uuid, message text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or (auth.jwt()->'app_metadata'->>'snapcart_admin') is distinct from 'true' then
   raise exception 'Admin required';
 end if;
 update public.buyer_reviews set reply=nullif(btrim(message),'') where id=rid;
 if not found then raise exception 'Review unavailable'; end if;
end $$;
revoke all on function public.product_feedback(text,integer), public.submit_buyer_review(text,integer,text),public.reply_to_buyer(uuid,text) from public,anon,authenticated;
grant execute on function public.product_feedback(text,integer) to anon,authenticated;
grant execute on function public.submit_buyer_review(text,integer,text),public.reply_to_buyer(uuid,text) to authenticated;
commit;
