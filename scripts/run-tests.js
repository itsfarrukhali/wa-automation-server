import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

const testFiles = readdirSync(resolve("tests"))
  .filter((file) => file.endsWith(".test.js"))
  .sort()
  .map((file) => resolve("tests", file));

const testEnv = {
  ...process.env,
  NODE_ENV: "test",
  // Test suites intentionally make many requests from one in-memory client.
  // Keep rate-limit behaviour covered by dedicated middleware tests instead of
  // allowing request order to make otherwise unrelated suites flaky.
  RATE_LIMIT_ENABLED: "false",
  MONGODB_URI:
    process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zario-test",
  JWT_ACCESS_SECRET:
    process.env.JWT_ACCESS_SECRET || "test-access-secret-test-access-secret",
  JWT_REFRESH_SECRET:
    process.env.JWT_REFRESH_SECRET || "test-refresh-secret-test-refresh-secret",
  WEBHOOK_VERIFY_TOKEN:
    process.env.WEBHOOK_VERIFY_TOKEN || "test-webhook-token",
  WHATSAPP_ENCRYPTION_KEY:
    process.env.WHATSAPP_ENCRYPTION_KEY ||
    "12345678901234567890123456789012",
  GMAIL_USER: process.env.GMAIL_USER || "test@example.com",
  GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD || "test-password",
};

const mochaBin = resolve("node_modules", "mocha", "bin", "mocha.js");
const isolatedMongoArgs = process.env.ZARIO_TEST_MONGODB_URI
  ? ["--require", resolve("tests", "isolated-mongo.hooks.js")]
  : [];
let failedSuites = 0;

for (const testFile of testFiles) {
  console.log(`\n=== ${testFile.split(/[\\/]/).pop()} ===`);

  const result = spawnSync(
    process.execPath,
    [
      mochaBin,
      "--require",
      resolve("tests", "qa.hooks.js"),
      ...isolatedMongoArgs,
      "--experimental-vm-modules",
      "--timeout",
      isolatedMongoArgs.length ? "45000" : "15000",
      "--exit",
      testFile,
    ],
    {
      cwd: process.cwd(),
      env: testEnv,
      stdio: "inherit",
    },
  );

  if (result.status !== 0) {
    failedSuites++;
    if (result.error) console.error(result.error.message);
  }
}

console.log(`\n${testFiles.length - failedSuites}/${testFiles.length} test suites passed.`);
process.exitCode = failedSuites ? 1 : 0;
