---
name: monthly-sales-review
description: "Prepare a monthly sales review for the signed-in company using Stockroom's sales tools. Use when the user asks for a monthly sales review, month-end recap, sales performance summary, or recommendations based on sales trends. Guides data collection, widget choice, and a short narrative summary."
---

# Monthly sales review

Turn the signed-in company's sales data into a short, accurate review with a chart, a supporting orders table, and practical recommendations. Every tool is already scoped to the company from the verified access token: never ask for or pass a company ID, user ID, or SQL.

## 1. Gather the data

Each tool's description states its own limits, units and rules that hold on every call; this skill adds the order of calls and how to combine their results.

1. Start with `get_sales_summary` using `by: "month"` to get the monthly trend. This is the headline series for the review.
2. Call `get_sales_summary` again with `by: "product"` and `by: "customer"` to identify the strongest products and customers.
3. Use `answer_business_question` for exact reviewed figures the chart does not give, such as `average_order_value`, `revenue_by_category`, `orders_by_month`, `daily_revenue`, `repeat_customers`, or `top_cities`.
4. Call `list_orders` with `from` and `to` dates for the review period to inspect individual orders, optionally narrowed by `customerId` or `productId` from step 2. Say plainly in the narrative if a result was `truncated` instead of claiming the list is complete.
5. Before recommending discounts, returns, or credit terms, call `search_sales_policy` and follow its citation and abstention rules; report any `abstained` result rather than inventing terms.
6. Call `find_products` when a recommendation needs a product code or description.

Never invent or submit SQL; `describe_schema` explains the tables, and `compare_designs` is only for explaining flat versus normalized designs. Do not call `create_order` or `open_order_form` as part of a review.

## 2. Choose the widgets

The right widget comes from the right tool: each app tool attaches its widget automatically, so call the tool and let the host render it rather than naming a `ui://` resource yourself.

| What the review needs | Call | Widget shown |
| --- | --- | --- |
| Monthly trend, product ranking, or top customers | `get_sales_summary` with `by: "month"`, `"product"`, or `"customer"` | `ui://stockroom/sales-chart.html` (interactive bar chart) |
| Individual orders with dates, customers, and totals for the period | `list_orders` | `ui://stockroom/orders-table.html` (interactive, filterable table) |
| Placing a new order after the review, only if the user asks | `open_order_form` | `ui://stockroom/order-form.html` (order-entry form) |

Show the chart for trends and rankings, and the table only when individual orders add useful detail. Do not repeat the same breakdown as both a chart and a table, and keep the response short enough to read comfortably.

## 3. Write the narrative summary

Write a short summary (roughly three to five sentences) followed by two or three recommendations:

- Name the period and report the numbers exactly as the tools returned them. Exact totals, averages, and growth figures come from tool outputs, never from mental arithmetic; if a figure is not in a tool output, say so rather than estimating it.
- Compare the latest month with earlier months, and connect the strongest products or customers to the overall trend.
- Tie each recommendation to a specific number or a cited policy passage (`document` and `line`). State the recommended action and why the data supports it.
- Mention any `truncated` order list or `abstained` policy search so the user knows what the review does and does not cover.
- If the client has also loaded this server's `company-playbook` skill, apply its company-specific targets, product terms, and sign-off rules when writing recommendations; never guess a company's rules.
- Keep company-specific facts out of the shared review procedure itself, and never include identifiers or data from another company.

## 4. Before you finish

- The trend chart came from `get_sales_summary`, and the orders table came from `list_orders` when individual orders mattered.
- Every number matches a tool output, and every policy claim cites `document` and `line` or states that policies do not cover it.
- The recommendations are short, specific, and supported by the data or the company's own rules.
