-- Independent of buyer reviews. Only trusted staff may publish store opinions.
begin;
create table if not exists public.staff_reviews (
 product_id text primary key references public.products(id) on delete cascade,
 rating smallint not null check (rating between 1 and 5),
 title text not null check (length(btrim(title)) between 1 and 100),
 body text not null check (length(btrim(body)) between 10 and 4000),
 pros text not null default '' check (length(pros)<=500),
 cons text not null default '' check (length(cons)<=500),
 verdict text not null default '' check (length(verdict)<=300),
 photo text not null default '' check (length(photo)<=350000 and (photo='' or photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$')),
 updated_at timestamptz not null default now()
);
alter table public.staff_reviews enable row level security;
revoke all on public.staff_reviews from public,anon,authenticated;
grant select on public.staff_reviews to anon,authenticated;
grant insert,update,delete on public.staff_reviews to authenticated;
drop policy if exists staff_public on public.staff_reviews;
create policy staff_public on public.staff_reviews for select to anon,authenticated using(true);
drop policy if exists staff_publish on public.staff_reviews;
create policy staff_publish on public.staff_reviews for all to authenticated
 using ((auth.jwt()->'app_metadata'->>'snapcart_admin')='true')
 with check ((auth.jwt()->'app_metadata'->>'snapcart_admin')='true');
commit;
