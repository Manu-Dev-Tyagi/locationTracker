const DB_CLIENT = (process.env.DB_CLIENT || "mongodb").toLowerCase();

let pool = null;
if (DB_CLIENT === "postgres") {
  const { Pool } = require("pg");
  pool = new Pool({
    user: process.env.DB_USER || "geocoder_user",
    host: process.env.DB_HOST || "localhost",
    database: process.env.DB_NAME || "locationMaster",
    password: process.env.DB_PASSWORD || "manu321",
    port: Number(process.env.DB_PORT) || 5432,
  });
}

let mongoCollectionPromise = null;

async function getMongoCollection() {
  if (!mongoCollectionPromise) {
    mongoCollectionPromise = (async () => {
      const uri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017";
      const dbName = process.env.MONGO_DB_NAME || "locationMaster";
      const collectionName = process.env.MONGO_COLLECTION || "geocode_requests";
      const { MongoClient } = require("mongodb");

      const client = new MongoClient(uri);
      await client.connect();
      const collection = client.db(dbName).collection(collectionName);

      await collection.createIndex(
        { email: 1, street: 1, city: 1, state: 1, zip: 1 },
        { unique: true, name: "unique_user_location" }
      );
      await collection.createIndex({ email: 1 }, { name: "idx_email" });
      await collection.createIndex(
        { latitude: 1, longitude: 1 },
        { name: "idx_lat_lon" }
      );
      await collection.createIndex({ created_at: 1 }, { name: "idx_created_at" });

      return collection;
    })();
  }
  return mongoCollectionPromise;
}

module.exports = { DB_CLIENT, pool, getMongoCollection };
