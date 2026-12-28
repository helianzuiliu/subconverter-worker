import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const wrangler = require.resolve("wrangler");
const flatYaml = await readFile(new URL("./fixtures/flat-clash.yaml", import.meta.url), "utf8");
const unsupportedYaml = [
  "proxies:",
  "  - name: private-fixture-token",
  "    type: unsupported-protocol",
  "    server: private-fixture-host.invalid",
  "    port: 443",
  "    password: private-fixture-password",
  "",
].join("\n");

let worker;
let workerPort;
let origin;
let originPort;
const originRequests = [];
let workerDiagnostics = "";

async function getUnusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function waitForWorker() {
  const endpoint = `http://127.0.0.1:${workerPort}/health`;
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (worker.exitCode !== null) {
      throw new Error(`Wrangler exited with code ${worker.exitCode}`);
    }
    try {
      const response = await fetch(endpoint);
      if (response.ok) return;
    } catch {
      // Wrangler is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Wrangler did not start in time");
}

function conversionUrl(pathname) {
  const url = new URL(`http://127.0.0.1:${workerPort}/sub`);
  url.searchParams.set("target", "clash");
  url.searchParams.set("url", `http://127.0.0.1:${originPort}${pathname}`);
  return url;
}

function safeFailureSummary() {
  return workerDiagnostics.match(/WASM_FAILURE_CATEGORY\s+[a-z-]+\s+[a-z-]+/g)?.at(-1) ?? "";
}

before(async () => {
  origin = createServer(async (request, response) => {
    originRequests.push({
      path: request.url,
      userAgent: request.headers["user-agent"] ?? null,
      accept: request.headers.accept ?? null,
    });
    if (request.headers["user-agent"] !== "Clash.Meta") {
      response.writeHead(403, { "Content-Type": "text/plain" });
      response.end("An expected User-Agent is required.");
      return;
    }
    const content =
      request.url === "/unsupported"
        ? unsupportedYaml
        : flatYaml;
    response.writeHead(200, { "Content-Type": "text/html; charset=UTF-8" });
    response.end(content);
  });
  await new Promise((resolve, reject) => {
    origin.once("error", reject);
    origin.listen(0, "127.0.0.1", resolve);
  });
  originPort = origin.address().port;

  workerPort = await getUnusedPort();
  const testXdg = path.join(root, ".wrangler", "test-xdg");
  worker = spawn(
    process.execPath,
    [wrangler, "dev", "--local", "--port", String(workerPort), "--ip", "127.0.0.1"],
    {
      cwd: root,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: path.join(testXdg, "config"),
        XDG_DATA_HOME: path.join(testXdg, "data"),
        XDG_CACHE_HOME: path.join(testXdg, "cache"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  for (const stream of [worker.stdout, worker.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      workerDiagnostics += chunk;
      if (workerDiagnostics.length > 10_000) workerDiagnostics = workerDiagnostics.slice(-10_000);
    });
  }
  await waitForWorker();
});

after(async () => {
  if (worker && worker.exitCode === null) {
    worker.kill();
    await new Promise((resolve) => worker.once("exit", resolve));
  }
  if (origin?.listening) {
    await new Promise((resolve, reject) =>
      origin.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("/sub forwards an explicit compatible User-Agent and converts a standard Clash list", async () => {
  const response = await fetch(conversionUrl("/flat"));
  const content = await response.text();

  assert.equal(response.status, 200, safeFailureSummary());
  assert.match(content, /proxies:/);
  assert.match(content, /fixture-trojan/);
  assert.equal(originRequests.at(-1)?.userAgent, "Clash.Meta");
  assert.equal(originRequests.at(-1)?.accept, "*/*");
});

test("/sub keeps parsing errors useful without echoing subscription contents", async () => {
  const response = await fetch(conversionUrl("/unsupported"));
  const content = await response.text();

  assert.equal(response.status, 500);
  assert.match(content, /No nodes were found|Conversion failed/);
  assert.doesNotMatch(content, /private-fixture-(?:token|host|password)/);
});

test("/debug-origin reports response metadata without returning node contents", async () => {
  const url = new URL(`http://127.0.0.1:${workerPort}/debug-origin`);
  url.searchParams.set("url", `http://127.0.0.1:${originPort}/flat`);
  const response = await fetch(url);
  const diagnostics = await response.json();

  assert.equal(response.status, 200);
  assert.equal(diagnostics.status, 200);
  assert.equal(diagnostics.hasProxies, true);
  assert.equal(typeof diagnostics.contentLength, "number");
  assert.equal("body" in diagnostics, false);
});

