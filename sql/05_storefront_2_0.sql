-- ============================================================
-- Step 5: SnapCart 2.0 Backward-Compatible Storefront Extensions
-- Run AFTER 04_upi_atomic_verify_rpc.sql in Supabase SQL Editor
-- ============================================================

alter table public.products
  add column if not exists model_3d_url text default '',
  add column if not exists accent_color text default '',
  add column if not exists display_priority int default 0,
  add column if not exists variants jsonb default '[]'::jsonb;

-- Update default storefront settings to universal multi-product branding (non-destructive merge)
update public.settings
set data = jsonb_build_object(
  'store_name', coalesce(data->>'store_name', 'SnapCart'),
  'tagline', 'Discover More. Shop Smarter.',
  'support_email', coalesce(data->>'support_email', 'hello@snapcart.in'),
  'support_phone', coalesce(data->>'support_phone', '+91 98765 43210'),
  'hero_title', 'Discover More. Shop Smarter.',
  'hero_subtitle', 'Explore innovative products, everyday essentials and exciting discoveries — all in one place.',
  'delivery_info', coalesce(data->>'delivery_info', '3–6 business days across India'),
  'featured_product_id', coalesce(data->>'featured_product_id', ''),
  'category_images', coalesce(data->'category_images', '{}'::jsonb),
  'visible_collections', coalesce(data->'visible_collections', '{"featured":true,"trending":true,"latest":true,"flash_sale":true,"bestsellers":true}'::jsonb)
),
updated_at = now()
where id = 'main';
