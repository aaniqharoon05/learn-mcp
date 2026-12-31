const DIMENSIONS = 1024;
const STOP_WORDS = new Set("a an and are can company's do for from give how in is may of on order the their this to what who with without".split(" "));
const SYNONYMS = new Map([
  ["discounts", "discount"], ["off", "discount"],
  ["items", "item"], ["returned", "return"], ["returns", "return"], ["returning", "return"],
  ["customers", "customer"], ["orders", "order"], ["terms", "term"],
  ["approved", "approve"], ["approval", "approve"], ["approves", "approve"],
  ["policies", "policy"], ["rules", "rule"], ["expenses", "expense"],
]);

function tokens(text) {
  return text.toLowerCase().match(/[a-z0-9]+/g)?.map((token) => SYNONYMS.get(token) ?? token)
    .filter((token) => !STOP_WORDS.has(token)) ?? [];
}

export function testVector(text) {
  const vector = Array.from({ length: DIMENSIONS }, () => 0);
  for (const token of tokens(text)) {
    let hash = 2166136261;
    for (const character of token) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    vector[hash % DIMENSIONS] += 1;
  }
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / length);
}
