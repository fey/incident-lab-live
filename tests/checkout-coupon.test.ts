import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { checkout as CheckoutFn } from "../src/checkout.ts";

let dir: string;
let checkout: typeof CheckoutFn;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "incident-lab-unit-"));
  process.env.DATA_DIR = dir;
  ({ checkout } = await import("../src/checkout.ts"));
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("checkout coupon handling", () => {
  test("omitted coupon keeps the full total", () => {
    const order = checkout({ items: [{ productId: 1, quantity: 1 }] });
    expect(order.total).toBe(240000);
  });

  test("blank coupon keeps the full total", () => {
    const order = checkout({ items: [{ productId: 1, quantity: 1 }], coupon: "   " });
    expect(order.total).toBe(240000);
  });

  test("WELCOME coupon still applies the 10% discount", () => {
    const order = checkout({ items: [{ productId: 1, quantity: 1 }], coupon: " welcome " });
    expect(order.total).toBe(216000);
  });
});
