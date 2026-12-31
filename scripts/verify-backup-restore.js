// Local-only recovery drill. No .env loading and no hosted database URI input.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { encryptArchive, decryptArchive } from "../src/utils/maintenance/backupVault.js";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join, dirname, basename, delimiter } from "node:path";
import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient, ObjectId, Decimal128 } from "mongodb";

const execute = promisify(execFile);
const database = "zario_backup_drill";
const guardDatabase = "zario_backup_guard";
const backupScript = resolve("scripts/backup-mongodb.js");
const restoreScript = resolve("scripts/restore-mongodb.js");
const toolsPath = process.env.MONGODB_TOOLS_BIN;
const childEnv = {
  ...process.env,
  PATH: toolsPath ? `${toolsPath}${delimiter}${process.env.PATH || ""}` : process.env.PATH,
  MONGODB_DB_NAME: database,
};
let source;
let target;
let sourceClient;
let targetClient;
let directory;

try {
  await execute("mongodump", ["--version"], { env: childEnv, timeout: 10_000 });
  await execute("mongorestore", ["--version"], { env: childEnv, timeout: 10_000 });
  directory = await mkdtemp(join(tmpdir(), "zario-backup-drill-"));
  source = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", dbName: database } });
  target = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", dbName: database } });
  sourceClient = await new MongoClient(source.getUri()).connect();
  targetClient = await new MongoClient(target.getUri()).connect();
  const sourceDb = sourceClient.db(database);
  const targetDb = targetClient.db(database);
  const customerId = new ObjectId();
  await sourceDb.collection("customers").insertMany([
    { _id: customerId, name: "Synthetic QA One", phone: "+19990000001", createdAt: new Date("2026-01-01T10:00:00Z") },
    { _id: new ObjectId(), name: "Synthetic QA Two", phone: "+19990000002", createdAt: new Date("2026-01-02T10:00:00Z") },
  ]);
  await sourceDb.collection("customers").createIndex({ phone: 1 }, { unique: true, name: "unique_customer_phone" });
  await sourceDb.collection("bookings").insertMany([
    { _id: new ObjectId(), customerId, amount: Decimal128.fromString("1200.50"), status: "completed" },
    { _id: new ObjectId(), customerId, amount: Decimal128.fromString("500.00"), status: "pending" },
  ]);
  await sourceClient.db(guardDatabase).collection("sentinel").insertOne({ _id: "source", value: "do-not-export" });
  await targetClient.db(guardDatabase).collection("sentinel").insertOne({ _id: "target", value: "do-not-touch" });
  await targetDb.collection("customers").insertOne({ _id: new ObjectId(), name: "Stale target fixture" });
  const expected = {};
  for (const collection of ["customers", "bookings"]) {
    expected[collection] = await sourceDb.collection(collection).find().sort({ _id: 1 }).toArray();
  }

  await execute(process.execPath, [backupScript], {
    cwd: directory, env: { ...childEnv, MONGODB_URI: source.getUri() }, timeout: 60_000,
  });
  const backups = await readdir(join(directory, "backups"));
  assert.equal(backups.length, 1);
  const dump = join(directory, "backups", backups[0]);
  assert.deepEqual(await readdir(dump), [database], "Backup must contain only the selected database");
  await execute(process.execPath, [restoreScript, dump, "--drop"], {
    cwd: directory, env: { ...childEnv, MONGODB_URI: target.getUri() }, timeout: 60_000,
  });
  for (const collection of ["customers", "bookings"]) {
    const restored = await targetDb.collection(collection).find().sort({ _id: 1 }).toArray();
    assert.deepEqual(restored, expected[collection], `${collection} BSON values must survive recovery`);
  }
  const phoneIndex = (await targetDb.collection("customers").listIndexes().toArray())
    .find((index) => index.name === "unique_customer_phone");
  assert.equal(phoneIndex?.unique, true);
  assert.deepEqual(await targetClient.db(guardDatabase).collection("sentinel").findOne({ _id: "target" }), {
    _id: "target", value: "do-not-touch",
  });
  console.log("PASS: local backup restored 2 customers and 2 bookings into a separate disposable MongoDB instance.");
  console.log("PASS: ObjectId, Date, Decimal128 and unique index preserved; stale target row removed.");
  console.log("PASS: only the selected database was exported/restored; unrelated database left unchanged.");
  const plainArchive = join(directory, "plain.archive.gz");
  const sealedArchive = join(directory, "sealed.zab");
  const openedArchive = join(directory, "opened.archive.gz");
  const encryptedDatabase = "zario_encrypted_drill";
  const vaultKey = randomBytes(32);
  await execute("mongodump", ["--uri", source.getUri(), "--db", database, `--archive=${plainArchive}`, "--gzip"], { env: childEnv, timeout: 60_000 });
  await encryptArchive(plainArchive, sealedArchive, vaultKey);
  await rm(plainArchive);
  await decryptArchive(sealedArchive, openedArchive, vaultKey);
  await execute("mongorestore", ["--uri", target.getUri(encryptedDatabase), `--archive=${openedArchive}`, "--gzip", "--nsInclude", `${database}.*`, "--nsFrom", `${database}.*`, "--nsTo", `${encryptedDatabase}.*`], { env: childEnv, timeout: 60_000 });
  for (const collection of ["customers", "bookings"]) {
    assert.deepEqual(await targetClient.db(encryptedDatabase).collection(collection).find().sort({ _id: 1 }).toArray(), expected[collection]);
  }
  assert.equal((await targetClient.db(encryptedDatabase).collection("customers").listIndexes().toArray()).find(index => index.name === "unique_customer_phone")?.unique, true);
  console.log("PASS: encrypted archive decrypted and restored into a separate namespace with BSON values and unique index preserved.");
} catch (error) {
  console.error(`Local recovery drill failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([sourceClient?.close(), targetClient?.close()]);
  await Promise.allSettled([source?.stop(), target?.stop()]);
  if (directory && dirname(directory) === resolve(tmpdir()) && basename(directory).startsWith("zario-backup-drill-")) {
    await rm(directory, { recursive: true, force: true });
  }
}
