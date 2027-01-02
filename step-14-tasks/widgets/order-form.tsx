import { createRoot } from "react-dom/client";
import { useEffect, useState, type FormEvent } from "react";
import { callTool, createWidgetHost, textOf, type WidgetData } from "./shared/host.ts";

type CustomerOption = { customerId: string; name: string };
type ProductOption = { productId: string; name: string; listPrice: string };
type FormOptions = { customers: CustomerOption[]; products: ProductOption[] };
type CreatedOrder = { orderId: string; itemCount: number; total: string };
type Line = { productId: string; quantity: string };

const host = createWidgetHost("OrderForm");
// Wait for the ui/initialize handshake before calling any server tool.
const connected = host.connect();

function readOptions(data: WidgetData): FormOptions {
  const customers = Array.isArray(data.customers)
    ? data.customers.flatMap((item): CustomerOption[] =>
        item && typeof item === "object" && typeof (item as Record<string, unknown>).customerId === "string"
          ? [{
              customerId: (item as Record<string, unknown>).customerId as string,
              name: textOf((item as Record<string, unknown>).name),
            }]
          : [])
    : [];
  const products = Array.isArray(data.products)
    ? data.products.flatMap((item): ProductOption[] =>
        item && typeof item === "object" && typeof (item as Record<string, unknown>).productId === "string"
          ? [{
              productId: (item as Record<string, unknown>).productId as string,
              name: textOf((item as Record<string, unknown>).name),
              listPrice: textOf((item as Record<string, unknown>).listPrice),
            }]
          : [])
    : [];
  return { customers, products };
}

function OrderForm({ result }: { result: WidgetData | null }) {
  const [options, setOptions] = useState<FormOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<CreatedOrder | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        await connected;
        // open_order_form delivers options in ontoolresult. If the form was
        // opened another way, use a standard MCP Apps tool call through the
        // host (which forwards to /mcp as the signed-in user).
        const loaded = initialOptions
          ? readOptions(initialOptions)
          : readOptions(await callTool<WidgetData>(host, "list_order_form_options"));
        if (!active) return;
        setOptions(loaded);
        setCustomerId(loaded.customers[0]?.customerId ?? "");
        setLines([{ productId: loaded.products[0]?.productId ?? "", quantity: "1" }]);
      } catch (error) {
        if (active) setLoadError(error instanceof Error ? error.message : "Could not load form options.");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const toolResultOrderId = typeof result?.orderId === "string" ? result.orderId : null;
  const created = submitted ?? (toolResultOrderId
    ? {
        orderId: toolResultOrderId,
        itemCount: Number(result?.itemCount ?? 0),
        total: textOf(result?.total),
      }
    : null);

  function updateLine(index: number, patch: Partial<Line>) {
    setLines((current) => current.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    const items = lines.map((line) => ({ productId: line.productId, quantity: Number(line.quantity) }));
    if (!customerId) {
      setSubmitError("Choose a customer.");
      return;
    }
    if (items.length === 0 || items.some((item) =>
      !item.productId || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000
    )) {
      setSubmitError("Choose a product and enter a whole quantity from 1 to 10000 for each line.");
      return;
    }
    setSubmitting(true);
    try {
      const order = await callTool<CreatedOrder>(host, "create_order", { customerId, items });
      setSubmitted(order);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "Could not create the order.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section>
      <h1 className="widget-title">New order</h1>
      {created ? (
        <div className="form-success">
          <p>Order <strong>{created.orderId}</strong> created with {created.itemCount} line(s), total {created.total}.</p>
          <button type="button" onClick={() => { setSubmitted(null); setSubmitError(null); }}>
            Create another order
          </button>
        </div>
      ) : loadError ? (
        <p className="widget-error">{loadError}</p>
      ) : options === null ? (
        <p className="widget-empty">Loading customers and products…</p>
      ) : options.customers.length === 0 || options.products.length === 0 ? (
        <p className="widget-empty">This company has no customers or products to build an order from.</p>
      ) : (
        <form className="form-grid" onSubmit={handleSubmit}>
          <div className="form-field">
            <label htmlFor="order-customer">Customer</label>
            <select
              id="order-customer"
              value={customerId}
              onChange={(event) => setCustomerId(event.target.value)}
            >
              {options.customers.map((customer) => (
                <option key={customer.customerId} value={customer.customerId}>{customer.name}</option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <span>Items</span>
            <div className="form-lines">
              {lines.map((line, index) => (
                <div className="form-line" key={index}>
                  <select
                    aria-label={`Product for line ${index + 1}`}
                    value={line.productId}
                    onChange={(event) => updateLine(index, { productId: event.target.value })}
                  >
                    {options.products.map((product) => (
                      <option key={product.productId} value={product.productId}>
                        {product.name} ({product.listPrice})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    step={1}
                    aria-label={`Quantity for line ${index + 1}`}
                    value={line.quantity}
                    onChange={(event) => updateLine(index, { quantity: event.target.value })}
                  />
                  <button
                    type="button"
                    aria-label={`Remove line ${index + 1}`}
                    disabled={lines.length === 1}
                    onClick={() => setLines((current) => current.filter((_, i) => i !== index))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="form-actions">
            <button
              type="button"
              disabled={lines.length >= 50}
              onClick={() => setLines((current) => [...current, { productId: options.products[0]?.productId ?? "", quantity: "1" }])}
            >
              Add line
            </button>
            <button type="submit" disabled={submitting}>
              {submitting ? "Creating…" : "Submit order"}
            </button>
          </div>
          {submitError && <p className="widget-error">{submitError}</p>}
        </form>
      )}
    </section>
  );
}

const root = createRoot(document.getElementById("root")!);
let currentResult: WidgetData | null = null;
let initialOptions: WidgetData | null = null;

function render() {
  root.render(<OrderForm result={currentResult} />);
}

host.onResult((data) => {
  currentResult = data;
  if (Array.isArray(data.customers) && Array.isArray(data.products)) initialOptions = data;
  render();
});
render();
