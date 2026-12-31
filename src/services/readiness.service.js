// Keep readiness below the host's HTTP-probe timeout. Dependency errors and
// connection strings are never included in the public response.
export async function checkReadiness({ state, mongoReady, redisConfigured, pingRedis, timeoutMs = 2000 }) {
  const draining = () => ({ ready: false, checks: { lifecycle: "draining" } });
  if (state.isDraining()) return draining();
  let redisReady = !redisConfigured;
  if (redisConfigured) {
    let timer;
    try {
      redisReady = await Promise.race([
        Promise.resolve().then(pingRedis).then(Boolean),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
      ]);
    } catch { redisReady = false; }
    finally { clearTimeout(timer); }
  }
  if (state.isDraining()) return draining();
  const mongo = mongoReady();
  return {
    ready: mongo && redisReady,
    checks: {
      lifecycle: "accepting",
      mongo: mongo ? "connected" : "disconnected",
      redis: redisConfigured ? redisReady ? "connected" : "disconnected" : "not_configured",
    },
  };
}
