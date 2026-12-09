-- Internal research documentation (security finding lov_finding_645616e7652d8499).
-- The private bucket `internal-docs` holds the Quant Matrix, which used to ship inside the
-- frontend bundle. Only the admin identity may read it (public.sec_is_admin(), no
-- arguments: false for anon and for any non-admin account). The only API write path is an
-- admin UPDATE of the status-override object; there is no INSERT or DELETE policy.
-- Guarded so the chain also applies on disposable databases without the storage schema.
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RAISE NOTICE 'storage.objects not present: internal-docs policies skipped';
    RETURN;
  END IF;

  EXECUTE $p$
    CREATE POLICY "internal_docs_admin_read" ON storage.objects
      FOR SELECT TO authenticated
      USING (bucket_id = 'internal-docs' AND public.sec_is_admin())
  $p$;

  EXECUTE $p$
    CREATE POLICY "internal_docs_admin_update_state" ON storage.objects
      FOR UPDATE TO authenticated
      USING (bucket_id = 'internal-docs' AND name = 'quant-matrix/state.json' AND public.sec_is_admin())
      WITH CHECK (bucket_id = 'internal-docs' AND name = 'quant-matrix/state.json' AND public.sec_is_admin())
  $p$;
END $$;