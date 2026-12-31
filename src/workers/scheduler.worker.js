import { env } from "../lib/env.js";
import { randomUUID } from "node:crypto";
import { runScheduledMessagesAcrossBusinesses } from "../services/scheduler.service.js";

export function createSchedulerWorker({
  config = env,
  run = runScheduledMessagesAcrossBusinesses,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  logger = console,
} = {}) {
  let intervalHandle = null;
  const owner = `scheduler-worker-${process.pid}-${randomUUID()}`;
  let startupHandle = null;
  let activeRun = null;
  let stopping = false;
  let lastRun = null;
  let lastResult = null;
  let lastError = null;
  const enabled = () => config.ENABLE_SCHEDULER_WORKER === true || config.ENABLE_SCHEDULER_WORKER === "true";

  const status = () => ({
    enabled: enabled(), running: Boolean(intervalHandle), isRunning: Boolean(activeRun), stopping,
    intervalSeconds: config.SCHEDULER_INTERVAL_SECONDS,
    batchLimit: config.SCHEDULER_BATCH_LIMIT,
    lastRun, lastResult, lastError,
  });

  const runOnce = () => {
    if (stopping) return Promise.resolve({ skipped: true, reason: "worker_stopping" });
    if (activeRun) return Promise.resolve({ skipped: true, reason: "worker_already_running" });
    lastRun = new Date();
    lastError = null;
    const pending = Promise.resolve().then(() => run({
      type: "all", limit: config.SCHEDULER_BATCH_LIMIT,
      lockSeconds: config.SCHEDULER_LOCK_SECONDS,
      owner,
    })).then((result) => {
      lastResult = result;
      return result;
    }).catch((error) => {
      lastError = { message: error.message, at: new Date() };
      logger.error("[scheduler-worker] run failed:", error.message);
      return { skipped: false, error: error.message };
    }).finally(() => {
      if (activeRun === pending) activeRun = null;
    });
    activeRun = pending;
    return pending;
  };

  const start = () => {
    if (!enabled()) { logger.info("[scheduler-worker] disabled"); return null; }
    if (intervalHandle) return intervalHandle;
    if (activeRun) return null;
    stopping = false;
    const seconds = Number(config.SCHEDULER_INTERVAL_SECONDS);
    const intervalMs = Math.max(Number.isFinite(seconds) ? seconds : 60, 10) * 1000;
    logger.info(`[scheduler-worker] enabled; running every ${intervalMs / 1000}s`);
    startupHandle = timers.setTimeout(() => { startupHandle = null; void runOnce(); }, 1000);
    intervalHandle = timers.setInterval(() => { void runOnce(); }, intervalMs);
    return intervalHandle;
  };

  const stop = () => {
    stopping = true;
    if (startupHandle) timers.clearTimeout(startupHandle);
    if (intervalHandle) timers.clearInterval(intervalHandle);
    startupHandle = null;
    intervalHandle = null;
    return activeRun || Promise.resolve();
  };
  return { start, stop, runOnce, status };
}

const worker = createSchedulerWorker();
export const publicSchedulerWorkerStatus = (status) => ({
  enabled: status.enabled, running: status.running, isRunning: status.isRunning,
  stopping: status.stopping, intervalSeconds: status.intervalSeconds,
  lastRun: status.lastRun, lastRunFailed: Boolean(status.lastError),
});
export const getSchedulerWorkerStatus = worker.status;
export const runSchedulerWorkerOnce = worker.runOnce;
export const startSchedulerWorker = worker.start;
export const stopSchedulerWorker = worker.stop;
