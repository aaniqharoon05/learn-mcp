const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;

type WorkersAi = { run: (model: string, input: { text: string[] }) => Promise<unknown> };

function validateVectors(value: unknown, count: number): number[][] {
  const data = value && typeof value === "object" && "data" in value
    ? (value as { data?: unknown }).data
    : value;
  if (!Array.isArray(data) || data.length !== count || data.some((vector) =>
    !Array.isArray(vector) || vector.length !== DIMENSIONS || vector.some((number) => typeof number !== "number" || !Number.isFinite(number)))) {
    throw new Error(`Workers AI returned invalid embeddings: expected ${count} vectors of ${DIMENSIONS} numbers.`);
  }
  return data as number[][];
}

const TEST_STOP_WORDS = new Set("a an and are can company's do for from give how in is may of on order the their this to what who with without".split(" "));
const TEST_SYNONYMS = new Map([
  ["discounts", "discount"], ["off", "discount"],
  ["items", "item"], ["returned", "return"], ["returns", "return"], ["returning", "return"],
  ["customers", "customer"], ["orders", "order"], ["terms", "term"],
  ["approved", "approve"], ["approval", "approve"], ["approves", "approve"],
  ["policies", "policy"], ["rules", "rule"], ["expenses", "expense"],
]);

function testVector(text: string): number[] {
  const vector = Array.from({ length: DIMENSIONS }, () => 0);
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g)?.map((token) => TEST_SYNONYMS.get(token) ?? token)
    .filter((token) => !TEST_STOP_WORDS.has(token)) ?? [];
  for (const token of tokens) {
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

export async function embed(text: string[], ai?: WorkersAi): Promise<number[][]> {
  if (text.length === 0) return [];
  if (process.env.AP_EMBEDDINGS === "test") return text.map(testVector);
  if (!ai) throw new Error("Workers AI is unavailable; pass the AI binding or set AP_EMBEDDINGS=test.");
  const result = await ai.run(MODEL, { text });
  return validateVectors(result, text.length);
}

export const embeddingModel = MODEL;
export const embeddingDimensions = DIMENSIONS;
