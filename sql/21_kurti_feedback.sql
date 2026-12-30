-- Partial anonymous summaries from Meesho-review-evidence.zip, 2026-12-27.
-- https://www.meesho.com/pack-of-4-stylish-short-kurtis-for-women/p/i8j83g
-- These are the same four observations as migration 19. Never add the counts.
begin;
create table if not exists public.external_review_highlights(
 product_id text not null references public.products(id) on delete cascade,
 source_code text not null,
 source text not null default 'Meesho' check(source='Meesho'),
 posted date not null,
 rating smallint not null check(rating between 1 and 5),
 summary text not null,
 primary key(product_id,source_code,posted,rating,summary)
);
alter table public.external_review_highlights enable row level security;
revoke all on public.external_review_highlights from public,anon,authenticated;
grant select on public.external_review_highlights to anon,authenticated;
drop policy if exists visible_highlights on public.external_review_highlights;
create policy visible_highlights on public.external_review_highlights for select to anon,authenticated
 using (exists(select 1 from public.products p where p.id=product_id and p.active));
do $$ begin
 if not exists(select 1 from public.products where id='sc-kurti-i8j83g'
   and slug='womens-mixed-print-short-kurtis-pack-of-4' and active)
 then return; end if;

insert into public.external_review_highlights(product_id,source_code,posted,rating,summary) values
 ('sc-kurti-i8j83g','i8j83g','2026-12-16',4,'The reviewer liked the item but said the order differed from what they selected.'),
 ('sc-kurti-i8j83g','i8j83g','2026-12-07',4,'The reviewer liked the set and reported a colour mismatch on one kurti.'),
 ('sc-kurti-i8j83g','i8j83g','2026-12-01',5,'The reviewer praised the quality for everyday wear.'),
 ('sc-kurti-i8j83g','i8j83g','2026-11-25',5,'The reviewer felt the four-piece set was good value.')
on conflict do nothing;
end $$;
commit;
