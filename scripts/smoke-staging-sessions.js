import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const frontend = process.env.SMOKE_FRONTEND_URL;
const backend = process.env.SMOKE_BACKEND_URL;
if (frontend !== "https://zario-staging-web-el8p.onrender.com" || backend !== "https://zario-staging-api-el8p.onrender.com") throw new Error("Only confirmed isolated staging URLs are allowed");
const checks = [];
const sessions = [];
const pass = (name) => { checks.push(name); console.log(`PASS: ${name}`); };
async function call(path, { method = "GET", body, cookie, token, status = 200, origin = frontend } = {}) {
  const res = await fetch(`${origin}/api/v1${path}`, {
    method, signal: AbortSignal.timeout(90_000),
    headers: { "content-type": "application/json", "user-agent": "zario-session-qa/1.0", ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal(res.status, status, `${method} ${path} unexpected status`);
  const json = await res.json();
  return { data: json.data, headers: res.headers, cookie: (res.headers.get("set-cookie") || "").split(";", 1)[0] };
}
let success = false;
try {
  for (const path of ["/dashboard", "/dashboard/inbox", "/dashboard/customers", "/dashboard/bookings", "/dashboard/campaigns", "/onboarding/step-5"]) {
    const response = await fetch(`${frontend}${path}`, { redirect: "manual", signal: AbortSignal.timeout(90_000) });
    assert.equal(response.status, 307, path);
    const location = new URL(response.headers.get("location"), frontend);
    assert.equal(location.pathname, "/login");
    assert.equal(location.searchParams.get("next"), path);
    pass(`anonymous deep reload ${path} redirects to sign-in`);
  }
  for (const [label, email, password] of [
    ["A", process.env.SMOKE_EMAIL, process.env.SMOKE_PASSWORD],
    ["B", process.env.SMOKE_SECOND_EMAIL, process.env.SMOKE_SECOND_PASSWORD],
  ]) {
    assert.ok(email && password, `Owner ${label} credentials are required`);
    await call("/auth/refresh", { method: "POST", status: 401 });
    pass(`${label} missing session cookie cannot refresh`);
    await call("/auth/login", { method: "POST", body: { email }, status: 422 });
    pass(`${label} incomplete credentials are rejected before authentication`);
    const a = await call("/auth/login", { method: "POST", body: { email, password } });
    const owned = { label, token: a.data.accessToken, cookie: a.cookie };
    sessions.push(owned);
    assert.ok(owned.token && owned.cookie);
    assert.equal(a.data.user.isEmailVerified, true);
    const cookie = a.headers.get("set-cookie");
    for (const attribute of [/;\s*HttpOnly/i, /;\s*Secure/i, /Path=\/api\/v1\/auth/i]) assert.match(cookie, attribute);
    assert.ok(!a.data.refreshToken && !a.data.user.password && !a.data.user.refreshTokens);
    pass(`${label} verified login uses scoped Secure HttpOnly cookie without exposing stored credentials`);
    const direct = await call("/auth/me", { token: owned.token, origin: backend });
    const proxied = await call("/auth/me", { token: owned.token });
    assert.equal(direct.data.user.id, proxied.data.user.id);
    assert.equal(proxied.data.user.id, a.data.user.id);
    pass(`${label} direct API and frontend proxy retain the same authenticated identity`);
    const rotated = await call("/auth/refresh", { method: "POST", cookie: owned.cookie });
    assert.ok(rotated.data.accessToken && rotated.cookie && rotated.cookie !== owned.cookie);
    owned.token = rotated.data.accessToken;
    owned.cookie = rotated.cookie;
    const restored = await call("/auth/me", { token: owned.token });
    assert.equal(restored.data.user.id, a.data.user.id);
    pass(`${label} simulated reload rotates cookie and restores the same verified account`);
    const before = await call("/auth/sessions", { token: owned.token });
    for (const entry of before.data.sessions) {
      for (const forbidden of ["tokenHash", "refreshToken", "password"]) assert.equal(Object.hasOwn(entry, forbidden), false);
    }
    const b = await call("/auth/login", { method: "POST", body: { email, password } });
    const second = { label, token: b.data.accessToken, cookie: b.cookie };
    sessions.push(second);
    const during = await call("/auth/sessions", { token: owned.token });
    assert.equal(during.data.count, before.data.count + 1);
    pass(`${label} independent device session is listed without token material`);
    const logout = await call("/auth/logout", { method: "POST", cookie: second.cookie });
    second.cookie = null;
    assert.match(logout.headers.get("set-cookie"), /Expires=Thu, 01 Jan 1970|Max-Age=0/i);
    const after = await call("/auth/sessions", { token: owned.token });
    assert.equal(after.data.count, before.data.count);
    pass(`${label} single-device logout removes only the owned session and expires its cookie`);
    const stillValid = await call("/auth/refresh", { method: "POST", cookie: owned.cookie });
    owned.cookie = stillValid.cookie;
    owned.token = stillValid.data.accessToken;
    pass(`${label} the other signed-in device remains refreshable after single-device logout`);
    await call("/auth/logout", { method: "POST", cookie: owned.cookie });
    owned.cookie = null;
    await call("/auth/refresh", { method: "POST", status: 401 });
    pass(`${label} cleared-cookie session cannot be restored after logout`);
  }
  success = true;
} catch (error) {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
} finally {
  let cleanupFailures = 0;
  for (const owned of sessions) {
    if (!owned.cookie) continue;
    try { await call("/auth/logout", { method: "POST", cookie: owned.cookie }); owned.cookie = null; }
    catch { cleanupFailures++; console.error(`Cleanup failed for owner ${owned.label} QA session`); }
  }
  if (cleanupFailures) process.exitCode = 1;
  await mkdir("node_modules/.cache", { recursive: true });
  await writeFile("node_modules/.cache/staging-session-result.json", JSON.stringify({ success: success && !cleanupFailures, passed: checks.length, checks, cleanupFailures, testedAt: new Date().toISOString() }, null, 2));
  console.log(`${checks.length} checks passed; ${cleanupFailures} session cleanup failures`);
}
