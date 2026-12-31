// Shared product descriptions and codes for bulk seeding and backfilling.
// Descriptions are what pgvector embeds, so they must describe the product in
// the words a buyer would actually use ("tea for retail shelves", "olive oil
// for cooking"), not just repeat the product name.

const CATEGORY_USES = {
  Beverages: "a chilled or hot drink for retail shelves and foodservice",
  Pantry: "a shelf-stable pantry staple for household and wholesale resale",
  Cooking: "a cooking ingredient used in everyday meal preparation",
  Snacks: "a ready-to-eat snack for retail display and impulse purchase",
  Dairy: "a refrigerated dairy item for grocers and cafés",
  Household: "a household cleaning and maintenance supply",
  Breakfast: "a breakfast staple for morning meals and retail display",
  Spices: "a seasoning used to flavour cooked dishes",
};

const CATEGORY_PREFIXES = {
  Beverages: "SKU-BEV",
  Pantry: "SKU-PAN",
  Cooking: "SKU-COOK",
  Snacks: "SKU-SNK",
  Dairy: "SKU-DAI",
  Household: "SKU-HOM",
  Breakfast: "SKU-BRK",
  Spices: "SKU-SPC",
};

export function productDescription(name, categoryName) {
  const use = CATEGORY_USES[categoryName] ?? "a stockroom product for retail distribution";
  return `${name} (${categoryName}): ${use}, supplied for distributors and retailers.`;
}

export function productCode(index, categoryName) {
  const prefix = CATEGORY_PREFIXES[categoryName] ?? "SKU";
  return `${prefix}-${String(index + 1).padStart(4, "0")}`;
}
