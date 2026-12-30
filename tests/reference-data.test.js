import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import sinon from "sinon";
import app from "../app.js";
import { env } from "../src/lib/env.js";
import connectToDB from "../src/config/db.js";
import Category from "../src/models/common/categorySchema.js";
import City from "../src/models/common/citySchema.js";
import { ensureReferenceData } from "../src/services/referenceData.service.js";

describe("Fresh database bootstrap", () => {
  let mongod;
  let originalUri;
  let originalDatabase;

  before(async () => {
    if (mongoose.connection.readyState === 1) return;
    mongod = await MongoMemoryServer.create();
    originalUri = env.MONGODB_URI;
    originalDatabase = env.MONGODB_DB_NAME;
    env.MONGODB_URI = mongod.getUri("test");
    env.MONGODB_DB_NAME = "zario_reference_qa";
    await connectToDB();
  });

  after(async () => {
    if (!mongod) return;
    await mongoose.disconnect();
    await mongod.stop();
    env.MONGODB_URI = originalUri;
    env.MONGODB_DB_NAME = originalDatabase;
  });

  it("uses the explicitly selected database instead of the URI default", async function () {
    if (!mongod) this.skip();
    assert.equal(mongoose.connection.name, "zario_reference_qa");
    await ensureReferenceData();
    const defaultDatabase = await mongoose.createConnection(mongod.getUri("test")).asPromise();
    try {
      assert.equal(await defaultDatabase.collection("categories").countDocuments(), 0);
      assert.equal(await defaultDatabase.collection("cities").countDocuments(), 0);
    } finally {
      await defaultDatabase.close();
    }
  });

  it("initializes every supported business category and city", async () => {
    await ensureReferenceData();
    assert.equal(await Category.countDocuments(), Category.schema.path("name").enumValues.length);
    assert.equal(await City.countDocuments(), City.schema.path("name").enumValues.length);
    assert.equal((await Category.findOne({ name: "barber_shop" })).isActive, true);
    assert.equal((await City.findOne({ name: "Lahore" })).province, "Punjab");
  });

  it("preserves disabled references, customized details and timestamps on repeated startup", async () => {
    await Category.updateOne({ name: "gym" }, { $set: { isActive: false, displayName: "Custom Gym", description: "Keep this" } });
    await City.updateOne({ name: "Karachi" }, { $set: { isActive: false, serviceAvailable: false, postalCodes: ["custom"] } });
    const category = await Category.findOne({ name: "gym" }).lean();
    const city = await City.findOne({ name: "Karachi" }).lean();
    await ensureReferenceData();
    await ensureReferenceData();
    assert.deepEqual(await Category.findOne({ name: "gym" }).lean(), category);
    assert.deepEqual(await City.findOne({ name: "Karachi" }).lean(), city);
    assert.equal(await Category.countDocuments(), Category.schema.path("name").enumValues.length);
  });

  const probe = {
    email: "reference-probe@example.com", username: "reference_probe", password: "SyntheticProbe123!",
    name: "Reference Probe", businessName: "Reference Probe Salon", businessType: "salon",
    consentToDataProcessing: false,
  };

  it("accepts a seeded signup category while still rejecting absent consent without creating a user", async () => {
    const result = await request(app).post("/api/v1/auth/register").send(probe);
    assert.equal(result.status, 422);
    assert.equal(result.body.error.field, "consentToDataProcessing");
    assert.equal(await mongoose.connection.collection("users").countDocuments({ email: probe.email }), 0);
  });

  it("continues rejecting unknown signup categories", async () => {
    const result = await request(app).post("/api/v1/auth/register").send({ ...probe, businessType: "unknown_type" });
    assert.equal(result.status, 422);
    assert.equal(result.body.error.field, "businessType");
  });

  it("does not expose database privilege details through registration validation", async () => {
    const lookup = sinon.stub(Category, "findOne").rejects(new Error("not allowed to find on secret_database.categories"));
    try {
      const result = await request(app).post("/api/v1/auth/register").send(probe);
      assert.equal(result.status, 422);
      assert.equal(result.body.message, "Business types are temporarily unavailable. Please try again later.");
      assert.equal(JSON.stringify(result.body).includes("secret_database"), false);
    } finally {
      lookup.restore();
    }
  });
});
