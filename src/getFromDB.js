const { DB_CLIENT, pool, getMongoCollection } = require("./db");

async function getFromDB({ street, city, state, zip, email }) {
  if (DB_CLIENT === "mongodb") {
    const collection = await getMongoCollection();
    return collection.findOne({ email, street, city, state, zip });
  }

  const query = `
    SELECT *
    FROM geocode_requests
    WHERE email = $1
      AND street = $2
      AND city = $3
      AND state = $4
      AND zip = $5
    LIMIT 1
  `;

  const values = [email, street, city, state, zip];
  const res = await pool.query(query, values);
  return res.rows[0] || null;
}

module.exports = getFromDB;
