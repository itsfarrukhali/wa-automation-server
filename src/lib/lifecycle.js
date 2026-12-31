// Readiness must become false before a retiring instance starts cleanup.
export const createRuntimeState = () => {
  let draining = false;
  return {
    isDraining: () => draining,
    beginShutdown: () => { draining = true; },
  };
};
export const runtimeState = createRuntimeState();

export const createShutdownHandler = ({
  server, state = runtimeState, stopWorker, closeRealtime,
  closeRedis, closeDatabase, flushTelemetry = async () => {},
  exit = (code) => process.exit(code), logger = console, deadlineMs = 25_000,
}) => {
  let completion;
  return (signal) => {
    if (completion) return completion;
    state.beginShutdown();
    logger.info("shutdown_started", { signal, deadlineMs });
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Shutdown deadline exceeded")), deadlineMs);
    });
    // Retain dependencies until both HTTP and the scheduler finish using them.
    const httpClosed = new Promise((resolve, reject) => {
      server.close((error) => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve());
      server.closeIdleConnections?.();
    });
    const cleanup = async () => {
      const workerStopped = stopWorker();
      closeRealtime(); // end SSE streams so HTTP draining can finish
      await Promise.all([httpClosed, workerStopped]);
      await closeRedis();
      await closeDatabase();
      await flushTelemetry();
    };
    completion = Promise.race([Promise.resolve().then(cleanup), deadline])
      .then(() => {
        logger.info("shutdown_complete", { signal });
        exit(0);
        return { code: 0 };
      }, (error) => {
        server.closeAllConnections?.();
        logger.error("shutdown_failed", { signal, reason: error.message === "Shutdown deadline exceeded" ? "deadline_exceeded" : "cleanup_failed" });
        exit(1);
        return { code: 1 };
      }).finally(() => clearTimeout(timer));
    return completion;
  };
};
