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
const DEFAULT_BULK_LIMIT = 1;
const MAX_BULK_LIMIT = 2;
const DEFAULT_BULK_PAGE = 1;
const DEFAULT_BULK_PAGE_SIZE = 100;
const MAX_BULK_PAGE_SIZE = 250;
const BULK_JOB_RETENTION_MS =
  Number(process.env.BULK_JOB_RETENTION_MS) || 24 * 60 * 60 * 1000;
const bulkJobs = new Map();
const NOMINATIM_TIMEOUT_MS =
  Number(process.env.NOMINATIM_TIMEOUT_MS) || 15000;
/** Pause after each bulk row so total Nominatim traffic stays under 1 req/s (Nominatim policy). */
const NOMINATIM_BULK_ITEM_DELAY_MS =
  Number(process.env.NOMINATIM_BULK_ITEM_DELAY_MS) || 2000;

console.log("Booting geocoder server...");
console.log(`DB client: ${DB_CLIENT}`);

// ---- helper ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function createHttpError(status, message, options = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = options.code;
  error.details = options.details;
  return error;
}

function formatErrorResponse(err) {
  const payload = {
    error: err.status ? err.message : "Server error",
  };

  if (err.code) {
    payload.code = err.code;
  }

  if (err.details) {
    payload.details = err.details;
  } else if (!err.status && err.message) {
    payload.details = err.message;
  }

  return payload;
}

function sendError(res, err) {
  return send(res, err.status || 500, formatErrorResponse(err));
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getBulkPagination(payload, totalItems) {
  const page = normalizePositiveInteger(payload.page, DEFAULT_BULK_PAGE);
  const requestedPageSize = normalizePositiveInteger(
    payload.pageSize,
    DEFAULT_BULK_PAGE_SIZE
  );
  const pageSize = Math.min(requestedPageSize, MAX_BULK_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalItems);

  return {
    page: safePage,
    pageSize,
    totalPages,
    startIndex,
    endIndex,
    hasNextPage: safePage < totalPages,
    hasPrevPage: safePage > 1,
  };
}

function getJobStatusSummary(job) {
  return {
    jobId: job.jobId,
    status: job.status,
    totalRequests: job.totalRequests,
    processedCount: job.processedCount,
    successCount: job.successCount,
    notFoundCount: job.notFoundCount,
    errorCount: job.errorCount,
    limit: job.limit,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
  };
}

function createBulkJob(requests, limit) {
  const jobId = randomUUID();
  const now = new Date().toISOString();
  const job = {
    jobId,
    status: "queued",
    requests,
    results: new Array(requests.length),
    totalRequests: requests.length,
    processedCount: 0,
    successCount: 0,
    notFoundCount: 0,
    errorCount: 0,
    limit,
    createdAt: now,
    startedAt: null,
    completedAt: null,
  };

  bulkJobs.set(jobId, job);
  return job;
}

function finalizeBulkJob(job, status) {
  job.status = status;
  job.completedAt = new Date().toISOString();
}

function cleanupExpiredJobs() {
  const now = Date.now();
  for (const [jobId, job] of bulkJobs.entries()) {
    const completedAt = job.completedAt ? Date.parse(job.completedAt) : null;
    if (!completedAt) continue;

    if (now - completedAt > BULK_JOB_RETENTION_MS) {
      bulkJobs.delete(jobId);
    }
  }
}

const bulkJobCleanupTimer = setInterval(cleanupExpiredJobs, 60 * 60 * 1000);
bulkJobCleanupTimer.unref();

function getBulkJobResultsPage(job, payload) {
  const pagination = getBulkPagination(payload, job.results.length);
  return {
    ...getJobStatusSummary(job),
    page: pagination.page,
    pageSize: pagination.pageSize,
    totalPages: pagination.totalPages,
    hasNextPage: pagination.hasNextPage,
    hasPrevPage: pagination.hasPrevPage,
    nextPage: pagination.hasNextPage ? pagination.page + 1 : null,
    prevPage: pagination.hasPrevPage ? pagination.page - 1 : null,
    results: job.results.slice(pagination.startIndex, pagination.endIndex),
  };
}

async function parseJsonBody(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;

  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw createHttpError(400, "Invalid JSON", {
      code: "INVALID_JSON",
    });
  }
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validateBulkRequests(requests) {
  if (!Array.isArray(requests)) {
    throw createHttpError(400, "requests must be array", {
      code: "INVALID_REQUESTS_ARRAY",
    });
  }

  if (requests.length === 0) {
    throw createHttpError(400, "requests must not be empty", {
      code: "EMPTY_REQUESTS_ARRAY",
    });
  }
}

function buildItemError(err) {
  return {
    statusCode: err.status || 500,
    error: err.status ? err.message : "Server error",
    ...(err.code ? { code: err.code } : {}),
    ...(err.details
      ? { details: err.details }
      : err.status
        ? {}
        : err.message
          ? { details: err.message }
          : {}),
  };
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
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": `${APP_NAME}/1.0 (${APP_CONTACT})`,
        "Accept": "application/json",
        "Accept-Language": "en",
      },
      signal: controller.signal,
    });

    const text = await res.text();
    let data = [];

    try {
      data = text ? JSON.parse(text) : [];
    } catch {
      throw createHttpError(502, "Invalid response received from geocoding provider", {
        code: "NOMINATIM_INVALID_RESPONSE",
        details: {
          upstreamStatus: res.status,
        },
      });
    }

    if (!res.ok) {
      throw createHttpError(502, "Geocoding provider request failed", {
        code: "NOMINATIM_UPSTREAM_ERROR",
        details: {
          upstreamStatus: res.status,
          upstreamStatusText: res.statusText,
        },
      });
    }

    if (!Array.isArray(data)) {
      throw createHttpError(502, "Unexpected response received from geocoding provider", {
        code: "NOMINATIM_UNEXPECTED_PAYLOAD",
      });
    }

    return { ok: true, data };
  } catch (err) {
    if (err.name === "AbortError") {
      throw createHttpError(504, "Geocoding provider timed out", {
        code: "NOMINATIM_TIMEOUT",
        details: {
          timeoutMs: NOMINATIM_TIMEOUT_MS,
        },
      });
    }

    if (err.status) {
      throw err;
    }

    throw createHttpError(502, "Unable to reach geocoding provider", {
      code: "NOMINATIM_NETWORK_ERROR",
      details: err.message,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function processSingleRequest(body) {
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

  if (!name || !email) {
    throw createHttpError(400, "Missing user info (name, email required)", {
      code: "MISSING_REQUIRED_FIELDS",
    });
  }

  if (!isValidEmail(email)) {
    throw createHttpError(400, "Invalid email format", {
      code: "INVALID_EMAIL",
    });
  }

  if (!street && !city) {
    throw createHttpError(400, "Provide at least street or city", {
      code: "MISSING_LOCATION_FIELDS",
    });
  }

  const requestId = randomUUID();

  const normalizedStreet = String(street || "").trim();
  const normalizedCity = String(city || "").trim();
  const normalizedState = String(state || "").trim();
  const normalizedCountry = String(country || "USA").trim();
  const normalizedZip = String(zip || postalCode || "").trim();

  let cached = null;
  try {
    cached = await getFromDB({
      email,
      street: normalizedStreet,
      city: normalizedCity,
      state: normalizedState,
      zip: normalizedZip,
    });
  } catch (err) {
    throw createHttpError(503, "Unable to read from database cache", {
      code: "DB_READ_FAILED",
      details: err.message,
    });
  }

  if (cached) {
    console.log(`[${requestId}] CACHE HIT`);
    return {
      statusCode: 200,
      payload: {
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
        zip: normalizedZip,
        country: cached.country || normalizedCountry,
        source: "cache",
        queryUsed: cached.query_used,
        timestamp: new Date().toISOString(),
      },
    };
  }

  const queries = [
    `${normalizedStreet}, ${normalizedCity}, ${normalizedState} ${normalizedZip}, ${normalizedCountry}`,
    `${normalizedStreet}, ${normalizedCity}, ${normalizedState}, ${normalizedZip}, ${normalizedCountry}`,
    `${normalizedStreet}, ${normalizedCity}, ${normalizedState}, ${normalizedCountry}`,
    `${normalizedCity}, ${normalizedState}, ${normalizedCountry}`,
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
      zip: normalizedZip,
      country: normalizedCountry,
      source: "nominatim",
      queryUsed: lastTriedQuery,
      message: "Coordinate not found",
      timestamp: new Date().toISOString(),
    };

    try {
      await saveToDB(notFoundObject);
    } catch (err) {
      throw createHttpError(503, "Coordinates were processed but could not be saved", {
        code: "DB_WRITE_FAILED",
        details: err.message,
      });
    }
    return {
      statusCode: 404,
      payload: notFoundObject,
    };
  }

  const responseObject = {
    requestId,
    status: "Found",
    name,
    email,
    latitude: Number(top.lat),
    longitude: Number(top.lon),
    displayName: top.display_name,
    type: top.type,
    street: normalizedStreet,
    city: normalizedCity,
    state: normalizedState,
    zip: normalizedZip,
    country: normalizedCountry,
    source: "nominatim",
    queryUsed: usedQuery,
    timestamp: new Date().toISOString(),
  };

  try {
    await saveToDB(responseObject);
  } catch (err) {
    throw createHttpError(503, "Coordinates were found but could not be saved", {
      code: "DB_WRITE_FAILED",
      details: err.message,
    });
  }

  return {
    statusCode: 200,
    payload: responseObject,
  };
}

async function processBatch(requests, _limit = DEFAULT_BULK_LIMIT) {
  const results = new Array(requests.length);
  let index = 0;
  // Nominatim allows ~1 request/s; never run multiple bulk workers — they share one provider.
  const workerCount = 1;

  async function worker() {
    while (index < requests.length) {
      const currentIndex = index++;
      const currentRequest = requests[currentIndex];

      try {
        const result = await processSingleRequest(currentRequest);
        results[currentIndex] = {
          statusCode: result.statusCode,
          ...result.payload,
        };
      } catch (err) {
        results[currentIndex] = buildItemError(err);
      }

      await sleep(NOMINATIM_BULK_ITEM_DELAY_MS);
    }
  }

  const workers = Array.from({ length: workerCount }, () => worker());
  await Promise.all(workers);

  return results;
}

async function runBulkJob(job) {
  job.status = "processing";
  job.startedAt = new Date().toISOString();

  let index = 0;
  // Same as processBatch: one Nominatim stream for the whole job.
  const workerCount = 1;

  async function worker() {
    while (index < job.requests.length) {
      const currentIndex = index++;
      const currentRequest = job.requests[currentIndex];

      try {
        const result = await processSingleRequest(currentRequest);
        const payload = {
          statusCode: result.statusCode,
          ...result.payload,
        };

        job.results[currentIndex] = payload;
        if (result.statusCode === 200) {
          job.successCount += 1;
        } else if (result.statusCode === 404) {
          job.notFoundCount += 1;
        } else {
          job.errorCount += 1;
        }
      } catch (err) {
        job.results[currentIndex] = buildItemError(err);
        job.errorCount += 1;
      }

      job.processedCount += 1;
      await sleep(NOMINATIM_BULK_ITEM_DELAY_MS);
    }
  }

  try {
    const workers = Array.from({ length: workerCount }, () => worker());
    await Promise.all(workers);
    finalizeBulkJob(job, "completed");
  } catch (err) {
    console.error(`[${job.jobId}] Bulk job failed`, err);
    finalizeBulkJob(job, "failed");
  }
}

// ---- HANDLER ----
async function handleGetCoordinate(req, res) {
  try {
    const body = await parseJsonBody(req);
    const result = await processSingleRequest(body);
    return send(res, result.statusCode, result.payload);
  } catch (err) {
    return sendError(res, err);
  }
}

async function handleGetCoordinatesBulk(req, res) {
  try {
    const body = await parseJsonBody(req);
    validateBulkRequests(body.requests);

    const pagination = getBulkPagination(body, body.requests.length);
    const pagedRequests = body.requests.slice(
      pagination.startIndex,
      pagination.endIndex
    );
    const limit = Math.min(
      normalizePositiveInteger(body.limit, DEFAULT_BULK_LIMIT),
      MAX_BULK_LIMIT
    );
    const results = await processBatch(pagedRequests, limit);

    return send(res, 200, {
      totalRequests: body.requests.length,
      processedCount: results.length,
      page: pagination.page,
      pageSize: pagination.pageSize,
      totalPages: pagination.totalPages,
      hasNextPage: pagination.hasNextPage,
      hasPrevPage: pagination.hasPrevPage,
      nextPage: pagination.hasNextPage ? pagination.page + 1 : null,
      prevPage: pagination.hasPrevPage ? pagination.page - 1 : null,
      limit,
      results,
    });
  } catch (err) {
    return sendError(res, err);
  }
}

async function handleCreateBulkJob(req, res) {
  try {
    const body = await parseJsonBody(req);
    validateBulkRequests(body.requests);

    const limit = Math.min(
      normalizePositiveInteger(body.limit, DEFAULT_BULK_LIMIT),
      MAX_BULK_LIMIT
    );
    const job = createBulkJob(body.requests, limit);
    void runBulkJob(job);

    return send(res, 202, {
      ...getJobStatusSummary(job),
      statusUrl: `/api/bulk-jobs/${job.jobId}`,
      resultsUrl: `/api/bulk-jobs/${job.jobId}/results`,
    });
  } catch (err) {
    return sendError(res, err);
  }
}

function handleGetBulkJobStatus(res, jobId) {
  const job = bulkJobs.get(jobId);
  if (!job) {
    return send(res, 404, { error: "Bulk job not found" });
  }

  return send(res, 200, {
    ...getJobStatusSummary(job),
    statusUrl: `/api/bulk-jobs/${job.jobId}`,
    resultsUrl: `/api/bulk-jobs/${job.jobId}/results`,
  });
}

function handleGetBulkJobResults(res, jobId, searchParams) {
  const job = bulkJobs.get(jobId);
  if (!job) {
    return send(res, 404, { error: "Bulk job not found" });
  }

  return send(
    res,
    200,
    getBulkJobResultsPage(job, {
      page: searchParams.get("page"),
      pageSize: searchParams.get("pageSize"),
    })
  );
}

// ---- SERVER ----
const server = http.createServer((req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && requestUrl.pathname === "/health") {
    return send(res, 200, { ok: true });
  }

  if (req.method === "POST" && requestUrl.pathname === "/api/getCoordinate") {
    return handleGetCoordinate(req, res);
  }

  if (
    req.method === "POST" &&
    requestUrl.pathname === "/api/getCoordinatesBulk"
  ) {
    return handleGetCoordinatesBulk(req, res);
  }

  if (
    req.method === "POST" &&
    requestUrl.pathname === "/api/getCoordinatesBulkAsync"
  ) {
    return handleCreateBulkJob(req, res);
  }

  if (req.method === "GET" && /^\/api\/bulk-jobs\/[^/]+$/.test(requestUrl.pathname)) {
    const jobId = requestUrl.pathname.split("/").pop();
    return handleGetBulkJobStatus(res, jobId);
  }

  if (
    req.method === "GET" &&
    /^\/api\/bulk-jobs\/[^/]+\/results$/.test(requestUrl.pathname)
  ) {
    const parts = requestUrl.pathname.split("/");
    const jobId = parts[3];
    return handleGetBulkJobResults(res, jobId, requestUrl.searchParams);
  }

  return send(res, 404, { error: "Not found" });
});

server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
