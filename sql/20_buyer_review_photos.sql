-- Optional after 16. Keep existing eligibility, pagination and duplicate checks.
begin;
alter table public.buyer_reviews add column if not exists photo_jpeg bytea
 check (photo_jpeg is null or (octet_length(photo_jpeg) between 4 and 102400
 and substring(photo_jpeg from 1 for 3)=decode('ffd8ff','hex')));

create or replace function public.product_feedback_photos(pid text,page_no integer default 0)
returns jsonb language sql stable security definer set search_path='' as $$
 with base as (select public.product_feedback(pid,page_no) as data)
 select jsonb_set(data,'{entries}',coalesce((
   select jsonb_agg(e.item || jsonb_build_object('jpeg',replace(encode(r.photo_jpeg,'base64'),chr(10),'')) order by e.pos)
   from jsonb_array_elements(data->'entries') with ordinality as e(item,pos)
   join public.buyer_reviews r on r.id=(e.item->>'id')::uuid and r.product_id=pid
 ),'[]'::jsonb)) from base
$$;
create or replace function public.submit_buyer_photo(pid text,stars integer,message text,jpeg text)
returns void language plpgsql security definer set search_path='' as $$
begin
 if jpeg is null or length(jpeg) > 136536 then raise exception 'Invalid photo'; end if;
 perform public.submit_buyer_review(pid,stars,message);
 update public.buyer_reviews set photo_jpeg=decode(jpeg,'base64')
 where product_id=pid and buyer=auth.uid();
 if not found then raise exception 'Review unavailable'; end if;
end $$;
revoke all on function public.product_feedback_photos(text,integer),public.submit_buyer_photo(text,integer,text,text) from public,anon,authenticated;
grant execute on function public.product_feedback_photos(text,integer) to anon,authenticated;
grant execute on function public.submit_buyer_photo(text,integer,text,text) to authenticated;
commit;
