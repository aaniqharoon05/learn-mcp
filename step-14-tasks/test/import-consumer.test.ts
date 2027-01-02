import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimImportRowsSql,
  customerLookupSql,
  dlqFailImportRowSql,
  failImportRowsSql,
  finalizeImportSql,
  handleOrderImportDlqMessage,
  handleOrderImportMessage,
  importLookupSql,
  insertOrderItemsSql,
  insertOrdersSql,
  productLookupSql,
  refuseImportSql,
  retryDelaySeconds,
  setImportProcessingSql,
  succeedImportRowsSql,
  type ImportQueueBindings,
} from "../src/import-consumer.ts";
import {
  getImportFailuresSql,
  getImportStatusSql,
  insertImportSql,
  markImportFailedSql,
} from "../src/imports.ts";
import { assertTenantScopedSql } from "../src/tenant-sql.ts";

const db = vi.hoisted(() => {
  type ImportRow = { status: string; reason: string | null; orderId: string | null };
  type ImportRecord = {
    status: string; reason: string | null; startedBy: string; totalRows: number;
    succeededRows: number; failedRows: number;
  };

  const state = {
    tenantRoutes: new Map<string, { tier: string; databaseBindingName: string }>(),
    members: new Map<string, string>(),
    imports: new Map<string, ImportRecord>(),
    importRows: new Map<string, ImportRow>(),
    customers: new Map<string, string>(),
    products: new Map<string, { productId: string; listPrice: string }>(),
    orders: new Set<string>(),
    orderItems: [] as unknown[],
    failNextQuery: false,
  };

  const result = (rows: unknown[]) => ({ rows, rowCount: rows.length });
  const importKey = (orgId: string, importId: string) => `${orgId}:${importId}`;
  const rowKey = (orgId: string, importId: string, rowNumber: number) => `${orgId}:${importId}:${rowNumber}`;

  function queryFake(sql: string, values: unknown[]) {
    if (state.failNextQuery) {
      state.failNextQuery = false;
      throw new Error("transient database failure");
    }
    const [orgId] = values as [string, ...unknown[]];

    if (sql === insertImportSql) {
      const [, importId, startedBy, totalRows] = values as [string, string, string, number];
      state.imports.set(importKey(orgId, importId), {
        status: "queued", reason: null, startedBy, totalRows, succeededRows: 0, failedRows: 0,
      });
      return result([]);
    }
    if (sql === markImportFailedSql) {
      const [, reason, importId] = values as [string, string, string];
      const record = state.imports.get(importKey(orgId, importId));
      if (record) { record.status = "failed"; record.reason = reason; }
      return result([]);
    }
    if (sql === importLookupSql) {
      const [, importId] = values as [string, string];
      const record = state.imports.get(importKey(orgId, importId));
      return record ? result([{ import_id: importId, started_by_user_id: record.startedBy, status: record.status }]) : result([]);
    }
    if (sql === refuseImportSql) {
      const [, importId, reason] = values as [string, string, string];
      const record = state.imports.get(importKey(orgId, importId));
      if (record) { record.status = "refused"; record.reason = reason; }
      return result([]);
    }
    if (sql === setImportProcessingSql) {
      const [, importId] = values as [string, string];
      const record = state.imports.get(importKey(orgId, importId));
      if (record && record.status === "queued") record.status = "processing";
      return result([]);
    }
    if (sql === claimImportRowsSql) {
      const [, importId, rowNumbers] = values as [string, string, number[]];
      const claimed: unknown[] = [];
      for (const rowNumber of rowNumbers) {
        const key = rowKey(orgId, importId, rowNumber);
        if (state.importRows.has(key)) continue;
        state.importRows.set(key, { status: "processing", reason: null, orderId: null });
        claimed.push({ row_number: rowNumber });
      }
      return result(claimed);
    }
    if (sql === customerLookupSql) {
      const [, emails] = values as [string, string[]];
      const rows = [...state.customers.entries()]
        .filter(([key]) => key.startsWith(`${orgId}:`) && emails.includes(key.slice(`${orgId}:`.length)))
        .map(([key, customer_id]) => ({ email: key.slice(`${orgId}:`.length), customer_id }));
      return result(rows);
    }
    if (sql === productLookupSql) {
      const [, names] = values as [string, string[]];
      const rows = [...state.products.entries()]
        .filter(([key]) => key.startsWith(`${orgId}:`) && names.includes(key.slice(`${orgId}:`.length)))
        .map(([key, product]) => ({ name: key.slice(`${orgId}:`.length), product_id: product.productId, list_price: product.listPrice }));
      return result(rows);
    }
    if (sql === insertOrdersSql) {
      const [, orderIds] = values as [string, string[], string[], string[]];
      const inserted: unknown[] = [];
      for (const orderId of orderIds) {
        const key = `${orgId}:${orderId}`;
        if (state.orders.has(key)) continue;
        state.orders.add(key);
        inserted.push({ order_id: orderId });
      }
      return result(inserted);
    }
    if (sql === insertOrderItemsSql) {
      const [, orderIds, productIds, quantities, unitPrices] = values as [string, string[], string[], number[], string[]];
      for (let i = 0; i < orderIds.length; i++) {
        state.orderItems.push([orgId, orderIds[i], productIds[i], quantities[i], unitPrices[i]]);
      }
      return result([]);
    }
    if (sql === succeedImportRowsSql) {
      const [, rowNumbers, orderIds, importId] = values as [string, number[], string[], string];
      rowNumbers.forEach((rowNumber, index) => {
        const row = state.importRows.get(rowKey(orgId, importId, rowNumber));
        if (row) { row.status = "succeeded"; row.orderId = orderIds[index]; row.reason = null; }
      });
      return result([]);
    }
    if (sql === failImportRowsSql) {
      const [, rowNumbers, reasons, importId] = values as [string, number[], string[], string];
      rowNumbers.forEach((rowNumber, index) => {
        const row = state.importRows.get(rowKey(orgId, importId, rowNumber));
        if (row) { row.status = "failed"; row.reason = reasons[index]; }
      });
      return result([]);
    }
    if (sql === dlqFailImportRowSql) {
      const [, importId, rowNumber, reason] = values as [string, string, number, string];
      const key = rowKey(orgId, importId, rowNumber);
      const existing = state.importRows.get(key);
      if (!existing) state.importRows.set(key, { status: "failed", reason, orderId: null });
      else if (existing.status !== "succeeded") { existing.status = "failed"; existing.reason = reason; }
      return result([]);
    }
    if (sql === finalizeImportSql) {
      const [, importId] = values as [string, string];
      const record = state.imports.get(importKey(orgId, importId));
      if (!record) return result([]);
      const rows = [...state.importRows.entries()]
        .filter(([key]) => key.startsWith(`${importKey(orgId, importId)}:`))
        .map(([, row]) => row);
      record.succeededRows = rows.filter((row) => row.status === "succeeded").length;
      record.failedRows = rows.filter((row) => row.status === "failed").length;
      record.status = record.succeededRows + record.failedRows >= record.totalRows
        ? (record.failedRows > 0 ? "completed_with_errors" : "completed")
        : "processing";
      return result([]);
    }
    throw new Error(`Unexpected SQL in fake client: ${sql}`);
  }

  return {
    state,
    async forTenant(actor: { orgId: string }, work: (client: unknown) => Promise<unknown>) {
      return work({ query: (sql: string, values: unknown[]) => queryFake(sql, values) });
    },
    tenantQuery(client: { query: (sql: string, values: unknown[]) => Promise<unknown> }, _orgId: string, sql: string, values: unknown[]) {
      return client.query(sql, values);
    },
  };
});

vi.mock("../src/database.ts", () => ({
  forTenant: db.forTenant,
  tenantQuery: db.tenantQuery,
}));

const orgId = "company-a";
const userId = "user-1";
const importId = "019b0000-0000-4000-8000-000000000001";
const envelope = { orgId, userId, requestId: "request-1" };
const messageBody = {
  importId,
  envelope,
  batchIndex: 0,
  rows: [
    { rowNumber: 2, orderId: "SO-1", orderDate: "2026-12-31", customerEmail: "buyer@example.com", productName: "Widget", quantity: "2" },
    { rowNumber: 3, orderId: "SO-2", orderDate: "2026-12-31", customerEmail: "buyer@example.com", productName: "Unknown", quantity: "1" },
  ],
};

function bindings() {
  return {
    AUTH_DB: {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first<T>() {
                if (sql.includes("FROM tenants")) return (db.state.tenantRoutes.get(String(args[0])) ?? null) as T;
                if (sql.includes("FROM member")) {
                  const role = db.state.members.get(`${String(args[1])}:${String(args[0])}`);
                  return (role ? { role } : null) as T;
                }
                throw new Error("Unexpected D1 query");
              },
            };
          },
        };
      },
    },
  } as unknown as ImportQueueBindings;
}

function queueMessage(body: unknown, attempts = 1) {
  const ack = vi.fn();
  const retry = vi.fn();
  const message = { id: "message-1", attempts, body, ack, retry } as unknown as Message<unknown>;
  return { message, ack, retry };
}

beforeEach(() => {
  db.state.tenantRoutes.clear();
  db.state.members.clear();
  db.state.imports.clear();
  db.state.importRows.clear();
  db.state.customers.clear();
  db.state.products.clear();
  db.state.orders.clear();
  db.state.orderItems.length = 0;
  db.state.failNextQuery = false;

  db.state.tenantRoutes.set(orgId, { tier: "shared", databaseBindingName: "HYPERDRIVE_SHARED" });
  db.state.members.set(`${orgId}:${userId}`, "admin");
  db.state.customers.set(`${orgId}:buyer@example.com`, "11111111-1111-4111-8111-111111111111");
  db.state.products.set(`${orgId}:Widget`, { productId: "22222222-2222-4222-8222-222222222222", listPrice: "19.50" });
  db.state.imports.set(`${orgId}:${importId}`, {
    status: "queued", reason: null, startedBy: userId, totalRows: 2, succeededRows: 0, failedRows: 0,
  });
});

describe("order import consumer", () => {
  it("is idempotent on redelivery and records bad rows without retrying", async () => {
    const first = queueMessage(messageBody);
    await handleOrderImportMessage(first.message, bindings());
    expect(first.ack).toHaveBeenCalledOnce();
    expect(first.retry).not.toHaveBeenCalled();
    expect([...db.state.orders]).toEqual([`${orgId}:SO-1`]);
    expect(db.state.orderItems.length).toBe(1);
    expect(db.state.imports.get(`${orgId}:${importId}`)).toMatchObject({
      status: "completed_with_errors", succeededRows: 1, failedRows: 1,
    });
    expect(db.state.importRows.get(`${orgId}:${importId}:3`)?.reason).toMatch(/Unknown product name/);

    const redelivered = queueMessage(messageBody, 2);
    await handleOrderImportMessage(redelivered.message, bindings());
    expect(redelivered.ack).toHaveBeenCalledOnce();
    expect(redelivered.retry).not.toHaveBeenCalled();
    expect([...db.state.orders]).toEqual([`${orgId}:SO-1`]);
    expect(db.state.orderItems.length).toBe(1);
    expect(db.state.imports.get(`${orgId}:${importId}`)).toMatchObject({ succeededRows: 1, failedRows: 1 });
  });

  it("ignores a message whose tenant envelope belongs to another company", async () => {
    db.state.tenantRoutes.set("company-b", { tier: "shared", databaseBindingName: "HYPERDRIVE_SHARED" });
    db.state.members.set("company-b:user-b", "admin");
    const foreign = queueMessage({
      ...messageBody,
      envelope: { orgId: "company-b", userId: "user-b", requestId: "request-b" },
    });
    await handleOrderImportMessage(foreign.message, bindings());
    expect(foreign.ack).toHaveBeenCalledOnce();
    expect(foreign.retry).not.toHaveBeenCalled();
    expect(db.state.orders.size).toBe(0);
    expect(db.state.imports.get(`${orgId}:${importId}`)).toMatchObject({
      status: "queued", succeededRows: 0, failedRows: 0,
    });
  });

  it("refuses the import when the starter was demoted mid-run", async () => {
    db.state.members.set(`${orgId}:${userId}`, "member");
    const message = queueMessage(messageBody);
    await handleOrderImportMessage(message.message, bindings());
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(db.state.orders.size).toBe(0);
    expect(db.state.imports.get(`${orgId}:${importId}`)).toMatchObject({
      status: "refused", reason: "The user who started this import is no longer a company admin.",
    });
  });

  it("retries transient database errors with backoff", async () => {
    db.state.failNextQuery = true;
    const message = queueMessage(messageBody, 2);
    await handleOrderImportMessage(message.message, bindings());
    expect(message.ack).not.toHaveBeenCalled();
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(db.state.orders.size).toBe(0);
  });

  it("finalizes dead-lettered messages as failed rows so the import finishes", async () => {
    const message = queueMessage(messageBody, 4);
    await handleOrderImportDlqMessage(message.message, bindings());
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(db.state.imports.get(`${orgId}:${importId}`)).toMatchObject({
      status: "completed_with_errors", succeededRows: 0, failedRows: 2,
    });
    expect(db.state.importRows.get(`${orgId}:${importId}:2`)?.reason).toMatch(/dead-letter queue/);
    expect(db.state.orders.size).toBe(0);
  });

  it("backs off with attempts and caps the delay", () => {
    expect(retryDelaySeconds(1)).toBe(30);
    expect(retryDelaySeconds(2)).toBe(60);
    expect(retryDelaySeconds(3)).toBe(120);
    expect(retryDelaySeconds(10)).toBe(300);
  });

  it("binds every SQL placeholder once with the right parameter count", () => {
    const statements: Array<[string, unknown[]]> = [
      [setImportProcessingSql, [orgId, importId]],
      [refuseImportSql, [orgId, importId, "reason"]],
      [claimImportRowsSql, [orgId, importId, [2]]],
      [customerLookupSql, [orgId, ["buyer@example.com"]]],
      [productLookupSql, [orgId, ["Widget"]]],
      [insertOrdersSql, [orgId, ["SO-1"], ["customer-uuid"], ["2026-12-31"]]],
      [insertOrderItemsSql, [orgId, ["SO-1"], ["product-uuid"], [2], ["19.50"]]],
      [succeedImportRowsSql, [orgId, [2], ["SO-1"], importId]],
      [failImportRowsSql, [orgId, [3], ["reason"], importId]],
      [dlqFailImportRowSql, [orgId, importId, 2, "reason"]],
      [finalizeImportSql, [orgId, importId]],
      [importLookupSql, [orgId, importId]],
      [insertImportSql, [orgId, importId, userId, 2]],
      [markImportFailedSql, [orgId, "reason", importId]],
      [getImportStatusSql, [orgId, importId, userId]],
      [getImportFailuresSql, [orgId, importId, 11]],
    ];
    for (const [sql, values] of statements) {
      const placeholders = [...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
      expect([...new Set(placeholders)].sort((a, b) => a - b), sql)
        .toEqual(Array.from({ length: values.length }, (_, index) => index + 1));
      expect(() => assertTenantScopedSql(sql, values, orgId), sql).not.toThrow();
    }
  });
});
