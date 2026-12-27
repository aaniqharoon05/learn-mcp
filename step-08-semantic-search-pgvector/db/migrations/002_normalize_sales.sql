CREATE TABLE customers (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  customer_id uuid NOT NULL DEFAULT gen_random_uuid(),
  full_name text NOT NULL CHECK (length(trim(full_name)) > 0),
  email text NOT NULL CHECK (position('@' in email) > 1),
  city text NOT NULL CHECK (length(trim(city)) > 0),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE categories (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  category_id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  product_id uuid NOT NULL DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  list_price numeric(10, 2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE orders (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  order_id text NOT NULL CHECK (length(trim(order_id)) > 0),
  customer_id uuid NOT NULL,
  order_date date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  order_id text NOT NULL,
  line_number integer NOT NULL CHECK (line_number > 0),
  product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  -- Snapshot the agreed sale price; catalog price changes must not rewrite history.
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_number),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- 1NF: split any semicolon-separated product/category cells into one value per row.
-- Customer and product facts are then moved to the tables that describe them.
INSERT INTO customers (org_id, full_name, email, city)
SELECT DISTINCT ON (org_id, customer_email)
  org_id, trim(customer_name), lower(trim(customer_email)), trim(customer_city)
FROM staging.flat_sales
ORDER BY org_id, customer_email, order_date DESC, order_id DESC;

INSERT INTO categories (org_id, name)
SELECT DISTINCT s.org_id, trim(c.category_name)
FROM staging.flat_sales AS s
CROSS JOIN LATERAL unnest(string_to_array(s.category_name, ';')) AS c(category_name)
ORDER BY s.org_id, trim(c.category_name);

INSERT INTO products (org_id, category_id, name, list_price)
SELECT s.org_id, c.category_id, trim(p.product_name), min(s.unit_price)
FROM staging.flat_sales AS s
CROSS JOIN LATERAL unnest(
  string_to_array(s.product_names, ';'), string_to_array(s.category_name, ';')
) AS item(product_name, category_name)
JOIN categories AS c ON c.org_id = s.org_id AND c.name = trim(item.category_name)
CROSS JOIN LATERAL (SELECT item.product_name, item.category_name) AS p
GROUP BY s.org_id, c.category_id, trim(p.product_name)
ORDER BY s.org_id, trim(p.product_name);

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT DISTINCT s.org_id, s.order_id, c.customer_id, s.order_date
FROM staging.flat_sales AS s
JOIN customers AS c ON c.org_id = s.org_id AND c.email = lower(trim(s.customer_email))
ORDER BY s.org_id, s.order_id;

INSERT INTO order_items (org_id, order_id, line_number, product_id, quantity, unit_price)
WITH expanded AS (
  SELECT s.org_id, s.order_id, s.order_date, s.customer_email, s.product_names,
         item.product_name, item.category_name, s.quantity, item.ordinality,
         row_number() OVER (
           PARTITION BY s.org_id, s.order_id
           ORDER BY s.order_date, s.product_names, item.ordinality
         )::integer AS line_number
  FROM staging.flat_sales AS s
  CROSS JOIN LATERAL unnest(
    string_to_array(s.product_names, ';'), string_to_array(s.category_name, ';')
  ) WITH ORDINALITY AS item(product_name, category_name, ordinality)
)
SELECT e.org_id, e.order_id, e.line_number, p.product_id, e.quantity, p.list_price
FROM expanded AS e
JOIN products AS p ON p.org_id = e.org_id AND p.name = trim(e.product_name)
JOIN categories AS c
  ON c.org_id = p.org_id
 AND c.category_id = p.category_id
 AND c.name = trim(e.category_name)
ORDER BY e.org_id, e.order_id, e.line_number;
