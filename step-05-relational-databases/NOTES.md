Live MCP URL: https://learn-mcp-step-05.aaniq-mcp.workers.dev/mcp

# Step 05: Relational design walkthrough

## From the flat sheet to 3NF

The staging row repeats customer facts and product facts on every order line. A few `product_names` and `category_name` cells also contain semicolon-separated values, so they hold more than one value and cannot be joined or constrained as individual products.

### First normal form (1NF)

Rule: one value per cell and no repeating groups. `product_names` and `category_name` break the rule on orders `SO-25007` and `SO-25010`. The normalization migration splits the paired names into one `order_items` row per product. Customer and product details then get their own rows instead of being copied into every order line.

### Second normal form (2NF)

Rule: each non-key fact depends on the whole key. An order item is identified by `(org_id, order_id, line_number)`. A product's name, category and current list price describe the product, not a particular order line; they live in `products` and `categories`, joined through `(org_id, product_id)` and `(org_id, category_id)`. The order-line `quantity` and sale-time `unit_price` describe that line.

### Third normal form (3NF)

Rule: non-key facts depend on the key, the whole key and nothing but the key. In the flat rows, customer name, email and city depend on the customer, not on the order line. Product category name depends on the category, not on the product row's key. The schema stores customer facts in `customers`, category facts in `categories`, and each product's category link in `products`.

`order_items.unit_price` is a deliberate historical copy: it records the agreed price at the time of sale. Later catalog price changes must not rewrite old orders.

Migration 003 leaves one older Amina row in the flat spreadsheet with `Multan` while the normalized customer record keeps the latest city, `Lahore`. That intentional difference lets `compare_designs` show the update anomaly with `customer_cities`.

## ER diagram

```mermaid
erDiagram
  CUSTOMERS {
    text org_id PK
    uuid customer_id PK
    text full_name
    text email UK
    text city
  }
  CATEGORIES {
    text org_id PK
    uuid category_id PK
    text name UK
  }
  PRODUCTS {
    text org_id PK
    uuid product_id PK
    uuid category_id FK
    text name UK
    numeric list_price
  }
  ORDERS {
    text org_id PK
    text order_id PK
    uuid customer_id FK
    date order_date
  }
  ORDER_ITEMS {
    text org_id PK
    text order_id PK,FK
    int line_number PK
    uuid product_id FK
    int quantity
    numeric unit_price
  }
  CUSTOMERS ||--o{ ORDERS : places
  ORDERS ||--|{ ORDER_ITEMS : contains
  CATEGORIES ||--o{ PRODUCTS : groups
  PRODUCTS ||--o{ ORDER_ITEMS : sold_as
```

Every primary and foreign key that crosses tables includes `org_id`. That makes a cross-company reference impossible even if two companies happen to use the same local identifier.

## Copy demo rows into my company

After you have signed in and know your company's `org_id`, run `node scripts/seed-company.mjs <org_id>` from this folder. The script copies the demo company's normalized rows into that company in one transaction. Keep the ID private if it identifies a real customer or tenant.

## Practice answers

Practice: 1C 2A 3D 4B 5A 6C 7B 8D 9A 10C 11D 12C 13B 14B 15A

## Reflection

Replace these prompts with three lines in your own words before submitting:

- What I learned: I learn modelling business data , normalizing tables , understanding sql , connecting worker with neon , designing read-only mcp tool
- What was hard and how I got past it: Deciding how the data represent
- What I will learn next on my own: Which db or sql concept still need to practice