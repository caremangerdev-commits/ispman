-- SIGNING IN TO RADIOS TO SEE WHAT THEY ARE (owner, 16 Dec 2026).
--
-- ISPMan signs in to each Ubiquiti radio it can reach and reads three things,
-- changing nothing on the radio:
--
--   * its own model and name,
--   * whether it is an access point or a station (a customer's radio, or the
--     far end of a link), from the radio's own wireless mode,
--   * for an access point, every radio connected to it, each with its model.
--
-- radio_mode      'ap' or 'station', as the radio says.
-- survey          the last station list and what was read, for the access
--                 point view when SNMP is off.
-- survey_at       when it was last read; read again after a day.
-- survey_note     why the last attempt failed, in words.
-- kind_set_by_user  the device type was chosen by a person on the device list.
--                 The radio's own mode only corrects a type nobody chose.

ALTER TABLE public.network_devices
  ADD COLUMN IF NOT EXISTS radio_mode text,
  ADD COLUMN IF NOT EXISTS survey jsonb,
  ADD COLUMN IF NOT EXISTS survey_at timestamptz,
  ADD COLUMN IF NOT EXISTS survey_note text,
  ADD COLUMN IF NOT EXISTS kind_set_by_user boolean NOT NULL DEFAULT false;
