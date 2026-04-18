# Nominatim Geocoding Server

Node.js API for geocoding addresses with OpenStreetMap Nominatim, with DB-backed caching and bulk job support.

## Setup

```bash
npm install
npm start
```

Server default:

```text
http://localhost:3000
```

## Database Setup Commands

This section collects all DB-related commands in one place.

### Option A: local MongoDB setup

Start local MongoDB if it is not already running.

If you installed MongoDB with Homebrew:

```bash
brew services start mongodb-community
```

Check that MongoDB is running:

```bash
mongosh
```

If connected successfully, you should see something like:

```text
Connecting to: mongodb://127.0.0.1:27017/
```

Use the project database:

```javascript
use locationMaster
```

### Project env for local MongoDB

Create or update `.env` like this:

```env
PORT=3000
APP_NAME=manu-geocoder
APP_CONTACT=manu@gmail.com

DB_CLIENT=mongodb
MONGO_URI=mongodb://127.0.0.1:27017
MONGO_DB_NAME=locationMaster
MONGO_COLLECTION=geocode_requests
```

### Install project and run server

```bash
npm install
npm start
```

### Verify local MongoDB data

Open Mongo shell:

```bash
mongosh "mongodb://127.0.0.1:27017/locationMaster"
```

Run these checks:

```javascript
db.geocode_requests.countDocuments()
```

```javascript
db.geocode_requests.find().limit(5).pretty()
```

```javascript
db.geocode_requests.aggregate([
  { $group: { _id: "$source", count: { $sum: 1 } } }
])
```

### Import Excel data into local MongoDB

Install Python dependencies:

```bash
python3 -m pip install pandas openpyxl pymongo
```

Run the importer:

```bash
python3 import_to_mongo.py
```

If the Excel file is somewhere else:

```bash
EXCEL_FILE="/full/path/to/customer_contact.xlsx" python3 import_to_mongo.py
```

### Verify imported Excel rows

```bash
mongosh "mongodb://127.0.0.1:27017/locationMaster" --eval 'db.geocode_requests.countDocuments({ source: "excel_import" })'
```

```bash
mongosh "mongodb://127.0.0.1:27017/locationMaster" --eval 'db.geocode_requests.find({ source: "excel_import" }).limit(5).pretty()'
```

### Option B: MongoDB Atlas setup later

When moving from local DB to cloud DB:

1. Create an Atlas cluster
2. Create a database user
3. Add network access
4. Copy the connection string

Example `.env` values for Atlas:

```env
DB_CLIENT=mongodb
MONGO_URI=mongodb+srv://USERNAME:PASSWORD@cluster0.xxxxx.mongodb.net/locationMaster?retryWrites=true&w=majority
MONGO_DB_NAME=locationMaster
MONGO_COLLECTION=geocode_requests
```

Important:

- encode special characters in password
- `#` becomes `%23`

Test Atlas connection:

```bash
mongosh "mongodb+srv://cluster0.xxxxx.mongodb.net/locationMaster" --apiVersion 1 --username USERNAME
```

Import Excel data into Atlas:

```bash
MONGO_URI='mongodb+srv://USERNAME:PASSWORD@cluster0.xxxxx.mongodb.net/locationMaster?retryWrites=true&w=majority' \
MONGO_DB_NAME='locationMaster' \
MONGO_COLLECTION='geocode_requests' \
python3 import_to_mongo.py
```

### Option C: PostgreSQL setup

Create DB and user:

```bash
psql postgres
```

Then run:

```sql
CREATE DATABASE "locationMaster";
CREATE USER geocoder_user WITH PASSWORD 'manu321';
GRANT ALL PRIVILEGES ON DATABASE "locationMaster" TO geocoder_user;
```

Run schema:

```bash
psql -U geocoder_user -d locationMaster -f sql/setup.sql
```

Use this `.env` for Postgres:

```env
DB_CLIENT=postgres
DB_USER=geocoder_user
DB_HOST=localhost
DB_NAME=locationMaster
DB_PASSWORD=manu321
DB_PORT=5432
```

### Quick DB setup summary

For your current local MongoDB flow, the usual command sequence is:

```bash
brew services start mongodb-community
python3 -m pip install pandas openpyxl pymongo
npm install
python3 import_to_mongo.py
npm start
```

## Current Flow

For every address request, the server does this:

1. Validate the input.
2. Normalize `street`, `city`, `state`, `zip`, and `country`.
3. Check DB first using the unique key:
   `email + street + city + state + zip`
4. If found in DB, return cached coordinates with `source: "cache"`.
5. If not found, query Nominatim.
6. Save the result to DB.
7. Return the response.

This means:

- repeated requests can be served from cache
- Nominatim is only called on cache miss
- bulk APIs also follow the same cache-first behavior per item

## Endpoints

- `GET /health`
- `POST /api/getCoordinate`
- `POST /api/getCoordinatesBulk`
- `POST /api/getCoordinatesBulkAsync`
- `GET /api/bulk-jobs/:jobId`
- `GET /api/bulk-jobs/:jobId/results?page=1&pageSize=100`

## Common Request Fields

These are the fields used by the geocoding APIs:

- `name` required
- `email` required
- `street` optional, but either `street` or `city` must be present
- `city` optional, but either `street` or `city` must be present
- `state` optional
- `zip` optional
- `postalCode` optional alias for `zip`
- `country` optional, defaults to `"USA"`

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

## `GET /health`

Basic health check.

Response:

```json
{
  "ok": true
}
```

## `POST /api/getCoordinate`

Geocode a single address.

### Request body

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

### What it expects

- valid JSON body
- `name`
- valid `email`
- at least one of `street` or `city`

### Success response

Status: `200`

```json
{
  "requestId": "e7a94e2a-4650-43c4-89a7-2b05d80c2d5f",
  "status": "Found",
  "name": "Manu",
  "email": "manu@example.com",
  "latitude": 34.0536961,
  "longitude": -118.2429212,
  "displayName": "Los Angeles City Hall, 200, North Spring Street, Civic Center, Downtown, Los Angeles, Los Angeles County, California, 90012, United States",
  "type": "civic",
  "street": "200 N Spring St",
  "city": "Los Angeles",
  "state": "CA",
  "zip": "90012",
  "country": "United States",
  "source": "cache",
  "queryUsed": "200 N Spring St, Los Angeles, CA 90012, United States",
  "timestamp": "2026-04-18T10:47:39.790Z"
}
```

Notes:

- `source` can be `"cache"` or `"nominatim"`
- `queryUsed` is the address string actually sent to Nominatim

### Not found response

Status: `404`

```json
{
  "requestId": "0a0f58eb-cbee-4955-8ae2-dcb8ff5401c8",
  "name": "Manu",
  "email": "manu@example.com",
  "status": "NF",
  "latitude": null,
  "longitude": null,
  "displayName": null,
  "type": null,
  "street": "Unknown Street",
  "city": "Los Angeles",
  "state": "CA",
  "zip": "90012",
  "country": "United States",
  "source": "nominatim",
  "queryUsed": "Unknown Street, Los Angeles, CA 90012, United States",
  "message": "Coordinate not found",
  "timestamp": "2026-04-18T10:00:00.000Z"
}
```

### Validation error response

Status: `400`

Examples:

```json
{
  "error": "Invalid JSON"
}
```

```json
{
  "error": "Missing user info (name, email required)"
}
```

```json
{
  "error": "Invalid email format"
}
```

```json
{
  "error": "Provide at least street or city"
}
```

## `POST /api/getCoordinatesBulk`

Synchronous bulk endpoint.

Use this for smaller batches where the client can wait for the full response.

### How pagination works here

This endpoint paginates the incoming `requests` array before processing it.

Example:

- client sends `1000` requests
- `page=1`
- `pageSize=200`

The server processes only items `1-200` from that request payload and returns that page's results.

It does not process all `1000` and then paginate afterward.

### Request body

```json
{
  "page": 1,
  "pageSize": 200,
  "limit": 1,
  "requests": [
    {
      "name": "Manu",
      "email": "manu@example.com",
      "street": "200 N Spring St",
      "city": "Los Angeles",
      "state": "CA",
      "zip": "90012",
      "country": "United States"
    },
    {
      "name": "Alex",
      "email": "alex@example.com",
      "street": "1 Dr Carlton B Goodlett Pl",
      "city": "San Francisco",
      "state": "CA",
      "zip": "94102",
      "country": "United States"
    }
  ]
}
```

### What it expects

- valid JSON body
- `requests` must be a non-empty array
- `page` optional, defaults to `1`
- `pageSize` optional, defaults to `100`, max `250`
- `limit` optional, defaults to `1`, max `2`

### Response

Status: `200`

```json
{
  "totalRequests": 1000,
  "processedCount": 200,
  "page": 1,
  "pageSize": 200,
  "totalPages": 5,
  "hasNextPage": true,
  "hasPrevPage": false,
  "nextPage": 2,
  "prevPage": null,
  "limit": 1,
  "results": [
    {
      "statusCode": 200,
      "requestId": "4bb80a06-a097-44be-9914-d3962c4ffc92",
      "status": "Found",
      "name": "Manu",
      "email": "manu@example.com",
      "latitude": 34.0536961,
      "longitude": -118.2429212,
      "displayName": "Los Angeles City Hall, 200, North Spring Street, Civic Center, Downtown, Los Angeles, Los Angeles County, California, 90012, United States",
      "type": "civic",
      "street": "200 N Spring St",
      "city": "Los Angeles",
      "state": "CA",
      "zip": "90012",
      "country": "United States",
      "source": "nominatim",
      "queryUsed": "200 N Spring St, Los Angeles, CA 90012, United States",
      "timestamp": "2026-04-18T10:47:39.792Z"
    }
  ]
}
```

Notes:

- each item in `results` contains its own `statusCode`
- cache hits still return inside `results`
- this endpoint is not ideal for very large uploads like `10000`

### Validation error response

Status: `400`

```json
{
  "error": "requests must be array"
}
```

```json
{
  "error": "requests must not be empty"
}
```

## `POST /api/getCoordinatesBulkAsync`

Asynchronous bulk job endpoint.

Use this for larger workloads like `1000` or `10000` coordinate searches.

### How it works

If the client sends `1000` address requests:

1. A bulk job is created immediately.
2. The API returns a `jobId`.
3. The server processes requests in the background.
4. For each item:
   - check DB cache first
   - if missing, call Nominatim
   - save the result to DB
   - store the item result in the job
5. The client polls the job status endpoint.
6. The client fetches job results page by page.

This is async processing with polling and paginated result retrieval.

It is not true streaming over one open HTTP connection.

### Request body

```json
{
  "limit": 1,
  "requests": [
    {
      "name": "Manu",
      "email": "manu@example.com",
      "street": "200 N Spring St",
      "city": "Los Angeles",
      "state": "CA",
      "zip": "90012",
      "country": "United States"
    },
    {
      "name": "Alex",
      "email": "alex@example.com",
      "street": "1 Dr Carlton B Goodlett Pl",
      "city": "San Francisco",
      "state": "CA",
      "zip": "94102",
      "country": "United States"
    }
  ]
}
```

### What it expects

- valid JSON body
- `requests` must be a non-empty array
- `limit` optional, defaults to `1`, max `2`

### Response

Status: `202`

```json
{
  "jobId": "3ec3e258-0f11-4bad-999b-6ae68ed3ff76",
  "status": "processing",
  "totalRequests": 2,
  "processedCount": 0,
  "successCount": 0,
  "notFoundCount": 0,
  "errorCount": 0,
  "limit": 1,
  "createdAt": "2026-04-18T10:51:12.559Z",
  "startedAt": "2026-04-18T10:51:12.560Z",
  "completedAt": null,
  "statusUrl": "/api/bulk-jobs/3ec3e258-0f11-4bad-999b-6ae68ed3ff76",
  "resultsUrl": "/api/bulk-jobs/3ec3e258-0f11-4bad-999b-6ae68ed3ff76/results"
}
```

### Validation error response

Status: `400`

```json
{
  "error": "requests must be array"
}
```

```json
{
  "error": "requests must not be empty"
}
```

## `GET /api/bulk-jobs/:jobId`

Returns current status for an async bulk job.

### Path params

- `jobId` required

### Response

Status: `200`

```json
{
  "jobId": "3ec3e258-0f11-4bad-999b-6ae68ed3ff76",
  "status": "completed",
  "totalRequests": 2,
  "processedCount": 2,
  "successCount": 2,
  "notFoundCount": 0,
  "errorCount": 0,
  "limit": 1,
  "createdAt": "2026-04-18T10:51:12.559Z",
  "startedAt": "2026-04-18T10:51:12.560Z",
  "completedAt": "2026-04-18T10:51:14.867Z",
  "statusUrl": "/api/bulk-jobs/3ec3e258-0f11-4bad-999b-6ae68ed3ff76",
  "resultsUrl": "/api/bulk-jobs/3ec3e258-0f11-4bad-999b-6ae68ed3ff76/results"
}
```

Possible `status` values:

- `queued`
- `processing`
- `completed`
- `failed`

### Not found response

Status: `404`

```json
{
  "error": "Bulk job not found"
}
```

## `GET /api/bulk-jobs/:jobId/results?page=1&pageSize=100`

Returns paginated results for an async bulk job.

### Query params

- `page` optional, defaults to `1`
- `pageSize` optional, defaults to `100`, max `250`

### How pagination works here

This endpoint paginates the stored job results.

Example:

- job has `1000` total requests
- client asks for `pageSize=200`
- total pages = `5`
- client can fetch:
  - page 1
  - page 2
  - page 3
  - page 4
  - page 5

If the job is still processing, earlier pages may already contain results while later pages may still be incomplete.

### Response

Status: `200`

```json
{
  "jobId": "3ec3e258-0f11-4bad-999b-6ae68ed3ff76",
  "status": "completed",
  "totalRequests": 2,
  "processedCount": 2,
  "successCount": 2,
  "notFoundCount": 0,
  "errorCount": 0,
  "limit": 1,
  "createdAt": "2026-04-18T10:51:12.559Z",
  "startedAt": "2026-04-18T10:51:12.560Z",
  "completedAt": "2026-04-18T10:51:14.867Z",
  "page": 1,
  "pageSize": 1,
  "totalPages": 2,
  "hasNextPage": true,
  "hasPrevPage": false,
  "nextPage": 2,
  "prevPage": null,
  "results": [
    {
      "statusCode": 200,
      "requestId": "6c30e06a-e1db-46d5-8569-f1e9f1b61242",
      "name": "Manu",
      "email": "manu@example.com",
      "status": "Found",
      "latitude": 34.0536961,
      "longitude": -118.2429212,
      "displayName": "Los Angeles City Hall, 200, North Spring Street, Civic Center, Downtown, Los Angeles, Los Angeles County, California, 90012, United States",
      "type": "civic",
      "street": "200 N Spring St",
      "city": "Los Angeles",
      "state": "CA",
      "zip": "90012",
      "country": "United States",
      "source": "cache",
      "queryUsed": "200 N Spring St, Los Angeles, CA 90012, United States",
      "timestamp": "2026-04-18T10:51:12.662Z"
    }
  ]
}
```

### Not found response

Status: `404`

```json
{
  "error": "Bulk job not found"
}
```

## Current Pagination Scenarios

### Scenario 1: user sends `1000` addresses to sync bulk API

- client sends all `1000` in `requests`
- client sets `page=1&pageSize=200`
- server processes only the first `200`
- client repeats with `page=2`, `page=3`, and so on

This is request-slice pagination.

### Scenario 2: user sends `1000` addresses to async bulk API

- server creates a job
- server processes each item in background
- each item checks DB first and Nominatim second
- results are stored in the job
- client fetches results with `/api/bulk-jobs/:jobId/results?page=1&pageSize=200`

This is job-result pagination.


So current pagination covers:

- incoming sync bulk request pages
- async job result pages

It does not yet cover direct DB record listing.

## DB and Cache

## Dedup key

Records are deduplicated by:

```text
email + street + city + state + zip
```

### Cache behavior

- DB is checked before Nominatim
- cached hits return `source: "cache"`
- fresh lookups return `source: "nominatim"`
- imported Excel rows can later act as cache if the same unique key is requested

## MongoDB

Current active DB in this project is MongoDB.

Environment variables:

- `DB_CLIENT=mongodb`
- `MONGO_URI`
- `MONGO_DB_NAME`
- `MONGO_COLLECTION`

Default Mongo values from the project:

- `MONGO_URI=mongodb://127.0.0.1:27017`
- `MONGO_DB_NAME=locationMaster`
- `MONGO_COLLECTION=geocode_requests`

Mongo indexes created by the app/importer:

- unique: `(email, street, city, state, zip)`
- `email`
- `(latitude, longitude)`
- `created_at`

## PostgreSQL

PostgreSQL is also supported.

Environment variables:

- `DB_CLIENT=postgres`
- `DB_USER`
- `DB_HOST`
- `DB_NAME`
- `DB_PASSWORD`
- `DB_PORT`

Create schema:

```bash
psql -U geocoder_user -d locationMaster -f sql/setup.sql
```
```

## Nominatim Notes

Nominatim requires a valid identifying `User-Agent`.

Set:

- `APP_NAME`
- `APP_CONTACT`

Example:

```bash
APP_NAME=my-geocoder APP_CONTACT=team@example.com PORT=3000 npm start
```

For bulk workloads, keep concurrency low.

Recommended:

- `limit: 1` safest
- `limit: 2` only if you are carefully testing

## Example cURL

Single request:

```bash
curl -X POST http://localhost:3000/api/getCoordinate \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Manu",
    "email": "manu@example.com",
    "street": "200 N Spring St",
    "city": "Los Angeles",
    "state": "CA",
    "zip": "90012",
    "country": "United States"
  }'
```

Async bulk create:

```bash
curl -X POST http://localhost:3000/api/getCoordinatesBulkAsync \
  -H "Content-Type: application/json" \
  -d '{
    "limit": 1,
    "requests": [
      {
        "name": "Manu",
        "email": "manu@example.com",
        "street": "200 N Spring St",
        "city": "Los Angeles",
        "state": "CA",
        "zip": "90012",
        "country": "United States"
      },
      {
        "name": "Alex",
        "email": "alex@example.com",
        "street": "1 Dr Carlton B Goodlett Pl",
        "city": "San Francisco",
        "state": "CA",
        "zip": "94102",
        "country": "United States"
      }
    ]
  }'
```

Job status:

```bash
curl http://localhost:3000/api/bulk-jobs/YOUR_JOB_ID
```

Job results:

```bash
curl "http://localhost:3000/api/bulk-jobs/YOUR_JOB_ID/results?page=1&pageSize=200"
```
