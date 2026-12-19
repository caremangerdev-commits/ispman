-- ISPMan hotspot codes, in the RADIUS database (MySQL). See
-- server/freeradius/ispman-hotspot.
CREATE TABLE IF NOT EXISTS ispman_voucher (
  username varchar(64) NOT NULL PRIMARY KEY,
  company_id int NOT NULL,
  duration_secs int NOT NULL,
  data_bytes bigint NULL,
  first_used_at datetime NULL,
  voided tinyint NOT NULL DEFAULT 0,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY company_id (company_id)
);
