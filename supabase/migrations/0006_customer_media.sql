insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('customer-media', 'customer-media', false, 52428800, array['image/*', 'video/*']);

create policy "customer_media_select_own" on storage.objects
for select to authenticated using (
  bucket_id = 'customer-media'
  and split_part(name, '/', 1) = (select auth.uid())::text
  and exists (
    select 1 from public.customers c
    where c.user_id = (select auth.uid()) and c.id::text = split_part(name, '/', 2)
  )
);

create policy "customer_media_insert_own" on storage.objects
for insert to authenticated with check (
  bucket_id = 'customer-media'
  and split_part(name, '/', 1) = (select auth.uid())::text
  and exists (
    select 1 from public.customers c
    where c.user_id = (select auth.uid()) and c.id::text = split_part(name, '/', 2)
  )
);
