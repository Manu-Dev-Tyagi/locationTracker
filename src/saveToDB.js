const { DB_CLIENT, pool, getMongoCollection } = require("./db");

async function saveToDB(data) {
  if (DB_CLIENT === "mongodb") {
    const collection = await getMongoCollection();
    await collection.updateOne(
      {
        email: data.email,
        street: data.street,
        city: data.city,
        state: data.state,
        zip: data.zip,
      },
      {
        $set: {
          name: data.name,
          status: data.status,
          latitude: data.latitude,
          longitude: data.longitude,
          display_name: data.displayName,
          type: data.type,
          country: data.country,
          source: data.source,
          query_used: data.queryUsed,
          created_at: new Date(),
        },
        $setOnInsert: {
          request_id: data.requestId,
        },
      },
      { upsert: true }
    );
    return;
  }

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
