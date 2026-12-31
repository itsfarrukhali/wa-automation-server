import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import sinon from "sinon";
import request from "supertest";
import express from "express";
import app from "../app.js";
import { createRuntimeState, createShutdownHandler, runtimeState } from "../src/lib/lifecycle.js";
import { createSchedulerWorker, publicSchedulerWorkerStatus } from "../src/workers/scheduler.worker.js";
import { checkReadiness } from "../src/services/readiness.service.js";
import { closeRealtimeBridge, subscribeToBusinessEvents } from "../src/services/realtime.service.js";

const logger = { info() {}, error() {} };
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
function stubShutdown(overrides = {}) {
  const calls = [];
  const options = {
    server: { close(done) { calls.push("http"); done(); }, closeIdleConnections() {}, closeAllConnections() { calls.push("force-close"); } },
    state: createRuntimeState(), logger, deadlineMs: 1000,
    stopWorker: async () => { calls.push("worker"); },
    closeRealtime: () => { calls.push("realtime"); },
    closeRedis: async () => { calls.push("redis"); },
    closeDatabase: async () => { calls.push("mongo"); },
    flushTelemetry: async () => { calls.push("telemetry"); },
    exit: (code) => calls.push(`exit-${code}`),
    ...overrides,
  };
  return { calls, options, shutdown: createShutdownHandler(options) };
}

describe("Runtime readiness and graceful shutdown", () => {
  afterEach(() => { sinon.restore(); closeRealtimeBridge(); });

  it("removes readiness immediately and closes dependencies only after worker drain", async () => {
    const worker = deferred();
    const fixture = stubShutdown({ stopWorker: () => worker.promise });
    const done = fixture.shutdown("SIGTERM");
    assert.equal(fixture.options.state.isDraining(), true);
    await Promise.resolve();
    assert.equal(fixture.calls.includes("mongo"), false);
    worker.resolve();
    assert.deepEqual(await done, { code: 0 });
    assert.deepEqual(fixture.calls, ["http", "realtime", "redis", "mongo", "telemetry", "exit-0"]);
  });

  it("handles repeated shutdown signals with a single cleanup and exit", async () => {
    const fixture = stubShutdown();
    const first = fixture.shutdown("SIGTERM");
    assert.equal(fixture.shutdown("SIGINT"), first);
    await first;
    assert.equal(fixture.calls.filter((call) => call === "worker").length, 1);
    assert.equal(fixture.calls.filter((call) => call.startsWith("exit-")).length, 1);
  });

  it("enforces a deadline for a stuck worker without later reporting success", async () => {
    const clock = sinon.useFakeTimers();
    const worker = deferred();
    const fixture = stubShutdown({ stopWorker: () => worker.promise, deadlineMs: 25_000 });
    const done = fixture.shutdown("SIGTERM");
    await clock.tickAsync(25_000);
    assert.deepEqual(await done, { code: 1 });
    assert.ok(fixture.calls.includes("force-close"));
    worker.resolve();
    await clock.tickAsync(1);
    assert.deepEqual(fixture.calls.filter((call) => call.startsWith("exit-")), ["exit-1"]);
  });

  it("reports cleanup failure without logging sensitive dependency errors", async () => {
    const errors = [];
    const fixture = stubShutdown({ closeRedis: async () => { throw new Error("redis://secret-password@private-host"); }, logger: { info() {}, error: (...args) => errors.push(args) } });
    assert.deepEqual(await fixture.shutdown("SIGTERM"), { code: 1 });
    assert.doesNotMatch(JSON.stringify(errors), /secret-password|private-host/);
    assert.ok(fixture.calls.includes("exit-1"));
  });

  it("draining readiness returns 503 while liveness still responds", async () => {
    sinon.stub(runtimeState, "isDraining").returns(true);
    const ready = await request(app).get("/api/ready");
    assert.equal(ready.status, 503);
    assert.equal(ready.body.data.checks.lifecycle, "draining");
    assert.equal((await request(app).get("/api/health")).status, 200);
  });

  it("finishes an in-flight real HTTP response and closes real SSE before database disconnect", async () => {
    const received = deferred();
    const testApp = express();
    testApp.get("/stream", (req, res) => subscribeToBusinessEvents({ businessId: "shutdown-test", req, res }));
    testApp.get("/slow", (_req, res) => received.resolve(res));
    const server = http.createServer(testApp);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const stream = await new Promise((resolve, reject) => { http.get(`${origin}/stream`, { agent: false }, resolve).on("error", reject); });
    stream.resume();
    const streamEnded = once(stream, "end");
    const slow = new Promise((resolve, reject) => {
      http.get(`${origin}/slow`, { agent: false }, (response) => {
        let body = "";
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => resolve(body));
        response.on("error", reject);
      }).on("error", reject);
    });
    const pendingResponse = await received.promise;
    let disconnected = false;
    const shutdown = createShutdownHandler({
      server, state: createRuntimeState(), logger, deadlineMs: 3000,
      stopWorker: async () => {}, closeRealtime: closeRealtimeBridge,
      closeRedis: async () => {}, closeDatabase: async () => { disconnected = true; }, exit: () => {},
    });
    try {
      const done = shutdown("SIGTERM");
      await streamEnded;
      assert.equal(disconnected, false);
      pendingResponse.end("saved");
      assert.equal(await slow, "saved");
      assert.deepEqual(await done, { code: 0 });
      assert.equal(disconnected, true);
    } finally { server.closeAllConnections(); server.close(); }
  });
});

describe("Scheduler worker lifecycle", () => {
  let clock;
  const config = { ENABLE_SCHEDULER_WORKER: "true", SCHEDULER_INTERVAL_SECONDS: 10, SCHEDULER_BATCH_LIMIT: 25, SCHEDULER_LOCK_SECONDS: 120 };
  beforeEach(() => { clock = sinon.useFakeTimers(); });
  afterEach(() => sinon.restore());

  it("does not expose other businesses or provider error details through tenant worker status", () => {
    const status = publicSchedulerWorkerStatus({ enabled: false, lastResult: { details: [{ businessId: "foreign-business" }] }, lastError: { message: "private provider credential" } });
    assert.equal(status.lastRunFailed, true);
    assert.doesNotMatch(JSON.stringify(status), /foreign-business|private provider|lastResult|lastError/);
  });

  it("cancels the initial delayed run when stopped during startup", async () => {
    let runs = 0;
    const worker = createSchedulerWorker({ config, logger, run: async () => { runs++; } });
    worker.start();
    await worker.stop();
    await clock.tickAsync(30_000);
    assert.equal(runs, 0);
    assert.equal(worker.status().running, false);
  });

  it("waits for its active run, skips overlap and prevents later sends while stopping", async () => {
    const pending = deferred();
    let runs = 0;
    const worker = createSchedulerWorker({ config, logger, run: () => { runs++; return pending.promise; } });
    worker.start();
    await clock.tickAsync(1000);
    assert.equal(runs, 1);
    assert.equal((await worker.runOnce()).reason, "worker_already_running");
    let finished = false;
    const stopped = worker.stop().then(() => { finished = true; });
    await clock.tickAsync(20_000);
    assert.equal(finished, false);
    assert.equal((await worker.runOnce()).reason, "worker_stopping");
    pending.resolve({ processed: 1 });
    await stopped;
    assert.equal(finished, true);
    assert.equal(runs, 1);
  });

  it("can restart after a completed stop without creating duplicate timers", async () => {
    let runs = 0;
    const worker = createSchedulerWorker({ config, logger, run: async () => { runs++; } });
    worker.start(); worker.start();
    await clock.tickAsync(1000);
    await worker.stop();
    worker.start(); worker.start();
    await clock.tickAsync(1000);
    assert.equal(runs, 2);
    await worker.stop();
    assert.equal(clock.countTimers(), 0);
  });

  it("releases its local running state after a failed run so a later tick can recover", async () => {
    let runs = 0;
    const worker = createSchedulerWorker({ config, logger, run: async () => { if (++runs === 1) throw new Error("temporary outage"); return { processed: 1 }; } });
    assert.equal((await worker.runOnce()).error, "temporary outage");
    assert.equal(worker.status().isRunning, false);
    assert.deepEqual(await worker.runOnce(), { processed: 1 });
    assert.equal(worker.status().lastError, null);
  });

  it("does not schedule notification work when explicitly disabled", async () => {
    const worker = createSchedulerWorker({ config: { ...config, ENABLE_SCHEDULER_WORKER: "false" }, logger, run: async () => { throw new Error("must not send"); } });
    assert.equal(worker.start(), null);
    await clock.tickAsync(30_000);
    assert.equal(clock.countTimers(), 0);
  });
});

describe("Bounded readiness probes", () => {
  afterEach(() => sinon.restore());
  const probe = (options = {}) => checkReadiness({ state: createRuntimeState(), mongoReady: () => true, redisConfigured: true, pingRedis: async () => true, ...options });

  it("reports configured dependency readiness without exposing internal addresses", async () => {
    assert.deepEqual(await probe(), { ready: true, checks: { lifecycle: "accepting", mongo: "connected", redis: "connected" } });
    assert.equal((await probe({ mongoReady: () => false })).ready, false);
  });

  it("bounds a hung Redis probe and handles a later rejected result", async () => {
    const clock = sinon.useFakeTimers();
    let reject;
    const pending = probe({ pingRedis: () => new Promise((_, no) => { reject = no; }) });
    await clock.tickAsync(2000);
    assert.deepEqual(await pending, { ready: false, checks: { lifecycle: "accepting", mongo: "connected", redis: "disconnected" } });
    reject(new Error("late dependency failure"));
    await clock.tickAsync(1);
    assert.equal(clock.countTimers(), 0);
  });

  it("does not echo a Redis connection failure into the public response", async () => {
    const result = await probe({ pingRedis: async () => { throw new Error("redis://private-secret@private-host"); } });
    assert.equal(result.ready, false);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  });

  it("does not probe Redis when it is unconfigured or the process is draining", async () => {
    const never = async () => { throw new Error("must not probe"); };
    assert.equal((await probe({ redisConfigured: false, pingRedis: never })).checks.redis, "not_configured");
    const state = createRuntimeState(); state.beginShutdown();
    assert.deepEqual(await probe({ state, pingRedis: never }), { ready: false, checks: { lifecycle: "draining" } });
  });

  it("does not advertise readiness if shutdown begins while the probe is in flight", async () => {
    const state = createRuntimeState();
    const pending = deferred();
    const result = probe({ state, pingRedis: () => pending.promise });
    state.beginShutdown(); pending.resolve(true);
    assert.deepEqual(await result, { ready: false, checks: { lifecycle: "draining" } });
  });
});
