import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
  type McpUiToolResultNotification,
} from "@modelcontextprotocol/ext-apps";
import "./styles.css";

export type WidgetData = Record<string, unknown>;
export type ToolResult = McpUiToolResultNotification["params"];

type ResultHandler = (data: WidgetData, result: ToolResult) => void;
type ContextHandler = (context: McpUiHostContext | undefined) => void;

export interface WidgetHost {
  app: App;
  onResult(handler: ResultHandler): void;
  onContext(handler: ContextHandler): void;
  connect(): Promise<void>;
}

export function createWidgetHost(name: string): WidgetHost {
  const app = new App({ name, version: "1.0.0" }, {}, { autoResize: true });
  let resultHandler: ResultHandler = () => {};
  let contextHandler: ContextHandler = () => {};

  function applyContext(context: McpUiHostContext | undefined) {
    if (context?.theme) applyDocumentTheme(context.theme);
    if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
    contextHandler(context);
  }

  // Set handlers before connect(): the host can deliver the first tool result
  // as soon as the handshake completes.
  app.ontoolresult = (result) => {
    const structured = result.structuredContent;
    if (structured && typeof structured === "object") {
      resultHandler(structured as WidgetData, result);
      return;
    }
    const text = result.content?.find((block) => block.type === "text")?.text;
    let parsed: WidgetData;
    try {
      parsed = text ? (JSON.parse(text) as WidgetData) : {};
    } catch {
      parsed = { error: "The tool result was not valid JSON." };
    }
    resultHandler(parsed, result);
  };
  app.onhostcontextchanged = applyContext;

  return {
    app,
    onResult(handler) {
      resultHandler = handler;
    },
    onContext(handler) {
      contextHandler = handler;
    },
    async connect() {
      await app.connect();
      applyContext(app.getHostContext());
    },
  };
}

export function textOf(value: unknown): string {
  return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

// The host proxies callServerTool to the MCP server with the signed-in user's
// OAuth token. The widget never holds a token or a company ID, and the server
// re-checks membership and tenant on every call.
export async function callTool<T extends WidgetData>(
  host: WidgetHost,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await host.app.callServerTool({ name, arguments: args });
  if (result.isError) {
    const text = result.content?.find((block) => block.type === "text")?.text;
    throw new Error(text || `${name} failed.`);
  }
  const structured = result.structuredContent;
  if (structured && typeof structured === "object") return structured as T;
  const text = result.content?.find((block) => block.type === "text")?.text;
  try {
    return (text ? (JSON.parse(text) as T) : ({} as T));
  } catch {
    throw new Error(`Unexpected response from ${name}.`);
  }
}
