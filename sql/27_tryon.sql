begin;
-- Only the server role can access these tables. Products use flags.tryOn.
create table if not exists public.tryon_settings(
 id int primary key check(id=1), config jsonb not null, updated_at timestamptz default now()
);
create table if not exists public.tryon_sessions(
 id uuid primary key, actor text not null, ip_hash text not null, product_id text not null,
 variant_id text, provider_id text unique, status text not null default 'creating',
 reserved int not null default 120 check(reserved between 0 and 120),
 billed_seconds int, credits_used int, close_reason text, created_at timestamptz not null default now(),
 started_at timestamptz, ended_at timestamptz, updated_at timestamptz default now(),
 cart_product text, cart_at timestamptz
);
create index if not exists tryon_created on public.tryon_sessions(created_at);
create index if not exists tryon_actor on public.tryon_sessions(actor,created_at);
create index if not exists tryon_pending on public.tryon_sessions(updated_at) where reserved>0;
alter table public.tryon_settings enable row level security;
alter table public.tryon_sessions enable row level security;
revoke all on public.tryon_sessions,public.tryon_settings from public,anon,authenticated;
grant select,insert,update on public.tryon_sessions,public.tryon_settings to service_role;

create or replace function public.tryon_reserve(rid uuid, who text, network_hash text, pid text, vid text, policy jsonb)
returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare midnight timestamptz:=date_trunc('day',now() at time zone 'UTC') at time zone 'UTC';
begin
 perform pg_advisory_xact_lock(79082461);
 if exists(select from tryon_settings where config<>policy) or not (policy->>'enabled')::boolean then return 'disabled'; end if;
 if exists(select from tryon_sessions where id=rid or
   (actor=who and reserved>0 and created_at>now()-interval '4 minutes')) then return 'duplicate'; end if;
 if (select count(*) from tryon_sessions where actor=who and created_at>=midnight)>=(policy->>'limit')::int then return 'limit'; end if;
 if (select count(*) from tryon_sessions where ip_hash=network_hash and created_at>now()-interval '1 minute')>=6
 or (select count(*) from tryon_sessions where reserved>0 and created_at>now()-interval '4 minutes')>=2 then return 'busy'; end if;
 if (select coalesce(sum(reserved+coalesce(credits_used,0)),0) from tryon_sessions
 where created_at>=midnight or (reserved>0 and created_at>midnight-interval '4 minutes'))+120>(policy->>'budget')::int then return 'budget'; end if;
 insert into tryon_sessions(id,actor,ip_hash,product_id,variant_id) values(rid,who,network_hash,pid,vid);
 return 'ok';
end $$;

create or replace function public.tryon_stats() returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object(
 'sessions',count(*),'today',count(*) filter(where (created_at at time zone 'UTC')::date=(now() at time zone 'UTC')::date),
 'rendered',count(*) filter(where billed_seconds>0),
 'failed',count(*) filter(where status='failed' or close_reason in ('audit_violation','render_internal_error')),
 'reserved',coalesce(sum(reserved),0),'credits',coalesce(sum(credits_used),0),
 'avgSeconds',round(avg(billed_seconds) filter(where billed_seconds>0),1),
 'carts',count(cart_at),
 'purchases',count(*) filter(where cart_at is not null and exists(
 select from orders o where o.customer_id::text=s.actor and o.order_status='delivered'
 and o.created_at between s.cart_at and s.cart_at+interval '7 days'
 and o.products @> jsonb_build_array(jsonb_build_object('id',s.cart_product)))),
 'top',(select jsonb_agg(t) from (select product_id,count(*) n from tryon_sessions where billed_seconds>0 group by 1 order by 2 desc limit 5)t),
 'days',(select jsonb_agg(d) from (select (created_at at time zone 'UTC')::date as "day",count(*) n from tryon_sessions group by 1 order by 1 desc limit 14)d),
 'errors',(select jsonb_agg(e) from (select created_at,close_reason from tryon_sessions where status in ('failed','unknown') or close_reason in ('audit_violation','render_internal_error','client_reconnect_timeout') order by created_at desc limit 8)e)
 ) from tryon_sessions s
$$;
revoke execute on function public.tryon_reserve(uuid,text,text,text,text,jsonb),public.tryon_stats() from public,anon,authenticated;
grant execute on function public.tryon_reserve(uuid,text,text,text,text,jsonb),public.tryon_stats() to service_role;
-- Earlier installations allow all signed-in users to update products.
-- Guard only the new reference field so unrelated operations remain unchanged.
create or replace function public.tryon_protect_reference() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $protect$
begin
 if current_user in ('anon','authenticated') and
    (auth.jwt()->'app_metadata'->>'snapcart_admin') is distinct from 'true' and
    (new.flags->'tryOn') is distinct from (case when tg_op='UPDATE' then old.flags->'tryOn' end)
 then raise exception 'Admin required' using errcode='42501'; end if;
 return new;
end $protect$;
drop trigger if exists protect_tryon_reference on public.products;
create trigger protect_tryon_reference before insert or update on public.products
for each row execute function public.tryon_protect_reference();
-- Storage is available on Supabase, optional for installations using existing URLs.
do $storage$
begin
 if to_regclass('storage.buckets') is not null then
   insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
   values ('tryon','tryon',true,4000000,array['image/jpeg','image/png','image/webp']) on conflict(id) do nothing;
   drop policy if exists snapcart_garment_upload on storage.objects;
   create policy snapcart_garment_upload on storage.objects for insert to authenticated
   with check(bucket_id='tryon' and (auth.jwt()->'app_metadata'->>'snapcart_admin')='true');
 end if;
end $storage$;
commit;
