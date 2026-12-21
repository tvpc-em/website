-- ============================================================================
-- Migration 004: allow a video for the website's main background
--
-- Lets approved leaders and pastors upload a short video clip that plays
-- silently on a loop behind the home page heading (site-images.js, slot
-- "home_hero_video"). Website only: the iPhone app keeps showing the photo.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 003_site_images.sql first if you have not already.
-- It is safe to run more than once.
--
-- This only changes the settings of the "site-images" storage bucket created
-- by migration 003: the per-file limit goes from 5 MB to 50 MB, and MP4 and
-- WebM video are accepted alongside photos. No table, policy, or function
-- changes. Who may upload is unchanged (approved leaders and admins only).
-- ============================================================================

update storage.buckets
   set file_size_limit = 52428800,
       allowed_mime_types = array[
         'image/jpeg', 'image/png', 'image/webp',
         'video/mp4', 'video/webm'
       ]
 where id = 'site-images';
