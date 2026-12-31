import app from "./app.js";
import http from "http";
import mongoose from "mongoose";
import connectToDB from "./src/config/db.js";
import { env } from "./src/lib/env.js";
import {
  startSchedulerWorker,
  stopSchedulerWorker,
} from "./src/workers/scheduler.worker.js";
import { closeRedis } from "./src/lib/redis.js";
import { closeRealtimeBridge } from "./src/services/realtime.service.js";
import * as Sentry from "@sentry/node";
import { ensureReferenceData } from "./src/services/referenceData.service.js";
import { createShutdownHandler, runtimeState } from "./src/lib/lifecycle.js";
import logger from "./src/lib/logger.js";

const PORT = env.PORT;

const startServer = async () => {
  try {
    await connectToDB();
    await ensureReferenceData();

    const server = http.createServer(app);

    server.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      if (!runtimeState.isDraining()) startSchedulerWorker();
    });

    const shutdown = createShutdownHandler({
      server,
      stopWorker: stopSchedulerWorker,
      closeRealtime: closeRealtimeBridge,
      closeRedis,
      closeDatabase: () => mongoose.disconnect(),
      flushTelemetry: () => Sentry.flush(2_000),
      logger,
    });

    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));
  } catch (err) {
    Sentry.captureException(err);
    await Sentry.flush(2_000);
    console.error("Failed to start server:", err.message);
    process.exit(1);
  }
};

startServer();
