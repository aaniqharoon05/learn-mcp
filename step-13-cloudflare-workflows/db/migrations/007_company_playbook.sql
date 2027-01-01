ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS sales_targets text NOT NULL DEFAULT '' CHECK (char_length(sales_targets) <= 1000),
  ADD COLUMN IF NOT EXISTS product_terms text NOT NULL DEFAULT '' CHECK (char_length(product_terms) <= 1000),
  ADD COLUMN IF NOT EXISTS signoff_steps text NOT NULL DEFAULT '' CHECK (char_length(signoff_steps) <= 1000);
