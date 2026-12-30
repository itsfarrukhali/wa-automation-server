import assert from "node:assert/strict";
import { env } from "../src/lib/env.js";
import { confirmManualPayment, createCheckoutIntent } from "../src/services/billing.service.js";

describe("Production checkout policy", () => {
  it("rejects demo checkout operations before looking up a business", async () => {
    const previousEnvironment = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      for (const operation of [createCheckoutIntent, confirmManualPayment]) {
        await assert.rejects(operation(undefined, {}), {
          statusCode: 403,
          message: /Self-service checkout is unavailable/,
        });
      }
    } finally {
      env.NODE_ENV = previousEnvironment;
    }
  });
});
