begin;
-- PostgREST upsert updates all supplied columns, including id.
-- Existing RLS USING and WITH CHECK restrict both old and new id to auth.uid().
grant update (id) on table public.profiles to authenticated;
commit;
