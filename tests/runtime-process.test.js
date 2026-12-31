import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient } from "mongodb";

// Windows kill(SIGTERM) terminates a process without delivering a POSIX signal.
// The real signal/actual server.js acceptance runs on the Linux Node 22 CI host.
(process.platform === "win32" ? describe.skip : describe)("Actual backend process restart on disposable MongoDB", function () {
  this.timeout(60_000);
  let mongo, client;
  const children = [];
  before(async () => {
    mongo = await MongoMemoryServer.create();
    client = new MongoClient(mongo.getUri());
    await client.connect();
    await client.db("runtime_qa").collection("qa_sentinel").insertOne({ _id: "restart-marker", value: "preserve" });
  });
  after(async () => {
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    await client?.close();
    await mongo?.stop();
  });
  async function start() {
    const reservation = createServer();
    reservation.listen(0, "127.0.0.1");
    await once(reservation, "listening");
    const port = reservation.address().port;
    await new Promise((done) => reservation.close(done));
    const child = spawn(process.execPath, ["server.js"], {
      cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "test", PORT: String(port), MONGODB_URI: mongo.getUri(), MONGODB_DB_NAME: "runtime_qa", REDIS_URL: "", ENABLE_SCHEDULER_WORKER: "false", RATE_LIMIT_ENABLED: "false", JWT_ACCESS_SECRET: "runtime-qa-access-key", JWT_REFRESH_SECRET: "runtime-qa-refresh-key", GMAIL_USER: "qa@example.com", GMAIL_APP_PASSWORD: "qa-only-placeholder" },
    });
    children.push(child);
    child.output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { child.output = (child.output + data).slice(-10_000); });
    for (let attempt = 0; attempt < 150; attempt++) {
      if (child.exitCode !== null) throw new Error(`QA server stopped before readiness: ${child.output}`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/ready`, { signal: AbortSignal.timeout(500) });
        if (response.status === 200) return child;
      } catch { /* wait for this local child's listener */ }
      await delay(100);
    }
    throw new Error("Local QA server did not become ready");
  }
  async function stop(child, signal) {
    const stopped = once(child, "exit");
    child.kill(signal);
    const result = await Promise.race([stopped, delay(10_000).then(() => { throw new Error("QA server failed to stop within ten seconds"); })]);
    assert.equal(result[0], 0, child.output);
    assert.match(child.output, /shutdown_complete/);
    assert.doesNotMatch(child.output, /shutdown_failed/);
  }
  it("handles SIGTERM and SIGINT on real server instances and preserves database state across restart", async () => {
    await stop(await start(), "SIGTERM");
    const second = await start();
    assert.equal((await client.db("runtime_qa").collection("qa_sentinel").findOne({ _id: "restart-marker" })).value, "preserve");
    await stop(second, "SIGINT");
  });
});
