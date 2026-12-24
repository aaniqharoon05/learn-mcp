https://learn-mcp-step-06.aaniq-mcp.workers.dev/mcp

## Step 06 evidence

- Neon branches: `step-06` for production and `step-06-dev` for local development.
- The connector role is `stockroom_connector`; it has `NOBYPASSRLS` and no `TRUNCATE` privilege.
- The migration connection uses the table-owning Neon role. PostgreSQL gives that owner implicit `TRUNCATE` authority, so keep its credential offline and out of the Worker.
- Hyperdrive uses the production branch and has query caching disabled.
- `list_orders` uses bounded cursor pagination. `get_sales_summary` returns a bounded summary by month, product, or customer. `create_order` validates tenant-scoped customer and products, then inserts the order and items in one transaction with price snapshots.
- Both branches have the RLS migration. The dev data matrix passed for all six business tables.
- The dedicated Step 06 D1 database has both auth migrations applied.

## Prompt 6: which check catches each bug

- A policy with `WITH CHECK (true)` is rejected by the policy-expression test. The live RLS check also verifies that every table's `USING` and `WITH CHECK` expressions compare `org_id` with the transaction tenant; the matrix rejects a cross-tenant insert.
- A query called outside `forTenant` is rejected by the `tenantQuery` runtime guard. The test passes a tenant-filtered query from outside the helper and checks that it is refused.
- An unfiltered query can still be hidden by RLS. The data matrix runs an unfiltered order read as another tenant and confirms it sees no rows. The query-scope test separately catches the missing `org_id` predicate.

## Practice

Practice answers: 1. B, 2. C, 3. A, 4. D, 5. B, 6. A, 7. D, 8. C, 9. C, 10. B, 11. A, 12. D, 13. D, 14. B, 15. C

## Reflection

- **What I learned:**  Maine seekha ke Hyperdrive, pagination aur RLS data access ko mehfooz banate hain.
- **What was hard and how I got past it:** Neon roles aur branches samajhna mushkil tha magar practice se samajh aaya.
- **What I will learn next on my own:** Ab main khud se MCP Inspector ke zariye tools test karna aur RLS ke security tests likhna seekhunga.
