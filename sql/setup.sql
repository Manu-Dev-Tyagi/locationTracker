-- 1) Create database and user (run as postgres superuser)
CREATE DATABASE "locationMaster";

CREATE USER geocoder_user WITH PASSWORD 'manu321';

GRANT ALL PRIVILEGES ON DATABASE "locationMaster" TO geocoder_user;

-- 2) Connect to locationMaster, then run remaining commands:
-- psql -U geocoder_user -d locationMaster

CREATE TABLE geocode_requests (
  request_id UUID PRIMARY KEY,

  name TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL,

  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  display_name TEXT,
  type TEXT,

  street TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  country TEXT,

  source TEXT,
  query_used TEXT,

  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE geocode_requests
ADD CONSTRAINT unique_user_location
UNIQUE (email, street, city, state, zip);

CREATE INDEX idx_email ON geocode_requests(email);
CREATE INDEX idx_lat_lon ON geocode_requests(latitude, longitude);
CREATE INDEX idx_created_at ON geocode_requests(created_at);
