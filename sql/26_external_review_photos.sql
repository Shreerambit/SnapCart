CREATE OR REPLACE FUNCTION public.shop_external_sample(pid text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select jsonb_build_object('slug',p.slug,'summary',evidence->>'summary',
   'count',case when evidence ? 'aggregateOnly' then
    (select sum(n::integer) from jsonb_array_elements_text(evidence->'aggregateOnly'->'counts') as c(n))
    else jsonb_array_length(evidence->'records') end,
   'cards',coalesce((select jsonb_agg(jsonb_build_object('rating',r->'rating',
       'posted',case when r ? 'alternateDate' then null else r->>'posted' end,
       'helpful',case when s.product_id in ('sc-kurti-iyxlao','sc-kurti-hjqqmz','sc-shirt-2gam5s','sc-shirt-gxzvha') then r->'helpful' end,'summary',r->>'summary') || case when r->>'photoPermission'='seller_confirmed' and jsonb_typeof(r->'photoHashes')='array'
         then jsonb_build_object('photoHashes',r->'photoHashes') else '{}'::jsonb end
       || case when r ? 'alias' then jsonb_build_object('alias',r->>'alias') else '{}'::jsonb end order by r->>'posted' desc,ord)
     from jsonb_array_elements(evidence->'records') with ordinality as entries(r,ord) where r ? 'summary'),'[]'::jsonb))
 from public.external_samples s join public.products p on p.id=s.product_id and p.slug=s.slug
 where p.id=pid and p.active
$function$
;
REVOKE ALL ON FUNCTION public.shop_external_sample(text) FROM public;
GRANT EXECUTE ON FUNCTION public.shop_external_sample(text) TO anon, authenticated;
