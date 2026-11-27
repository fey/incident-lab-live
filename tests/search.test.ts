import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { searchUrl } from "../public/api.js";

let child: ChildProcess;
let dir: string;
let base: string;
let logs = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "incident-lab-search-test-"));
  child = spawn(process.execPath, ["src/server.ts"], {
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: "0",
      HOST: "127.0.0.1",
      RELEASE: "test-sha",
      RUN_ID: "search-test-run",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr?.on("data", (chunk) => {
    logs += chunk.toString();
  });
  const startup = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server startup timed out: ${logs}`)), 10000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Server exited ${code}: ${logs}`));
    });
    child.stdout?.on("data", (chunk) => {
      for (const line of chunk.toString().trim().split("\n")) {
        const message = JSON.parse(line);
        if (message.listening) {
          base = `http://127.0.0.1:${message.listening.port}`;
          clearTimeout(timer);
          resolve();
        }
      }
    });
  });
  await startup;
});

afterAll(async () => {
  if (child && child.exitCode === null) {
    const stopped = once(child, "exit");
    child.kill("SIGTERM");
    await stopped;
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("client search URL", () => {
  test("builds the q parameter required by /api/search", () => {
    const path = searchUrl("Книга");
    const params = new URL(path, "http://localhost").searchParams;
    expect(params.get("q")).toBe("Книга");
    expect(params.has("query")).toBe(false);
  });

  test("finds a product by part of its name through the running server", async () => {
    const response = await fetch(`${base}${searchUrl("Книга")}`, {
      headers: { "x-run-id": "search-test-run" },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { products: { id: number; name: string }[] };
    expect(body.products.map((product) => product.id)).toContain(1);
  });

  test("is case-insensitive and reports no SDK exception for the client URL", async () => {
    const response = await fetch(`${base}${searchUrl("книга")}`, {
      headers: { "x-run-id": "search-test-run" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      products: [{ id: 1, name: "Книга об архитектуре" }],
    });
    const requests = (await readFile(join(dir, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((record) => record.path === "/api/search" && record.runId === "search-test-run");
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((record) => record.status === 200)).toBe(true);
  });
});
