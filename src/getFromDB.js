const pool = require("./db");

async function getFromDB({ street, city, state, zip, email }) {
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
