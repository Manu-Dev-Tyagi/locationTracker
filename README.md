# Nominatim Geocoding Server (Node.js)

Open endpoint server that accepts address fields and returns latitude/longitude using the official Nominatim API (`nominatim.openstreetmap.org`).

## Setup

```bash
npm install
npm start
```

Server runs at `http://localhost:3000` by default.

## Endpoint

`POST /api/getCoordinate`

### Request body

```json
{
  "street": "200 N Spring St",
  "city": "Los Angeles",
  "state": "CA",
  "zip": "90012",
  "country": "United States"
}
```

Notes:
- `zip` or `postalCode` can be used.
- `country` is optional (defaults to `United States`).

### Success response

```json
{
  "status": "Found",
  "latitude": 34.0537199,
  "longitude": -118.242645,
  "displayName": "..."
}
```

### Not found response

```json
{
  "status": "NF",
  "message": "Coordinate not found for provided address"
}
```

## Important (Nominatim usage policy)

Nominatim requires a valid identifying `User-Agent`.  
Set these env vars for production use:

- `APP_NAME` (example: `my-geocoder-service`)
- `APP_CONTACT` (example: `ops@mycompany.com`)
- `PORT` (optional)

Example:

```bash
APP_NAME=my-geocoder APP_CONTACT=team@example.com PORT=3000 npm start
```

## PostgreSQL Setup

### Create DB + user

```bash
psql postgres
```

Then run:

```sql
CREATE DATABASE "locationMaster";
CREATE USER geocoder_user WITH PASSWORD 'manu321';
GRANT ALL PRIVILEGES ON DATABASE "locationMaster" TO geocoder_user;
```

### Create table + indexes

```bash
psql -U geocoder_user -d locationMaster -f sql/setup.sql
```

If table already exists, run this once:

```sql
ALTER TABLE geocode_requests ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'NF';
ALTER TABLE geocode_requests
ADD CONSTRAINT unique_user_location
UNIQUE (email, street, city, state, zip);
```

## Dedup + Cache

- DB-level dedup is enabled via unique key on `(email, street, city, state, zip)`.
- `saveToDB` uses `ON CONFLICT ... DO UPDATE`, so duplicates update existing row.
- API uses DB-first cache lookup before calling Nominatim.
- Cache hit response returns `source: "cache"` and skips external API call.

### Node DB config

DB defaults are already configured in `src/db.js`:

- `DB_USER=geocoder_user`
- `DB_HOST=localhost`
- `DB_NAME=locationMaster`
- `DB_PASSWORD=manu321`
- `DB_PORT=5432`

You can override them through environment variables.

### Required request fields

This API now saves successful results to DB, so request body must include:

- `name`
- `email`
- `street`
- `city`
- `state`
- `zip` (or `postalCode`)

Example:

```json
{
  "name": "Manu",
  "email": "manu@example.com",
  "street": "200 N Spring St",
  "city": "Los Angeles",
  "state": "CA",
  "zip": "90012",
  "country": "United States"
}
```
