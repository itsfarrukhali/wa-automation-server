import { randomUUID } from "node:crypto";
import mongoose from "mongoose";

const databaseName = `zario_test_${randomUUID().replaceAll("-", "")}`;

export const mochaHooks = {
  async beforeAll() {
    if (process.env.NODE_ENV !== "test" || !process.env.ZARIO_TEST_MONGODB_URI) {
      throw new Error("Isolated MongoDB requires test mode and ZARIO_TEST_MONGODB_URI.");
    }
    await mongoose.connect(process.env.ZARIO_TEST_MONGODB_URI, {
      dbName: databaseName,
      serverSelectionTimeoutMS: 15_000,
    });
    if (mongoose.connection.name !== databaseName) {
      throw new Error("Refusing to run tests outside the isolated database.");
    }
  },
  async afterAll() {
    if (mongoose.connection.readyState !== 1) return;
    try {
      if (mongoose.connection.name !== databaseName) {
        throw new Error("Refusing to drop a database the runner did not create.");
      }
      await mongoose.connection.dropDatabase();
    } finally {
      await mongoose.disconnect();
    }
  },
};
