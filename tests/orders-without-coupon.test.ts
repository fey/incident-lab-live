import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

// Regression coverage for the incident where POST /api/orders returned 500 with
// "TypeError: Cannot read properties of undefined (reading 'trim')" because the
// optional coupon was dereferenced unconditionally in checkout().
// The browser client omits the `coupon` property when the promo field is empty,
// so a coupon-less order must be persisted with the full (undiscounted) total.

let child: ChildProcess;
let dir: string;
let base: string;
let logs = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "incident-lab-orders-"));
  child = spawn(process.execPath, ["src/server.ts"], {
    env: {
      ...process.env,
      DATA_DIR: dir,
      PORT: "0",
      HOST: "127.0.0.1",
      RELEASE: "orders-test-sha",
      RUN_ID: "orders-test-run",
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

async function orderCount() {
  const response = await fetch(`${base}/api/orders/count`);
  expect(response.status).toBe(200);
  return (await response.json()) as { count: number };
}

async function postOrder(payload: unknown) {
  return fetch(`${base}/api/orders`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("orders without a coupon", () => {
  test("persists an order when the optional coupon is omitted", async () => {
    const before = await orderCount();
    const response = await postOrder({ items: [{ productId: 1, quantity: 1 }] });
    expect(response.status).toBe(201);
    const order = (await response.json()) as { id: number; total: number; createdAt: string };
    expect(typeof order.id).toBe("number");
    expect(Number.isInteger(order.id)).toBe(true);
    expect(order.total).toBe(240000);
    expect(typeof order.createdAt).toBe("string");
    expect(order.createdAt.length).toBeGreaterThan(0);
    const after = await orderCount();
    expect(after.count).toBe(before.count + 1);
  });

  test("treats a blank coupon like an omitted coupon", async () => {
    const before = await orderCount();
    const response = await postOrder({ items: [{ productId: 1, quantity: 1 }], coupon: "" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ total: 240000 });
    const after = await orderCount();
    expect(after.count).toBe(before.count + 1);
  });

  test("still applies the WELCOME discount", async () => {
    const before = await orderCount();
    const response = await postOrder({ items: [{ productId: 1, quantity: 1 }], coupon: "WELCOME" });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ total: 216000 });
    const after = await orderCount();
    expect(after.count).toBe(before.count + 1);
  });

  test("records coupon-less orders as successful traffic rather than exceptions", async () => {
    await expect
      .poll(
        async () =>
          (await readFile(join(dir, "requests.jsonl"), "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
            .filter((record) => record.path === "/api/orders" && record.method === "POST"),
        { timeout: 2000 },
      )
      .toHaveLength(3);
    const records = (await readFile(join(dir, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((record) => record.path === "/api/orders" && record.method === "POST");
    expect(records.map((record) => record.status)).toEqual([201, 201, 201]);
    const events = await readFile(join(dir, "events.jsonl"), "utf8").catch(() => "");
    expect(events).not.toContain("trim");
  });
});
