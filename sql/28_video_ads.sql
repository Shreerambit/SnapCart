-- Run once in the SnapCart Supabase project. Only upload media intended for public viewing.
begin;
create table if not exists public.video_ads (
  id uuid primary key,
  product text not null,
  title text not null,
  place text not null check (place in ('home','shop','product')),
  starts_at timestamptz,
  ends_at timestamptz,
  seconds int not null check (seconds between 3 and 300),
  priority int not null check (priority between 0 and 999),
  enabled boolean not null default false,
  video_path text not null check (video_path ~ '^[a-f0-9-]{36}[.](mp4|webm)$'),
  music_path text check (music_path ~ '^[a-f0-9-]{36}[.]mp3$'),
  check (ends_at > starts_at)
);
alter table public.video_ads enable row level security;
revoke all on public.video_ads from public, anon, authenticated;
grant select on public.video_ads to anon, authenticated;
grant insert,update,delete on public.video_ads to authenticated;
drop policy if exists visible_ads on public.video_ads;
create policy visible_ads on public.video_ads for select to anon, authenticated
  using (enabled and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at > now()));
drop policy if exists manage_ads on public.video_ads;
create policy manage_ads on public.video_ads for all to authenticated
  using (auth.jwt()->'app_metadata'->>'snapcart_admin'='true')
  with check (auth.jwt()->'app_metadata'->>'snapcart_admin'='true');

do $storage$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
      values ('snapcart-video-ads','snapcart-video-ads',true,30000000,
              array['video/mp4','video/webm','audio/mpeg'])
      on conflict (id) do nothing;
    drop policy if exists snapcart_manage_video_ads on storage.objects;
    create policy snapcart_manage_video_ads on storage.objects for all to authenticated
      using (bucket_id='snapcart-video-ads' and auth.jwt()->'app_metadata'->>'snapcart_admin'='true')
      with check (bucket_id='snapcart-video-ads' and auth.jwt()->'app_metadata'->>'snapcart_admin'='true');
  end if;
end $storage$;
commit;
