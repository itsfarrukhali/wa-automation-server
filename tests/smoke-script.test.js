import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";

const execute = promisify(execFile);
const script = resolve("scripts/smoke-production.js");
const run = (overrides = {}, args = ["--staging"]) => execute(process.execPath, [script, ...args], {
  env: {
    ...process.env,
    DOTENV_CONFIG_PATH: resolve("tests/nonexistent-smoke.env"),
    SMOKE_FRONTEND_URL: "",
    SMOKE_BACKEND_URL: "",
    SMOKE_EMAIL: "qa@example.test",
    SMOKE_PASSWORD: "synthetic-password",
    ...overrides,
  },
  timeout: 10_000,
});

describe("Staging smoke runner", () => {
  it("fails before network access when staging URLs are missing", async () => {
    await assert.rejects(run(), (error) => {
      assert.match(error.stderr, /Staging smoke requires SMOKE_FRONTEND_URL/);
      return true;
    });
  });

  it("rejects the production deployment as a staging target", async () => {
    await assert.rejects(run({
      SMOKE_FRONTEND_URL: "https://zario-web.vercel.app",
      SMOKE_BACKEND_URL: "https://example.test",
    }), (error) => {
      assert.match(error.stderr, /must target separate staging deployments/);
      return true;
    });
  });

  it("does not permit a public-only run to satisfy staging acceptance", async () => {
    await assert.rejects(run({
      SMOKE_FRONTEND_URL: "https://frontend.example.test",
      SMOKE_BACKEND_URL: "https://backend.example.test",
    }, ["--staging", "--public-only"]), (error) => {
      assert.match(error.stderr, /requires authenticated checks/);
      return true;
    });
  });

  it("rotates the session, uses the renewed token, and logs out without replaying a revoked cookie", async () => {
    const calls = [];
    const server = createServer((req, res) => {
      calls.push({ path: req.url, method: req.method, cookie: req.headers.cookie, auth: req.headers.authorization });
      const json = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
      if (req.method === "OPTIONS") {
        res.writeHead(204, { "access-control-allow-origin": req.headers.origin }); return res.end();
      }
      if (req.url === "/api/health") return json(200, { data: { status: "healthy" } });
      if (req.url === "/api/ready") return json(200, { data: { checks: { mongo: "connected", redis: "connected" } } });
      if (req.url === "/api/v1/auth/login") {
        res.setHeader("set-cookie", "refreshToken=initial; HttpOnly; Path=/");
        return json(200, { data: { accessToken: "initial-access" } });
      }
      if (req.url === "/api/v1/auth/refresh") {
        if (!req.headers.cookie) return json(401, { success: false });
        if (req.headers.cookie !== "refreshToken=initial") return json(500, { success: false });
        res.setHeader("set-cookie", "refreshToken=rotated; HttpOnly; Path=/");
        return json(200, { data: { accessToken: "renewed-access" } });
      }
      if (req.url === "/api/v1/auth/logout") {
        if (req.headers.cookie !== "refreshToken=rotated") return json(500, { success: false });
        res.setHeader("set-cookie", "refreshToken=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/");
        return json(200, { success: true });
      }
      if (req.url === "/api/v1/auth/me") return req.headers.authorization === "Bearer renewed-access"
        ? json(200, { data: { user: { id: "qa-owner", role: "owner", isEmailVerified: true } } }) : json(401, { success: false });
      if (req.url === "/api/v1/business/whatsapp/status") return json(200, { data: { health: "healthy", tokenValid: true } });
      if (req.url === "/api/v1/whatsapp/templates") return json(200, { data: { templates: [] } });
      if (req.url.startsWith("/api/v1/messages/inbox")) return json(200, { data: { conversations: [] } });
      for (const collection of ["customers", "bookings", "services", "campaigns"]) {
        if (req.url.startsWith(`/api/v1/${collection}?`)) return json(200, { data: { [collection]: [] } });
      }
      if (req.url === "/api/v1/business/onboarding/status") return json(200, { data: { onboardingComplete: false } });
      if (req.url.startsWith("/api/v1/admin/users")) return json(403, { success: false });
      if (req.url.startsWith("/api/")) return json(404, { success: false });
      res.writeHead(200, { "content-type": "text/html" });
      res.end('<html>Zario Login Verify your email Confirm email Privacy Data Deletion<script src="/_next/static/qa.js"></script></html>');
    });
    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const result = await run({ SMOKE_FRONTEND_URL: origin, SMOKE_BACKEND_URL: origin });
      assert.match(result.stdout, /22 passed, 0 failed, 0 skipped/);
      assert.equal(calls.filter((call) => call.path === "/api/v1/auth/refresh").length, 2);
      assert.equal(calls.at(-1).cookie, undefined);
      calls.length = 0;
      const application = await run({ SMOKE_FRONTEND_URL: origin, SMOKE_BACKEND_URL: origin }, ["--staging", "--app-only"]);
      assert.match(application.stdout, /26 passed, 0 failed, 2 skipped/);
      assert.equal(calls.some((call) => call.path.includes("whatsapp")), false);
    } finally {
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  });
});
