CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  document_id text NOT NULL CHECK (length(trim(document_id)) > 0),
  title text NOT NULL CHECK (length(trim(title)) > 0),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
  org_id text NOT NULL CHECK (length(trim(org_id)) > 0),
  document_id text NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL CHECK (length(trim(content)) > 0),
  embedding vector(1024),
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

ALTER TABLE products ADD COLUMN description text;
ALTER TABLE products ADD COLUMN product_code text;
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

UPDATE products
SET description = CASE name
  WHEN 'Ceylon Tea 500g' THEN 'Black Ceylon tea leaves packed in a 500 gram retail pouch.'
  WHEN 'Oat Crackers' THEN 'Crisp oat crackers suitable for pantry snacks and light meals.'
  WHEN 'Olive Oil 1L' THEN 'Extra virgin olive oil supplied in a one litre bottle for cooking and dressings.'
  WHEN 'Citrus Juice 1L' THEN 'Refreshing citrus juice supplied in a one litre bottle.'
  ELSE description
END
WHERE name IN ('Ceylon Tea 500g', 'Oat Crackers', 'Olive Oil 1L', 'Citrus Juice 1L');

UPDATE products
SET product_code = CASE name
  WHEN 'Ceylon Tea 500g' THEN 'SKU-TEA-500'
  WHEN 'Oat Crackers' THEN 'SKU-OAT-001'
  WHEN 'Olive Oil 1L' THEN 'SKU-OIL-001'
  WHEN 'Citrus Juice 1L' THEN 'SKU-JUICE-001'
  ELSE product_code
END
WHERE name IN ('Ceylon Tea 500g', 'Oat Crackers', 'Olive Oil 1L', 'Citrus Juice 1L');

CREATE INDEX policy_passages_embedding_hnsw_idx
  ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw_idx
  ON products USING hnsw (description_embedding vector_cosine_ops);
CREATE INDEX products_keyword_search_idx
  ON products USING gin (to_tsvector('simple', coalesce(product_code, '') || ' ' || name || ' ' || coalesce(description, '')));

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_connector;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON policy_documents, policy_passages FROM stockroom_connector;
