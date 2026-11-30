DROP POLICY IF EXISTS "Anyone can view page content" ON public.page_content;
CREATE POLICY "Public can view public page content" ON public.page_content
  FOR SELECT TO anon
  USING (page_key IN ('home','about','contact','site_visibility'));
CREATE POLICY "Signed-in users can view page content" ON public.page_content
  FOR SELECT TO authenticated
  USING (auth.uid() IS NOT NULL);