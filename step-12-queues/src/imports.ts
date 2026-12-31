import { env } from "cloudflare:workers";
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, tenantQuery } from "./database.ts";
import { checkWriteRateLimit } from "./rate-limit.ts";
import { adminDenial, tenantEnvelope, type TenantContext } from "./tenant.ts";

export const IMPORT_CSV_HEADER = "order_id,order_date,customer_email,product_name,quantity";
export const MAX_CSV_CHARS = 100_000;
export const MAX_IMPORT_ROWS = 2_000;
export const IMPORT_BATCH_ROWS = 50;

/** A row as it travels on the queue. Row-level checks run in the consumer so one bad row fails alone. */
export const orderImportRowSchema = z.object({
  rowNumber: z.number().int().min(2),
  orderId: z.string().max(120),
  orderDate: z.string().max(40),
  customerEmail: z.string().max(200),
  productName: z.string().max(200),
  quantity: z.string().max(20),
}).strict();

export const orderImportMessageSchema = z.object({
  importId: z.string().uuid(),
  // From step 7: the company and user come from the verified token, never from CSV text.
  envelope: z.object({
    orgId: z.string().min(1).max(500),
    userId: z.string().min(1).max(500),
    requestId: z.string().min(1).max(500),
  }).strict(),
  batchIndex: z.number().int().min(0),
  rows: z.array(orderImportRowSchema).min(1).max(IMPORT_BATCH_ROWS),
}).strict();

export type OrderImportRow = z.infer<typeof orderImportRowSchema>;
export type OrderImportMessage = z.infer<typeof orderImportMessageSchema>;

export const bulkImportOrdersInput = z.object({
  csv: z.string().min(1).max(MAX_CSV_CHARS).describe(
    `CSV text with the header ${IMPORT_CSV_HEADER}, one order line per row. At most ${MAX_CSV_CHARS} characters and ${MAX_IMPORT_ROWS} data rows. Prices come from this company's products, not from the CSV.`,
  ),
}).strict();

const bulkImportOrdersOutput = z.object({
  importId: z.string().uuid(),
  status: z.literal("queued"),
  totalRows: z.number().int().min(1),
  messageCount: z.number().int().min(1),
  message: z.string(),
});

const importStatusSchema = z.enum(["queued", "processing", "completed", "completed_with_errors", "refused", "failed"]);
const getImportStatusInput = z.object({
  importId: z.string().uuid().describe("The import ID returned by bulk_import_orders."),
}).strict();
const getImportStatusOutput = z.object({
  importId: z.string().uuid(),
  status: importStatusSchema,
  finished: z.boolean(),
  totalRows: z.number().int(),
  rowsDone: z.number().int(),
  rowsFailed: z.number().int(),
  reason: z.string().optional(),
  failures: z.array(z.object({ rowNumber: z.number().int(), reason: z.string() })),
  failuresOmitted: z.number().int(),
  message: z.string(),
});

export const MAX_FAILURE_EXAMPLES = 10;
export const insertImportSql = "INSERT INTO imports (org_id, import_id, started_by_user_id, status, total_rows) VALUES ($1, $2, $3, 'queued', $4)";
export const markImportFailedSql = "UPDATE imports SET status = 'failed', reason = $2, updated_at = now() WHERE org_id = $1 AND import_id = $3";
export const getImportStatusSql = "SELECT status, total_rows, succeeded_rows, failed_rows, reason FROM imports WHERE org_id = $1 AND import_id = $2 AND started_by_user_id = $3";
export const getImportFailuresSql = "SELECT row_number, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'failed' ORDER BY row_number LIMIT $3";

export class CsvValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvValidationError";
  }
}

function parseCsvRecords(csv: string): string[][] {
  const text = csv.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else if (ch === "\n" || ch === "\r") {
        // Keeping row numbers aligned with editor line numbers is simpler than tracking multiline cells.
        throw new CsvValidationError("Quoted CSV fields cannot contain line breaks.");
      } else field += ch;
    } else if (ch === '"') {
      if (fieldStarted) throw new CsvValidationError("Unexpected quote inside an unquoted CSV field.");
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      fieldStarted = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      records.push(row);
      row = [];
      field = "";
      fieldStarted = false;
    } else {
      field += ch;
      fieldStarted = true;
    }
  }
  if (inQuotes) throw new CsvValidationError("CSV has an unclosed quoted field.");
  if (fieldStarted || field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }
  return records;
}

/** Validate the header and shape, then return rows with stable 1-based CSV row numbers. */
export function parseOrdersCsv(csv: string): OrderImportRow[] {
  if (csv.length > MAX_CSV_CHARS) {
    throw new CsvValidationError(`CSV is too large (${csv.length} characters; limit ${MAX_CSV_CHARS}). Import a smaller file.`);
  }
  const records = parseCsvRecords(csv);
  if (records.length === 0) throw new CsvValidationError("CSV is empty. Provide the header row and at least one order row.");

  const header = records[0].map((cell) => cell.trim().toLowerCase());
  if (header.join(",") !== IMPORT_CSV_HEADER) {
    throw new CsvValidationError(`Unexpected CSV header. Expected exactly: ${IMPORT_CSV_HEADER}`);
  }
  const dataRows = records.slice(1).filter((cells) => !(cells.length === 1 && cells[0].trim() === ""));
  if (dataRows.length === 0) throw new CsvValidationError("CSV has no order rows. Provide at least one row after the header.");
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new CsvValidationError(`CSV has ${dataRows.length} rows; the limit is ${MAX_IMPORT_ROWS} rows per import.`);
  }

  return dataRows.map((cells, index) => {
    if (cells.length !== 5) {
      throw new CsvValidationError(`CSV row ${index + 2} has ${cells.length} column(s); expected 5.`);
    }
    return {
      rowNumber: index + 2,
      orderId: cells[0].trim(),
      orderDate: cells[1].trim(),
      customerEmail: cells[2].trim(),
      productName: cells[3].trim(),
      quantity: cells[4].trim(),
    };
  });
}

export function toImportMessages(
  importId: string,
  envelope: OrderImportMessage["envelope"],
  rows: readonly OrderImportRow[],
): OrderImportMessage[] {
  const messages: OrderImportMessage[] = [];
  for (let index = 0; index < rows.length; index += IMPORT_BATCH_ROWS) {
    messages.push(orderImportMessageSchema.parse({
      importId,
      envelope,
      batchIndex: messages.length,
      rows: rows.slice(index, index + IMPORT_BATCH_ROWS),
    }));
  }
  return messages;
}

export function registerImportTools(
  server: McpServer,
  getActor: (extra: { http?: { authInfo?: AuthInfo } }) => TenantContext,
): void {
  server.registerTool(
    "bulk_import_orders",
    {
      description:
        `Queue a bulk import of CSV order lines for this company and return an import ID right away. Admins only. Takes CSV text with the exact header ${IMPORT_CSV_HEADER} (max ${MAX_CSV_CHARS} characters, ${MAX_IMPORT_ROWS} rows); unit prices come from this company's product catalogue, never from the CSV. Rows are validated and written in the background. Do not use for a single order; use create_order or open_order_form.`,
      inputSchema: bulkImportOrdersInput,
      outputSchema: bulkImportOrdersOutput,
      annotations: { title: "Bulk Import Orders", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv }, extra) => {
      const actor = getActor(extra);
      const limited = await checkWriteRateLimit(actor);
      if (limited) return limited;
      const denial = adminDenial(actor.role);
      if (denial) return { isError: true, content: [{ type: "text", text: denial }] };

      let rows: OrderImportRow[];
      try {
        rows = parseOrdersCsv(csv);
      } catch (error) {
        const message = error instanceof CsvValidationError ? error.message : "CSV could not be parsed.";
        return { isError: true, content: [{ type: "text", text: message }] };
      }

      const importId = crypto.randomUUID();
      await forTenant(actor, (client) =>
        tenantQuery(client, actor.orgId, insertImportSql, [actor.orgId, importId, actor.userId, rows.length]));
      const messages = toImportMessages(importId, tenantEnvelope(actor), rows);
      try {
        await env.ORDER_IMPORTS.sendBatch(messages.map((body) => ({ body })));
      } catch (error) {
        console.error("step12_import_enqueue_failed", { importId, orgId: actor.orgId, requestId: actor.requestId });
        await forTenant(actor, (client) =>
          tenantQuery(client, actor.orgId, markImportFailedSql, [actor.orgId, "The import could not be queued; try again.", importId]));
        return {
          isError: true,
          content: [{ type: "text", text: "The import could not be queued right now. No orders were written; try again." }],
        };
      }

      const output = bulkImportOrdersOutput.parse({
        importId,
        status: "queued",
        totalRows: rows.length,
        messageCount: messages.length,
        message: `Import ${importId} queued: ${rows.length} row(s) in ${messages.length} message(s). Check progress with get_import_status.`,
      });
      return { content: [{ type: "text", text: output.message }], structuredContent: output };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      description:
        "Report the progress of one bulk order import you started for this company: rows done, rows failed with reasons and whether it has finished. Returns at most 10 failed-row examples plus the number omitted. Use after bulk_import_orders to check whether it finished and what to fix.",
      inputSchema: getImportStatusInput,
      outputSchema: getImportStatusOutput,
      annotations: { title: "Get Bulk Import Status", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ importId }, extra) => {
      const actor = getActor(extra);
      const record = await forTenant(actor, async (client) => {
        const found = await tenantQuery(client, actor.orgId, getImportStatusSql, [actor.orgId, importId, actor.userId]);
        if (!found.rowCount) return null;
        const failures = await tenantQuery(client, actor.orgId, getImportFailuresSql, [actor.orgId, importId, MAX_FAILURE_EXAMPLES + 1]);
        return { import: found.rows[0], failures: failures.rows };
      });
      if (!record) {
        return {
          isError: true,
          content: [{ type: "text", text: "No import with that ID was found for your account." }],
          _meta: { cacheScope: "private" },
        };
      }

      const status = importStatusSchema.parse(record.import.status);
      const finished = ["completed", "completed_with_errors", "refused", "failed"].includes(status);
      const totalRows = Number(record.import.total_rows);
      const rowsDone = Number(record.import.succeeded_rows);
      const rowsFailed = Number(record.import.failed_rows);
      const failures = record.failures.slice(0, MAX_FAILURE_EXAMPLES).map((row) => ({
        rowNumber: Number(row.row_number),
        reason: String(row.reason ?? "Row failed.").slice(0, 200),
      }));
      const failuresOmitted = Math.max(0, rowsFailed - failures.length);
      const reason = record.import.reason ? String(record.import.reason).slice(0, 300) : undefined;

      const headline = finished
        ? `Import ${importId} is finished: ${rowsDone} row(s) imported, ${rowsFailed} row(s) failed.`
        : `Import ${importId} is still ${status === "queued" ? "queued" : "processing"}: ${rowsDone} of ${totalRows} row(s) imported so far.`;
      const failureHint = failures.length
        ? ` Check row(s) ${failures.map((row) => row.rowNumber).join(", ")}${failuresOmitted ? ` and ${failuresOmitted} more` : ""}.`
        : "";
      const output = getImportStatusOutput.parse({
        importId, status, finished, totalRows, rowsDone, rowsFailed,
        ...(reason ? { reason } : {}),
        failures, failuresOmitted,
        message: `${headline}${reason ? ` ${reason}` : ""}${failureHint}`,
      });
      return {
        content: [{ type: "text", text: output.message }],
        structuredContent: output,
        _meta: { cacheScope: "private" },
      };
    },
  );
}
