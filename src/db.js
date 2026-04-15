const { Pool } = require("pg");

const pool = new Pool({
  user: process.env.DB_USER || "geocoder_user",
  host: process.env.DB_HOST || "localhost",
  database: process.env.DB_NAME || "locationMaster",
  password: process.env.DB_PASSWORD || "manu321",
  port: Number(process.env.DB_PORT) || 5432,
});

module.exports = pool;
