-- Run this entire script in Supabase SQL Editor.
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text not null default 'Одежда',
  description text default '',
  price numeric(12,2) not null default 0,
  image_url text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  size text not null,
  stock integer not null default 0 check (stock >= 0),
  unique(product_id, size)
);

alter table public.products enable row level security;
alter table public.product_variants enable row level security;

-- Table privileges. RLS policies below still control which rows can be accessed.
grant usage on schema public to anon, authenticated;
grant select on public.products, public.product_variants to anon, authenticated;
grant insert, update, delete on public.products, public.product_variants to authenticated;

-- Anyone can read active products and their size availability.
create policy "Public can read active products"
on public.products for select using (active = true);

create policy "Public can read variants of active products"
on public.product_variants for select using (
  exists (select 1 from public.products p where p.id = product_id and p.active = true)
);

-- Authenticated admins can manage inventory.
create policy "Authenticated users manage products"
on public.products for all to authenticated
using (true) with check (true);

create policy "Authenticated users manage variants"
on public.product_variants for all to authenticated
using (true) with check (true);

-- Public image bucket for product photos.
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do nothing;

create policy "Public can view product images"
on storage.objects for select
using (bucket_id = 'product-images');

create policy "Authenticated users upload product images"
on storage.objects for insert to authenticated
with check (bucket_id = 'product-images');

create policy "Authenticated users update product images"
on storage.objects for update to authenticated
using (bucket_id = 'product-images')
with check (bucket_id = 'product-images');

create policy "Authenticated users delete product images"
on storage.objects for delete to authenticated
using (bucket_id = 'product-images');
