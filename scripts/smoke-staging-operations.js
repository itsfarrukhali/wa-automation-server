import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const frontend = process.env.SMOKE_FRONTEND_URL;
const backend = process.env.SMOKE_BACKEND_URL;
if (frontend !== "https://zario-staging-web-el8p.onrender.com" || backend !== "https://zario-staging-api-el8p.onrender.com") throw new Error("Operational smoke is restricted to the confirmed staging URLs");
const checks = [];
const samples = [];
let cookie;
let success = false;
async function call(origin, path, { method = "GET", body, token, status = 200 } = {}) {
  const started = performance.now();
  const res = await fetch(`${origin}${path}`, {
    method, signal: AbortSignal.timeout(90_000),
    headers: { "content-type": "application/json", "user-agent": "zario-operations-smoke/1.0", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie && path.startsWith("/api/v1/auth/") ? { Cookie: cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  assert.equal(res.status, status, `${path} HTTP status`);
  return { json, headers: res.headers, durationMs: Math.round(performance.now() - started) };
}
const pass = (name) => { checks.push(name); console.log(`PASS: ${name}`); };
try {
  for (let index = 0; index < 3; index++) {
    const health = await call(backend, "/api/health");
    assert.equal(health.json.data.status, "healthy");
    const ready = await call(backend, "/api/ready");
    assert.equal(ready.json.data.checks.lifecycle, "accepting");
    assert.equal(ready.json.data.checks.mongo, "connected");
    assert.equal(ready.json.data.checks.redis, "connected");
    samples.push({ at: new Date().toISOString(), uptimeSeconds: health.json.data.uptime, healthMs: health.durationMs, readinessMs: ready.durationMs });
    pass(`probe ${index + 1}: liveness healthy, lifecycle accepting, MongoDB/Redis connected`);
  }
  await call(frontend, "/api/v1/auth/me", { status: 401 });
  pass("frontend API proxy preserves the unauthenticated guard");
  assert.ok(process.env.SMOKE_EMAIL && process.env.SMOKE_PASSWORD, "QA credentials are required");
  const login = await call(frontend, "/api/v1/auth/login", { method: "POST", body: { email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD } });
  cookie = (login.headers.get("set-cookie") || "").split(";", 1)[0];
  assert.ok(cookie.startsWith("refreshToken="));
  const worker = await call(frontend, "/api/v1/scheduler/worker/status", { token: login.json.data.accessToken });
  assert.equal(worker.json.data.enabled, false);
  assert.equal(worker.json.data.running, false);
  assert.equal(worker.json.data.isRunning, false);
  assert.equal(worker.json.data.stopping, false);
  pass("staging notification worker stays disabled and idle after restart");
  success = true;
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
} finally {
  let cleanupSucceeded = !cookie;
  if (cookie) {
    try { await call(frontend, "/api/v1/auth/logout", { method: "POST" }); cleanupSucceeded = true; }
    catch { console.error("FAIL: QA session cleanup"); process.exitCode = 1; }
  }
  await mkdir("node_modules/.cache", { recursive: true });
  await writeFile("node_modules/.cache/staging-operations-result.json", JSON.stringify({ success: success && cleanupSucceeded, passed: checks.length, checks, samples, cleanupSucceeded, testedAt: new Date().toISOString() }, null, 2));
  console.log(`${checks.length} checks passed; session cleanup=${cleanupSucceeded}`);
  console.log("Latency samples are request observations; an idle cold start is not assumed or forced.");
}
