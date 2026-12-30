import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import app from "../app.js";
import User from "../src/models/user.model.js";
import Business from "../src/models/business/business.model.js";
import Category from "../src/models/common/categorySchema.js";
import SavedReply from "../src/models/savedReply.model.js";

let mongod;
let ownsConnection = false;
before(async () => {
  if (mongoose.connection.readyState !== 1) {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    ownsConnection = true;
  }
  await Category.findOneAndUpdate({ name: "salon" }, { $set: { name: "salon", isActive: true } }, { upsert: true });
  await SavedReply.init();
});
after(async () => { if (ownsConnection) { await mongoose.disconnect(); await mongod.stop(); } });
beforeEach(async () => { await Promise.all([SavedReply.deleteMany({}), Business.deleteMany({}), User.deleteMany({})]); });

async function createBusiness(suffix) {
  const owner = await User.create({ email: `owner${suffix}@test.com`, username: `owner${suffix}`, password: "Password123!", name: "Owner", role: "owner", isEmailVerified: true, consentToDataProcessing: true });
  const business = await Business.create({ name: `Salon ${suffix}`, type: "salon", ownerId: owner._id });
  owner.businessId = business._id;
  await owner.save();
  return { owner, business };
}
const auth = (user) => `Bearer ${user.generateAuthToken()}`;

describe("Saved replies API", () => {
  it("supports tenant-scoped create, edit, list and delete", async () => {
    const first = await createBusiness("one");
    const second = await createBusiness("two");
    const created = await request(app).post("/api/v1/saved-replies").set("Authorization", auth(first.owner)).send({ shortcut: "Timing", text: "Open at 10" });
    assert.equal(created.status, 201);
    const id = created.body.data.reply._id;
    assert.equal(created.body.data.reply.shortcut, "timing");
    const duplicate = await request(app).post("/api/v1/saved-replies").set("Authorization", auth(first.owner)).send({ shortcut: "timing", text: "Again" });
    assert.equal(duplicate.status, 409);
    const foreignList = await request(app).get("/api/v1/saved-replies").set("Authorization", auth(second.owner));
    assert.equal(foreignList.body.data.replies.length, 0);
    const foreignEdit = await request(app).put(`/api/v1/saved-replies/${id}`).set("Authorization", auth(second.owner)).send({ shortcut: "other", text: "Other" });
    assert.equal(foreignEdit.status, 404);
    const edited = await request(app).put(`/api/v1/saved-replies/${id}`).set("Authorization", auth(first.owner)).send({ shortcut: "hours", text: "Open at 11" });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.data.reply.shortcut, "hours");
    assert.equal((await request(app).delete(`/api/v1/saved-replies/${id}`).set("Authorization", auth(first.owner))).status, 200);
  });

  it("allows staff to list replies but restricts management and validates input", async () => {
    const { owner, business } = await createBusiness("staff");
    const staff = await User.create({ email: "staff@test.com", username: "stafftest", password: "Password123!", name: "Staff", role: "staff", businessId: business._id, isEmailVerified: true, consentToDataProcessing: true });
    await request(app).post("/api/v1/saved-replies").set("Authorization", auth(owner)).send({ shortcut: "hello", text: "Hello" });
    const list = await request(app).get("/api/v1/saved-replies").set("Authorization", auth(staff));
    assert.equal(list.status, 200);
    assert.equal(list.body.data.replies.length, 1);
    assert.equal((await request(app).post("/api/v1/saved-replies").set("Authorization", auth(staff)).send({ shortcut: "x", text: "x" })).status, 403);
    assert.equal((await request(app).post("/api/v1/saved-replies").set("Authorization", auth(owner)).send({ shortcut: "bad space", text: "hello" })).status, 422);
  });
});
