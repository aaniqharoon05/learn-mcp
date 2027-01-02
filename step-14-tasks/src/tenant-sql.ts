/** Fail closed if a business statement does not bind its tenant from the verified actor. */
export function assertTenantScopedSql(sql: string, values: readonly unknown[], orgId: string): void {
  const statement = sql.trim();
  const command = statement.match(/^(SELECT|WITH|INSERT|UPDATE|DELETE)\b/i)?.[1]?.toUpperCase();
  if (!command) throw new Error("Unsupported business SQL statement.");

  if (["SELECT", "WITH", "UPDATE", "DELETE"].includes(command)) {
    if (!/\b(?:[a-z_][a-z0-9_]*\.)?org_id\s*=\s*\$1\b/i.test(statement) || values[0] !== orgId) {
      throw new Error("Business query is missing its verified tenant predicate.");
    }
    return;
  }

  const insert = statement.match(/^INSERT\s+INTO\s+[a-z_][a-z0-9_.]*\s*\(([^)]*)\)\s*(?:VALUES\s*\(\s*\$1\b|SELECT\s+\$1\b)/i);
  if (!insert || !insert[1].split(",").some((column) => column.trim().toLowerCase() === "org_id") || values[0] !== orgId) {
    throw new Error("Business insert must bind org_id from the verified actor as its first value.");
  }
}

export function assertTenantPolicyExpressions(using: string, check: string | null): void {
  const safe = (expression: string | null) => Boolean(expression) && /\borg_id\b/i.test(expression!) && /current_setting\('app\.tenant_id'/i.test(expression!);
  if (!safe(using) || !safe(check)) throw new Error("RLS policy must check org_id against the transaction tenant in USING and WITH CHECK.");
}
