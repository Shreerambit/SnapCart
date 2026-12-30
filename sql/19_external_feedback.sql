-- Meesho summaries only. No buyer data, media or changes to products.
begin;
create table if not exists public.external_feedback (
  product_id text primary key references public.products(id) on delete cascade,
  slug text not null unique,
  source_code text unique not null check (source_code ~ '^[a-z0-9]+$'),
  summary text not null,
  counts integer[] not null check (cardinality(counts)=5 and 0 <= all(counts) and array_position(counts,null) is null),
  source text not null default 'Meesho' check (source='Meesho')
);
alter table public.external_feedback enable row level security;
revoke all on public.external_feedback from public, anon, authenticated;
grant select on public.external_feedback to anon, authenticated;
drop policy if exists external_visible on public.external_feedback;
create policy external_visible on public.external_feedback for select to anon, authenticated
  using (exists(select 1 from public.products p where p.id=product_id and p.active and p.slug=external_feedback.slug));

-- Five to one stars, sampled records only. Exact ID and slug required.
insert into public.external_feedback(product_id,slug,source_code,counts,summary)
select p.id,p.slug,e.code,e.counts,e.summary
from (values
  ('sc-shirt-gxzvha','womens-black-button-front-shirt','gxzvha',array[3,1,0,0,0],'Reviewers liked the fit and colour. One found the fabric a little thin, while another felt the quality suited the price.'),
  ('sc-shirt-2gam5s','womens-black-oversized-shirt','2gam5s',array[6,1,0,0,0],'Comments highlight the loose drape, fabric weight and value. One reviewer reported continued satisfaction after six months.'),
  ('sc-kurti-i8j83g','womens-mixed-print-short-kurtis-pack-of-4','i8j83g',array[2,2,0,0,0],'Two comments praised everyday wear and value. Two others reported order discrepancies, including a different colour for one kurti.'),
  ('sc-damn-gud','damn-gud-branded-mens-stripes-half-sleeve-tshirt','7v83p7',array[361,35,1,0,0],'Comments mention comfort and value, especially in warm weather. Some describe thin fabric, a loose thread, short length or receiving the wrong size.'),
  ('sc-kurti-hjqqmz','womens-floral-short-kurti-combo-pack-of-4','hjqqmz',array[2,0,0,0,0],'The fabric drew praise. One reviewer liked the pack overall but was less satisfied with the black kurti.'),
  ('sc-ronzille-9nb385','ronzille-daily-uv-defender-spf-50-set-of-2','9nb385',array[2,0,0,0,0],'One comment was positive. Another reported a possible expiry issue and requested a refund despite the high rating. This report is unverified.'),
  ('sc-aqueria-g90yzs','aqueria-vitamin-c-face-wash-200ml','g90yzs',array[2,0,0,0,0],'Both comments liked the fragrance and described positive personal experiences with the cleanser.'),
  ('sc-glamveda-703ins','glamveda-hybrid-sunscreen-spf-50-pack-of-2','703ins',array[1,1,0,0,0],'One comment praised the price, scent and light finish. The other discussed delivery rather than product performance.')
) e(id,slug,code,counts,summary)
join public.products p on p.slug=e.slug and p.active
 and (p.id=e.id or (e.code='7v83p7' and p.id='sc-1796872188639'))
on conflict(product_id) do nothing;
create or replace function public.external_feedback_for_product(pid text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('source',source,'code',source_code,'counts',counts,'summary',summary,'slug',slug)
  from public.external_feedback where product_id=pid
$$;
revoke all on function public.external_feedback_for_product(text) from public;
grant execute on function public.external_feedback_for_product(text) to anon,authenticated;
commit;
