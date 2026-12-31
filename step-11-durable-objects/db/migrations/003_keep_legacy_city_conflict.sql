-- Preserve a spreadsheet update anomaly for the comparison tool: this one
-- older sales row disagrees with the normalized customer's latest city.
UPDATE staging.flat_sales
SET customer_city = 'Multan'
WHERE org_id = 'demo-stockroom'
  AND order_id = 'SO-25001'
  AND customer_email = 'amina@northstar.example';
