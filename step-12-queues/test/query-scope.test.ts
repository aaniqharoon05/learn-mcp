import { expect, it } from "vitest";
import { policySearchSql, productSearchSql, reviewedBusinessQueries } from "../src/business-tools.ts";
import { assertTenantPolicyExpressions, assertTenantScopedSql } from "../src/tenant-sql.ts";
import { tenantQuery } from "../src/database.ts";

it("keeps every reviewed business question explicitly scoped to the actor company", () => {
  expect(Object.keys(reviewedBusinessQueries).length).toBeGreaterThan(0);
  for (const [name, sql] of Object.entries(reviewedBusinessQueries)) {
    expect(sql, `${name} must include an org_id predicate`).toMatch(/\borg_id\s*=\s*\$1\b/i);
    expect(() => assertTenantScopedSql(sql, ["company-a"], "company-a")).not.toThrow();
  }
});

it("catches a planted query with a missing or mismatched tenant filter", () => {
  expect(() => assertTenantScopedSql("SELECT * FROM orders", ["company-a"], "company-a"))
    .toThrow("Business query is missing its verified tenant predicate.");
  expect(() => assertTenantScopedSql("SELECT * FROM orders WHERE org_id=$1", ["company-b"], "company-a"))
    .toThrow("Business query is missing its verified tenant predicate.");
  expect(() => assertTenantScopedSql("INSERT INTO orders(org_id,order_id) VALUES($1,$2)", ["company-b", "SO-1"], "company-a"))
    .toThrow("Business insert must bind org_id from the verified actor as its first value.");
  expect(() => assertTenantScopedSql("INSERT INTO import_rows (org_id, import_id, row_number, status) SELECT $1,$2,x.row_number,'processing' FROM unnest($3::integer[]) AS x(row_number)", ["company-a", "import-1", [2]], "company-a"))
    .not.toThrow();
  expect(() => assertTenantScopedSql("INSERT INTO import_rows (org_id, import_id, row_number, status) SELECT $2,$1,x.row_number,'processing' FROM unnest($3::integer[]) AS x(row_number)", ["company-a", "company-b", [2]], "company-a"))
    .toThrow("Business insert must bind org_id from the verified actor as its first value.");
});

it("keeps semantic policy and product searches inside the signed-in company", () => {
  for (const [name, sql] of [["policy", policySearchSql], ["products", productSearchSql]] as const) {
    expect(sql, `${name} search must bind org_id`).toMatch(/org_id\s*=\s*\$1/i);
    expect(() => assertTenantScopedSql(sql, ["company-a", "[0,0]", 3], "company-a")).not.toThrow();
    expect(() => assertTenantScopedSql(sql, ["company-b", "[0,0]", 3], "company-a"))
      .toThrow("Business query is missing its verified tenant predicate.");
  }
});

it("catches a planted query outside forTenant", () => {
  const unscopedClient = {} as Parameters<typeof tenantQuery>[0];
  expect(() => tenantQuery(unscopedClient, "company-a", "SELECT * FROM orders WHERE org_id=$1", ["company-a"]))
    .toThrow("Business SQL must run inside forTenant().");
});

it("catches a planted policy with WITH CHECK true", () => {
  const tenantExpression = "org_id = current_setting('app.tenant_id', true)";
  expect(() => assertTenantPolicyExpressions(tenantExpression, tenantExpression)).not.toThrow();
  expect(() => assertTenantPolicyExpressions(tenantExpression, "true"))
    .toThrow("RLS policy must check org_id against the transaction tenant in USING and WITH CHECK.");
});
