import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

const execute = promisify(execFile);

describe("Mongo maintenance database scope", () => {
  let directory;
  let preload;
  let capture;
  let dump;
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), "zario-maintenance-"));
    preload = join(directory, "capture-spawn.mjs");
    capture = join(directory, "arguments.json");
    dump = join(directory, "dump");
    await mkdir(dump);
    // Exercise each real CLI entry point but never run database tools or access storage.
    await writeFile(preload, `
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { EventEmitter } from 'node:events';
      import { writeFileSync } from 'node:fs';
      childProcess.spawn = (command, args) => {
        writeFileSync(process.env.ZARIO_CAPTURE, JSON.stringify({command, args}));
        const child = new EventEmitter();
        setImmediate(() => child.emit('close', 0));
        return child;
      };
      syncBuiltinESMExports();
    `);
  });
  after(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });
  const run = (script, args = [], database = "zario_staging") => execute(process.execPath, [
    "--import", pathToFileURL(preload).href, resolve("scripts", script), ...args,
  ], {
    cwd: directory,
    env: { ...process.env, MONGODB_URI: "mongodb://127.0.0.1:27017", MONGODB_DB_NAME: database, ZARIO_CAPTURE: capture },
    timeout: 5_000,
  });

  it("backs up only the explicit application database", async () => {
    await run("backup-mongodb.js");
    const invocation = JSON.parse(await readFile(capture, "utf8"));
    assert.equal(invocation.command, "mongodump");
    assert.equal(invocation.args[invocation.args.indexOf("--db") + 1], "zario_staging");
    assert.ok(invocation.args.includes("--config"));
    assert.ok(!invocation.args.some(value => value.includes("mongodb://")));
  });

  it("restricts restore and drop operations to the selected database namespace", async () => {
    await run("restore-mongodb.js", [dump, "--drop"]);
    const invocation = JSON.parse(await readFile(capture, "utf8"));
    assert.equal(invocation.command, "mongorestore");
    assert.equal(invocation.args[invocation.args.indexOf("--nsInclude") + 1], "zario_staging.*");
    assert.ok(invocation.args.includes("--drop"));
    assert.ok(invocation.args.includes("--config"));
    assert.ok(!invocation.args.includes("--uri"));
  });

  it("rejects database names that would broaden the restore namespace", async () => {
    await assert.rejects(run("restore-mongodb.js", [dump, "--drop"], "*"), (error) => {
      assert.match(error.stderr, /without namespace wildcards/);
      return true;
    });
  });
});
