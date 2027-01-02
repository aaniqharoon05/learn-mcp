import { createRoot } from "react-dom/client";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { createWidgetHost, textOf, type WidgetData } from "./shared/host.ts";

type Summary = {
  periodStart?: string;
  periodEnd?: string;
  totals?: { orderCount?: number; units?: number; revenue?: number };
  monthly?: Array<{ month: string; orders: number; revenue: number }>;
  topProducts?: Array<{ productName: string; units: number; revenue: number }>;
  topCustomers?: Array<{ customerName: string; orders: number; revenue: number }>;
  pageCount?: number;
};

type TaskPayload = {
  status: string;
  statusMessage: string;
  taskId: string;
  summary: Summary | null;
  message: string;
};

function parsePayload(data: WidgetData | null): TaskPayload | null {
  if (!data) return null;
  // tasks/get returns the DetailedTask itself; the completed task's `result`
  // carries the CallToolResult with structuredContent holding the summary.
  const result = data.result && typeof data.result === "object"
    ? (data.result as Record<string, unknown>)
    : null;
  const sc = result?.structuredContent && typeof result.structuredContent === "object"
    ? (result.structuredContent as Record<string, unknown>)
    : null;
  const summaryValue = sc?.summary ?? data.summary;
  const summary = summaryValue && typeof summaryValue === "object"
    ? (summaryValue as Summary)
    : null;
  const status = textOf(data.status || sc?.reportStatus || "working");
  const firstText = Array.isArray(result?.content)
    ? textOf((result.content.find((block) => block && typeof block === "object" && "text" in block) as { text?: unknown } | undefined)?.text)
    : "";
  const message = textOf(sc?.message) || firstText;
  const statusMessage = textOf(data.statusMessage) || status;
  const taskId = textOf(data.taskId || sc?.taskId);
  return { status, statusMessage, taskId, summary, message };
}

const STATUS_LABELS: Record<string, string> = {
  working: "Working",
  input_required: "Confirmation needed",
  completed: "Report ready",
  failed: "Failed",
  cancelled: "Cancelled",
};

function TaskStatus({ data, context }: { data: WidgetData | null; context: McpUiHostContext | undefined }) {
  const task = parsePayload(data);
  const dimensions = context?.containerDimensions;
  const maxHeight = dimensions && "maxHeight" in dimensions && typeof dimensions.maxHeight === "number"
    ? Math.max(180, Math.min(dimensions.maxHeight, 600))
    : undefined;
  const label = STATUS_LABELS[task?.status ?? ""] ?? task?.status ?? "Waiting";
  const isWorking = task === null || task.status === "working";
  const isConfirmation = task?.status === "input_required";

  return (
    <section>
      <h1 className="widget-title">Sales Report Task</h1>
      <div className={`task-status task-status--${task?.status ?? "working"}`}>
        <span className="task-badge" aria-hidden="true">
          {isWorking ? "◌" : isConfirmation ? "?" : task?.status === "completed" ? "✓" : "!"}
        </span>
        <div className="task-headline">
          <strong>{label}</strong>
          <span className="task-step">{task?.statusMessage ?? "Starting…"}</span>
        </div>
      </div>

      {isConfirmation && (
        <p className="widget-note">
          This report is larger than a year. Approve the confirmation form in your chat to continue,
          or decline to cancel it.
        </p>
      )}

      {task?.summary && (
        <div className="widget-scroll" style={maxHeight ? { maxHeight } : undefined}>
          <div className="task-summary">
            <div className="task-period">
              {task.summary.periodStart} to {task.summary.periodEnd} ({task.summary.pageCount ?? 0} page(s))
            </div>
            <dl className="task-totals">
              <div><dt>Orders</dt><dd className="num">{task.summary.totals?.orderCount ?? 0}</dd></div>
              <div><dt>Units</dt><dd className="num">{task.summary.totals?.units ?? 0}</dd></div>
              <div><dt>Revenue</dt><dd className="num">{task.summary.totals?.revenue ?? 0}</dd></div>
            </dl>
            {task.summary.monthly && task.summary.monthly.length > 0 && (
              <table className="orders">
                <thead><tr><th>Month</th><th>Orders</th><th>Revenue</th></tr></thead>
                <tbody>
                  {task.summary.monthly.slice(0, 24).map((row) => (
                    <tr key={row.month}>
                      <td>{row.month}</td>
                      <td className="num">{row.orders}</td>
                      <td className="num">{row.revenue}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {!isWorking && !isConfirmation && !task?.summary && (
        <p className="widget-empty">{task?.message || "No report summary is available for this task."}</p>
      )}
      {task?.taskId && <p className="widget-note">Task ID: {task.taskId}</p>}
    </section>
  );
}

const root = createRoot(document.getElementById("root")!);
const host = createWidgetHost("TaskStatus");
let currentData: WidgetData | null = null;
let currentContext: McpUiHostContext | undefined;

function render() {
  root.render(<TaskStatus data={currentData} context={currentContext} />);
}

host.onResult((data) => {
  currentData = data;
  render();
});
host.onContext((context) => {
  currentContext = context;
  render();
});
render();
void host.connect();
