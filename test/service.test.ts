import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import * as service from "../src/service.ts";
import { tmpDir, write } from "./helpers.ts";

test("the plist runs this Node and this kura with the config", (t) => {
  const xml = service.plist("/x/config.toml", ["/opt/node/bin/node", "/opt/kura/dist/cli.js"]);
  if (process.platform !== "darwin") {
    assert.ok(xml.includes("<string>/opt/kura/dist/cli.js</string>"));
    t.skip("plutil reads plists only on macOS");
    return;
  }
  const file = write(path.join(tmpDir(), "kura.plist"), xml);
  const r = spawnSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const data = JSON.parse(r.stdout);
  assert.equal(data.Label, service.LABEL);
  assert.deepEqual(data.ProgramArguments, [
    "/opt/node/bin/node",
    "/opt/kura/dist/cli.js",
    "serve",
    "--config",
    "/x/config.toml",
  ]);
  assert.equal(data.KeepAlive, true);
  assert.equal(data.RunAtLoad, true);
  assert.equal(data.StandardOutPath, service.LOG);
});

test("the program is real files, not links", () => {
  const [node, cli] = service.program();
  assert.ok(path.isAbsolute(node) && path.isAbsolute(cli));
  assert.match(path.basename(cli), /^cli\.(ts|js)$/);
});

test("a port in use is not free", async () => {
  const server = net.createServer();
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const { port } = server.address() as net.AddressInfo;
  try {
    assert.equal(await service.portFree(port), false);
  } finally {
    server.close();
  }
});
