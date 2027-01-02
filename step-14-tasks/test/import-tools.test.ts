import { expect, it } from "vitest";
import migrationSql from "../db/migrations/008_order_imports.sql?raw";
import {
  IMPORT_BATCH_ROWS,
  IMPORT_CSV_HEADER,
  CsvValidationError,
  insertImportSql,
  markImportFailedSql,
  parseOrdersCsv,
  toImportMessages,
} from "../src/imports.ts";
import { assertTenantPolicyExpressions, assertTenantScopedSql } from "../src/tenant-sql.ts";

const header = IMPORT_CSV_HEADER;
const envelope = { orgId: "company-a", userId: "user-1", requestId: "request-1" };

it("parses header, CSV quoting and stable row numbers", () => {
  const csv = `${header}\nSO-1,2026-12-31,buyer@example.com,"Widget, large",2\nSO-2,2026-12-30,other@example.com,Gadget,1\r\n`;
  const rows = parseOrdersCsv(csv);
  expect(rows).toEqual([
    { rowNumber: 2, orderId: "SO-1", orderDate: "2026-12-31", customerEmail: "buyer@example.com", productName: "Widget, large", quantity: "2" },
    { rowNumber: 3, orderId: "SO-2", orderDate: "2026-12-30", customerEmail: "other@example.com", productName: "Gadget", quantity: "1" },
  ]);
});

it("rejects bad headers, column counts and broken quoting with clear errors", () => {
  expect(() => parseOrdersCsv("order_id,order_date\nSO-1,2026-12-31")).toThrow(CsvValidationError);
  expect(() => parseOrdersCsv(`${header}\nSO-1,2026-12-31,a@b.com,Widget`)).toThrow("CSV row 2 has 4 column(s); expected 5.");
  expect(() => parseOrdersCsv(`${header}\nSO-1,2026-12-31,a@b.com,"Widget,2`)).toThrow("unclosed quoted field");
  expect(() => parseOrdersCsv(`${header}\n`)).toThrow("no order rows");
});

it("splits rows into bounded batches carrying the tenant envelope and stable row numbers", () => {
  const rows = Array.from({ length: IMPORT_BATCH_ROWS + 2 }, (_, index) => ({
    rowNumber: index + 2,
    orderId: `SO-${index}`,
    orderDate: "2026-12-31",
    customerEmail: "buyer@example.com",
    productName: "Widget",
    quantity: "1",
  }));
  const messages = toImportMessages("019b0000-0000-4000-8000-000000000001", envelope, rows);
  expect(messages.map((message) => message.rows.length)).toEqual([IMPORT_BATCH_ROWS, 2]);
  expect(messages.map((message) => message.batchIndex)).toEqual([0, 1]);
  expect(messages[0].envelope).toEqual(envelope);
  expect(messages[0].importId).toBe("019b0000-0000-4000-8000-000000000001");
  expect(messages[1].rows[0].rowNumber).toBe(IMPORT_BATCH_ROWS + 2);
});

it("keeps the import tool's SQL scoped to the verified company", () => {
  const orgId = "company-a";
  const importId = "019b0000-0000-4000-8000-000000000001";
  expect(() => assertTenantScopedSql(insertImportSql, [orgId, importId, "user-1", 50], orgId)).not.toThrow();
  expect(() => assertTenantScopedSql(markImportFailedSql, [orgId, "Could not queue.", importId], orgId)).not.toThrow();
  expect(() => assertTenantScopedSql(markImportFailedSql, ["company-b", "Could not queue.", importId], orgId)).toThrow();
});

it("forces RLS with tenant checks on the new import tables", () => {
  const sql = migrationSql;
  expect(sql).toMatch(/ALTER TABLE imports FORCE ROW LEVEL SECURITY/);
  expect(sql).toMatch(/ALTER TABLE import_rows FORCE ROW LEVEL SECURITY/);
  const policy = "org_id = current_setting('app.tenant_id', true)";
  expect(() => assertTenantPolicyExpressions(policy, policy)).not.toThrow();
  expect(sql.match(/WITH CHECK \(org_id = current_setting\('app\.tenant_id', true\)\)/g)?.length).toBe(2);
});
