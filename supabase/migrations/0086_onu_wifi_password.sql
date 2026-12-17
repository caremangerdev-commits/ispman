-- ONE CUSTOMER'S WI-FI PASSWORD, SET FROM THEIR PAGE (owner, 17 Dec 2026).
--
-- The company-wide rule (company_onu_config) gives every ONU a Wi-Fi password
-- from the customer's phone or account number, or a random one, or leaves it.
-- This is the one-off: staff type a password for one customer's ONU, and it
-- wins over the rule. It is sent through ISPMan's ACS (app/api/acs/config):
-- now, if the ONU is connected, or the first time it checks in.

alter table public.onu_acs
  add column if not exists wifi_password_custom    text,
  add column if not exists wifi_password_custom_at timestamptz,
  add column if not exists wifi_password_custom_by text;
