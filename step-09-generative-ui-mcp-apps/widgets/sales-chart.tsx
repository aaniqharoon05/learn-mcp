import { createRoot } from "react-dom/client";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { createWidgetHost, textOf, type WidgetData } from "./shared/host.ts";

type ChartRow = { label: string; value: string; detail: string };

function parseRows(data: WidgetData): ChartRow[] {
  if (!Array.isArray(data.rows)) return [];
  return data.rows.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    return [{
      label: textOf(row.label),
      value: textOf(row.value),
      detail: textOf(row.detail),
    }];
  });
}

function byTitle(by: unknown): string {
  return by === "month" ? "by month" : by === "product" ? "by product" : by === "customer" ? "by customer" : "";
}

function SalesChart({
  data,
  context,
}: {
  data: WidgetData | null;
  context: McpUiHostContext | undefined;
}) {
  const rows = data ? parseRows(data) : [];
  const truncated = typeof data?.truncated === "number" ? data.truncated : 0;
  const dimensions = context?.containerDimensions;
  const maxHeight = dimensions && "maxHeight" in dimensions && typeof dimensions.maxHeight === "number"
    ? Math.max(160, Math.min(dimensions.maxHeight, 600))
    : undefined;
  const amounts = rows.map((row) => Number(row.value));
  const max = Math.max(0, ...amounts.map((amount) => (Number.isFinite(amount) ? amount : 0)));

  return (
    <section>
      <h1 className="widget-title">Sales {byTitle(data?.by)}</h1>
      {data === null ? (
        <p className="widget-empty">Waiting for sales data…</p>
      ) : typeof data.error === "string" ? (
        <p className="widget-error">{data.error}</p>
      ) : rows.length === 0 ? (
        <p className="widget-empty">No sales rows to show.</p>
      ) : (
        <div
          className="widget-scroll"
          style={maxHeight ? { maxHeight } : undefined}
          role="region"
          aria-label={`Sales ${byTitle(data.by)} chart`}
          tabIndex={0}
        >
          <ul className="chart-list">
            {rows.map((row, index) => {
              const amount = amounts[index];
              const width = max > 0 && Number.isFinite(amount) ? Math.max(2, (amount / max) * 100) : 0;
              return (
                <li key={`${row.label}-${index}`} className="chart-row">
                  <span className="chart-label" title={row.label}>{row.label}</span>
                  <div className="chart-track" aria-hidden="true">
                    <div className="chart-bar" style={{ width: `${width}%` }} />
                  </div>
                  <span className="chart-value num">{row.value}</span>
                  {row.detail && <span className="chart-detail">{row.detail}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {truncated > 0 && (
        <p className="widget-note">
          Showing the first {rows.length} rows; {truncated} were omitted to keep the payload small.
        </p>
      )}
    </section>
  );
}

const root = createRoot(document.getElementById("root")!);
const host = createWidgetHost("SalesChart");
let currentData: WidgetData | null = null;
let currentContext: McpUiHostContext | undefined;

function render() {
  root.render(<SalesChart data={currentData} context={currentContext} />);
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
