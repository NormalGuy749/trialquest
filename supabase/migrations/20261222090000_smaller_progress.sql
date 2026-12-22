-- 300 KB per account is plenty for notes with their questions, and 1 MB each let a few hundred false accounts fill the free database.
alter table public.progress
  drop constraint progress_data_check,
  add constraint progress_data_check check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 300000);
