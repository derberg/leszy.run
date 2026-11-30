-- An image inserted into an organizer's message is a one-step upload like the poster
-- (upload-registration-file, kind 'message'). Only the kind check widens;
-- registration_uploads_id_event_kind_key stays as it is.
ALTER TABLE public.registration_uploads DROP CONSTRAINT registration_uploads_kind_check;
ALTER TABLE public.registration_uploads
  ADD CONSTRAINT registration_uploads_kind_check CHECK (kind IN ('poster', 'regulamin', 'gpx', 'extra', 'message'));
