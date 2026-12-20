CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  org_id text NOT NULL,
  order_id text NOT NULL,
  order_date date NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_names text NOT NULL,
  category_name text NOT NULL,
  unit_price numeric(10, 2) NOT NULL,
  quantity integer NOT NULL,
  line_total numeric(12, 2) NOT NULL
);

INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city,
   product_names, category_name, unit_price, quantity, line_total)
VALUES
  ('demo-stockroom', 'SO-25001', '2025-01-08', 'Amina Rahman', 'amina@northstar.example', 'Lahore', 'Ceylon Tea 500g', 'Beverages', 8.50, 12, 102.00),
  ('demo-stockroom', 'SO-25001', '2025-01-08', 'Amina Rahman', 'amina@northstar.example', 'Lahore', 'Oat Crackers', 'Pantry', 4.25, 20, 85.00),
  ('demo-stockroom', 'SO-25002', '2025-01-19', 'Bilal Khan', 'bilal@riverbend.example', 'Karachi', 'Ceylon Tea 500g', 'Beverages', 8.50, 8, 68.00),
  ('demo-stockroom', 'SO-25003', '2025-02-03', 'Sana Malik', 'sana@greenway.example', 'Islamabad', 'Olive Oil 1L', 'Cooking', 14.00, 6, 84.00),
  ('demo-stockroom', 'SO-25004', '2025-02-14', 'Amina Rahman', 'amina@northstar.example', 'Lahore', 'Ceylon Tea 500g', 'Beverages', 8.50, 16, 136.00),
  ('demo-stockroom', 'SO-25004', '2025-02-14', 'Amina Rahman', 'amina@northstar.example', 'Lahore', 'Citrus Juice 1L', 'Beverages', 3.75, 24, 90.00),
  ('demo-stockroom', 'SO-25005', '2025-03-02', 'Bilal Khan', 'bilal@riverbend.example', 'Karachi', 'Oat Crackers', 'Pantry', 4.25, 10, 42.50),
  ('demo-stockroom', 'SO-25006', '2025-04-11', 'Sana Malik', 'sana@greenway.example', 'Islamabad', 'Olive Oil 1L', 'Cooking', 14.00, 4, 56.00),
  ('demo-stockroom', 'SO-25007', '2025-05-21', 'Amina Rahman', 'amina@northstar.example', 'Lahore', 'Ceylon Tea 500g; Oat Crackers', 'Beverages; Pantry', 8.50, 5, 42.50),
  ('demo-stockroom', 'SO-25008', '2025-07-09', 'Bilal Khan', 'bilal@riverbend.example', 'Karachi', 'Citrus Juice 1L', 'Beverages', 3.75, 30, 112.50),
  ('demo-stockroom', 'SO-25009', '2025-09-17', 'Sana Malik', 'sana@greenway.example', 'Islamabad', 'Oat Crackers', 'Pantry', 4.25, 18, 76.50),
  ('demo-stockroom', 'SO-25010', '2025-12-03', 'Amina Rahman', 'amina@northstar.example', 'Lahore', 'Olive Oil 1L; Citrus Juice 1L', 'Cooking; Beverages', 14.00, 3, 42.00),
  ('demo-stockroom', 'SO-25011', '2025-12-19', 'Hassan Iqbal', 'hassan@harbor.example', 'Quetta', 'Olive Oil 1L', 'Cooking', 14.00, 2, 28.00);
