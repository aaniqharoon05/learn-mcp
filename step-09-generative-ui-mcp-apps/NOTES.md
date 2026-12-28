https://learn-mcp-step-09.aaniq-mcp.workers.dev/mcp

## Is step mein kia banaya

Stockroom ke liye teen React MCP Apps widgets banaye aur step 08 ke server par add kiye, sirf standard `@modelcontextprotocol/ext-apps` APIs use kar ke (na Claude-specific, na ChatGPT-specific):

- **Orders Table** (`ui://stockroom/orders-table.html`) → `list_orders` se linked: date, customer, order ID aur total ki table, pagination note aur ~130 KB payload cap ke saath.
- **Sales Chart** (`ui://stockroom/sales-chart.html`) → `get_sales_summary` se linked: month/product/customer ke hisaab se accessible bar chart.
- **Order Form** (`ui://stockroom/order-form.html`) → `open_order_form` se linked: customer aur product dropdowns, multiple line items, aur Submit par `app.callServerTool` se `create_order` call karta hai. `list_order_form_options` app-only helper (`visibility: ["app"]`) sirf widget ke liye hai.

Widget build: `vite.widgets.config.ts` + `vite-plugin-singlefile` har widget ko ek self-contained HTML mein bundlet karta hai (`widget-dist/`), aur `src/widgets.ts` unhein `?raw` import kar ke `text/html;profile=mcp-app` aur deny-by-default CSP ke saath `ui://` resource ke taur par serve karta hai. `build:widgets` script `predev`, `prebuild`, `predeploy` aur `pretest` se pehle chalti hai. Har widget host theme (`applyDocumentTheme`, `applyHostStyleVariables`) aur `containerDimensions` follow karta hai; har tool tenant ko token se resolve karta hai aur text + structuredContent dono return karta hai.

## Run aur test

`npm install`, `npm run build:widgets`, `npm run typecheck`, `npm test`, `npm run dev`, `npm run deploy`. Claude (web/Desktop) aur ChatGPT Plugins mein upar wala `/mcp` URL add kar ke sign-in karein; test company ke liye `npm run db:seed-company -- <org_id>` se demo data aur 1 Nov – 28 Dec 2026 ke orders seed kiye gaye.

Screenshots isi folder mein save hain: `claude (1).png` se `claude (6).png`, `claude_mcp.png`, `chatgpt (1).png` se `chatgpt (3).png`, `chatgpt_mcp.png`.

## Practice answers

Practice: 1A 2B 3C 4D 5A 6B 7D 8C 9B 10C 11D 12A 13D 14C 15A

## Reflection

What I learned: React widgets ko self-contained `ui://` bundles bana kar `registerAppTool` se tools se link karna aur `callServerTool` se widget ko host ke zariye server call karwana seekha.
What was hard: Email verification ki wajah se company list 401 de rahi thi aur `fitRows` mein `orders`/`nextCursor` drop hone se `list_orders` fail ho raha tha; live logs, D1 aur Neon check kar ke dono fix kiye.
What I will learn next on my own: Step 10 ke Skills over MCP aur per-company skills with private caching ko khud padh kar aur apne server par bana kar samjhunga.
