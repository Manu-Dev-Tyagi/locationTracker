const pool = require("./db");

async function saveToDB(data) {
  const query = `
    INSERT INTO geocode_requests (
      request_id, name, email,
      status,
      latitude, longitude, display_name, type,
      street, city, state, zip, country,
      source, query_used
    ) VALUES (
      $1,$2,$3,
      $4,
      $5,$6,$7,$8,
      $9,$10,$11,$12,$13,
      $14,$15
    )
    ON CONFLICT (email, street, city, state, zip)
    DO UPDATE SET
      name = EXCLUDED.name,
      status = EXCLUDED.status,
      latitude = EXCLUDED.latitude,
      longitude = EXCLUDED.longitude,
      display_name = EXCLUDED.display_name,
      type = EXCLUDED.type,
      country = EXCLUDED.country,
      source = EXCLUDED.source,
      query_used = EXCLUDED.query_used,
      created_at = CURRENT_TIMESTAMP
  `;

  const values = [
    data.requestId,
    data.name,
    data.email,
    data.status,
    data.latitude,
    data.longitude,
    data.displayName,
    data.type,
    data.street,
    data.city,
    data.state,
    data.zip,
    data.country,
    data.source,
    data.queryUsed,
  ];

  await pool.query(query, values);
}

module.exports = saveToDB;
