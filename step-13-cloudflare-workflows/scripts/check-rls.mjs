import { readFile } from "node:fs/promises";
import { Client } from "pg";

const vars = await readFile(new URL("../.dev.vars", import.meta.url), "utf8").catch(() => "");
const url = process.env.RLS_TEST_DATABASE_URL ?? vars.split(/\r?\n/)
  .map((line) => line.trim()).find((line) => line.startsWith("RLS_TEST_DATABASE_URL="))
  ?.slice("RLS_TEST_DATABASE_URL=".length).trim();
if (!url) throw new Error("Set RLS_TEST_DATABASE_URL to the step-13 connector URL in .dev.vars.");

const client = new Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
await client.connect();
try {
  const role = await client.query("SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user");
  const bypass = role.rows[0]?.rolbypassrls;
  if (!(bypass === false || bypass === "f" || bypass === "false")) {
    throw new Error(`The test connection role must have NOBYPASSRLS (reported value: ${String(bypass)}).`);
  }
  const policies = await client.query(`
    SELECT n.nspname || '.' || c.relname AS table_name,
      pg_get_expr(p.polqual,p.polrelid) AS using_expr,
      pg_get_expr(p.polwithcheck,p.polrelid) AS check_expr
    FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE p.polname='tenant_isolation'
  `);
  const expectedTables = ["public.customers", "public.categories", "public.products", "public.orders", "public.order_items", "public.company_settings", "public.imports", "public.import_rows", "public.reports", "staging.flat_sales"];
  for (const table of expectedTables) {
    const policy = policies.rows.find((row) => row.table_name === table);
    if (!policy || !/org_id/i.test(policy.using_expr ?? "") || !/current_setting\('app\.tenant_id'/i.test(policy.using_expr ?? "") ||
        !/org_id/i.test(policy.check_expr ?? "") || !/current_setting\('app\.tenant_id'/i.test(policy.check_expr ?? "")) {
      throw new Error(`Missing or unsafe tenant policy on ${table}.`);
    }
  }
  const exposed = await client.query(`
    SELECT
      EXISTS (SELECT 1 FROM pg_proc p WHERE p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE')) AS callable_definer,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind='m' AND n.nspname IN ('public','staging') AND has_table_privilege(current_user,c.oid,'SELECT')) AS readable_materialized_view,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind='v' AND n.nspname IN ('public','staging') AND has_table_privilege(current_user,c.oid,'SELECT')
        AND NOT ('security_invoker=true'=ANY(coalesce(c.reloptions,'{}')))) AS readable_owner_view,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind='r' AND n.nspname IN ('public','staging')
        AND has_table_privilege(current_user,c.oid,'TRUNCATE')) AS can_truncate
  `);
  if (Object.values(exposed.rows[0]).some(Boolean)) throw new Error("Connector can reach an unsafe function/view or has TRUNCATE privilege.");

  await client.query("BEGIN");
  const orgA = `rls-a-${crypto.randomUUID()}`;
  const orgB = `rls-b-${crypto.randomUUID()}`;
  const customerId = crypto.randomUUID();
  const categoryId = crypto.randomUUID();
  const productId = crypto.randomUUID();
  const orderId = `rls-${crypto.randomUUID()}`;
  await client.query("SELECT set_config('app.tenant_id',$1,true)", [orgA]);
  await client.query("INSERT INTO customers(org_id,customer_id,full_name,email,city) VALUES($1,$2,'RLS check','rls-check@example.invalid','Test')", [orgA, customerId]);
  await client.query("INSERT INTO categories(org_id,category_id,name) VALUES($1,$2,'RLS check')", [orgA, categoryId]);
  await client.query("INSERT INTO products(org_id,product_id,category_id,name,list_price) VALUES($1,$2,$3,'RLS check',1)", [orgA, productId, categoryId]);
  await client.query("INSERT INTO orders(org_id,order_id,customer_id,order_date) VALUES($1,$2,$3,current_date)", [orgA, orderId, customerId]);
  await client.query("INSERT INTO order_items(org_id,order_id,line_number,product_id,quantity,unit_price) VALUES($1,$2,1,$3,1,1)", [orgA, orderId, productId]);
  await client.query("INSERT INTO staging.flat_sales(org_id,order_id,order_date,customer_name,customer_email,customer_city,product_names,category_name,unit_price,quantity,line_total) VALUES($1,$2,current_date,'RLS check','rls-check@example.invalid','Test','RLS check','RLS check',1,1,1)", [orgA, orderId]);
  await client.query("INSERT INTO company_settings(org_id,sales_targets) VALUES($1,'RLS check')", [orgA]);
  const importId = crypto.randomUUID();
  await client.query("INSERT INTO imports(org_id,import_id,started_by_user_id,status,total_rows) VALUES($1,$2,'rls-check','queued',1)", [orgA, importId]);
  await client.query("INSERT INTO import_rows(org_id,import_id,row_number,status) VALUES($1,$2,2,'processing')", [orgA, importId]);
  const reportId = crypto.randomUUID();
  await client.query("INSERT INTO reports(org_id,report_id,started_by_user_id,status,current_step) VALUES($1,$2,'rls-check','running','resolve-tenant')", [orgA, reportId]);

  await client.query("SELECT set_config('app.tenant_id',$1,true)", [orgB]);
  for (const table of ["customers", "categories", "products", "orders", "order_items", "company_settings", "imports", "import_rows", "reports", "staging.flat_sales"]) {
    const result = await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id=$1`, [orgA]);
    if (result.rows[0].n !== 0) throw new Error(`RLS leak detected in ${table}.`);
  }
  const unfiltered = await client.query("SELECT count(*)::int AS n FROM orders");
  if (unfiltered.rows[0].n !== 0) throw new Error("RLS failed to hide another tenant from an unfiltered query.");
  await client.query("SAVEPOINT bad_write");
  try {
    await client.query("INSERT INTO categories(org_id,name) VALUES($1,'must fail')", [orgA]);
    throw new Error("RLS allowed a cross-tenant insert.");
  } catch (error) {
    if (error.message === "RLS allowed a cross-tenant insert.") throw error;
    await client.query("ROLLBACK TO SAVEPOINT bad_write");
  }
  await client.query("SELECT set_config('app.tenant_id','',true)");
  const missingTenant = await client.query("SELECT count(*)::int AS n FROM orders");
  if (missingTenant.rows[0].n !== 0) throw new Error("RLS did not fail closed without a tenant.");
  await client.query("ROLLBACK");
  console.log("RLS data matrix passed: 10 tables, safe policies, cross-tenant read/write, unfiltered-query and missing-tenant checks.");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
