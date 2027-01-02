import { createRoot } from "react-dom/client";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { createWidgetHost, textOf, type WidgetData } from "./shared/host.ts";

type OrderRow = {
  orderId: string;
  orderDate: string;
  customer: string;
  total: string;
};

function parseOrders(data: WidgetData): OrderRow[] {
  if (!Array.isArray(data.orders)) return [];
  return data.orders.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    return [{
      orderId: textOf(row.orderId),
      orderDate: textOf(row.orderDate),
      customer: textOf(row.customer),
      total: textOf(row.total),
    }];
  });
}

function OrdersTable({
  data,
  context,
}: {
  data: WidgetData | null;
  context: McpUiHostContext | undefined;
}) {
  const rows = data ? parseOrders(data) : [];
  const truncated = typeof data?.truncated === "number" ? data.truncated : 0;
  const dimensions = context?.containerDimensions;
  // Respect the host's available height when it tells us, with a sensible floor.
  const maxHeight = dimensions && "maxHeight" in dimensions && typeof dimensions.maxHeight === "number"
    ? Math.max(160, Math.min(dimensions.maxHeight, 600))
    : undefined;

  return (
    <section>
      <h1 className="widget-title">Orders {data ? `(${rows.length})` : ""}</h1>
      {data === null ? (
        <p className="widget-empty">Waiting for orders…</p>
      ) : typeof data.error === "string" ? (
        <p className="widget-error">{data.error}</p>
      ) : rows.length === 0 ? (
        <p className="widget-empty">No orders to show.</p>
      ) : (
        <div
          className="widget-scroll"
          style={maxHeight ? { maxHeight } : undefined}
          role="region"
          aria-label="Orders table"
          tabIndex={0}
        >
          <table className="orders">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Customer</th>
                <th scope="col">Order</th>
                <th scope="col" className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((order) => (
                <tr key={order.orderId}>
                  <td>{order.orderDate}</td>
                  <td>{order.customer}</td>
                  <td>{order.orderId}</td>
                  <td className="num">{order.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {truncated > 0 && (
        <p className="widget-note">
          Showing the first {rows.length} orders; {truncated} were omitted to keep the payload small. Narrow the filters to see more.
        </p>
      )}
      {typeof data?.nextCursor === "string" && data.nextCursor.length > 0 && (
        <p className="widget-note">More orders are available; ask to continue with the next page.</p>
      )}
    </section>
  );
}

const root = createRoot(document.getElementById("root")!);
const host = createWidgetHost("OrdersTable");
let currentData: WidgetData | null = null;
let currentContext: McpUiHostContext | undefined;

function render() {
  root.render(<OrdersTable data={currentData} context={currentContext} />);
}

// Set handlers before connect(): the first tool result can arrive immediately.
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
