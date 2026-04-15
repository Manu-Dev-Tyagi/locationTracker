const fs = require("fs");
const path = require("path");

function loadEnvFile() {
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;

    const key = trimmed.slice(0, idx).trim();
    const rawValue = trimmed.slice(idx + 1).trim();
    const unquoted =
      (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
      (rawValue.startsWith("'") && rawValue.endsWith("'"))
        ? rawValue.slice(1, -1)
        : rawValue;

    if (!(key in process.env)) {
      process.env[key] = unquoted;
    }
  }
}

loadEnvFile();

const http = require("http");
const { randomUUID } = require("crypto");
const getFromDB = require("./getFromDB");
const saveToDB = require("./saveToDB");
const { DB_CLIENT } = require("./db");

const PORT = process.env.PORT || 3000;

const APP_NAME = process.env.APP_NAME || "manu-geocoder";
const APP_CONTACT = process.env.APP_CONTACT || "manu@gmail.com";

console.log("Booting geocoder server...");
console.log(`DB client: ${DB_CLIENT}`);

// ---- helper ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// ---- NOMINATIM CALL ----
async function requestNominatim(query) {
  const params = new URLSearchParams({
    q: query,
    format: "jsonv2",
    limit: "1",
    addressdetails: "1",
  });

  const url = `https://nominatim.openstreetmap.org/search?${params.toString()}`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": `${APP_NAME}/1.0 (${APP_CONTACT})`,
      "Accept": "application/json",
      "Accept-Language": "en",
    },
  });

  const text = await res.text();
  let data = [];

  try {
    data = JSON.parse(text);
  } catch {
    console.log("Parse error:", text);
  }

  return { ok: res.ok, data };
}

// ---- HANDLER ----
async function handleGetCoordinate(req, res) {
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;

    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return send(res, 400, { error: "Invalid JSON" });
    }

    const {
      name,
      email,
      street,
      city,
      state,
      zip,
      postalCode,
      country,
    } = body;

    // ---- VALIDATION ----
    if (!name || !email) {
      return send(res, 400, {
        error: "Missing user info (name, email required)",
      });
    }

    if (!isValidEmail(email)) {
      return send(res, 400, {
        error: "Invalid email format",
      });
    }

    if (!street && !city) {
      return send(res, 400, {
        error: "Provide at least street or city",
      });
    }

    const requestId = randomUUID();

    const normalizedStreet = String(street || "").trim();
    const normalizedCity = String(city || "").trim();
    const normalizedState = String(state || "").trim();
    const c = String(country || "USA").trim();
    const z = String(zip || postalCode || "").trim();

    // ---- CACHE CHECK (DB-FIRST) ----
    const cached = await getFromDB({
      email,
      street: normalizedStreet,
      city: normalizedCity,
      state: normalizedState,
      zip: z,
    });

    if (cached) {
      console.log(`[${requestId}] CACHE HIT`);
      return send(res, 200, {
        requestId,
        name,
        email,
        status: cached.status || "Found",
        latitude: cached.latitude,
        longitude: cached.longitude,
        displayName: cached.display_name,
        type: cached.type,
        street: normalizedStreet,
        city: normalizedCity,
        state: normalizedState,
        zip: z,
        country: cached.country || c,
        source: "cache",
        queryUsed: cached.query_used,
        timestamp: new Date().toISOString(),
      });
    }

    const queries = [
      `${normalizedStreet}, ${normalizedCity}, ${normalizedState} ${z}, ${c}`,
      `${normalizedStreet}, ${normalizedCity}, ${normalizedState}, ${z}, ${c}`,
      `${normalizedStreet}, ${normalizedCity}, ${normalizedState}, ${c}`,
      `${normalizedCity}, ${normalizedState}, ${c}`,
    ];

    let top = null;
    let usedQuery = null;
    let lastTriedQuery = null;

    for (const q of queries) {
      console.log(`[${requestId}] Trying:`, q);
      lastTriedQuery = q;

      await sleep(1100);

      const resData = await requestNominatim(q);

      if (resData.ok && resData.data.length > 0) {
        top = resData.data[0];
        usedQuery = q;
        break;
      }
    }

    if (!top) {
      const notFoundObject = {
        requestId,
        name,
        email,
        status: "NF",
        latitude: null,
        longitude: null,
        displayName: null,
        type: null,
        street: normalizedStreet,
        city: normalizedCity,
        state: normalizedState,
        zip: z,
        country: c,
        source: "nominatim",
        queryUsed: lastTriedQuery,
        message: "Coordinate not found",
        timestamp: new Date().toISOString(),
      };

      await saveToDB(notFoundObject);
      return send(res, 404, notFoundObject);
    }

    const responseObject = {
      requestId,
      status: "Found",

      // user
      name,
      email,

      // coordinates
      latitude: Number(top.lat),
      longitude: Number(top.lon),
      displayName: top.display_name,
      type: top.type,

      // input
      street: normalizedStreet,
      city: normalizedCity,
      state: normalizedState,
      zip: z,
      country: c,

      // metadata
      source: "nominatim",
      queryUsed: usedQuery,
      timestamp: new Date().toISOString(),
    };

    await saveToDB(responseObject);

    return send(res, 200, responseObject);
  } catch (err) {
    return send(res, 500, {
      error: "Server error",
      details: err.message,
    });
  }
}

// ---- SERVER ----
const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && req.url === "/api/getCoordinate") {
    return handleGetCoordinate(req, res);
  }

  return send(res, 404, { error: "Not found" });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});