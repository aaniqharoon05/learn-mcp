export const policies = [
  {
    orgId: "demo-stockroom",
    documents: [
      { documentId: "discounts.md", title: "Discount policy", rules: [
        "1. Sales staff may offer up to 10% off a new customer's first order without manager approval.",
        "2. Discounts above 10% require approval from the sales manager before the quote is sent.",
      ] },
      { documentId: "returns.md", title: "Returns policy", rules: [
        "1. Unopened items may be returned within 30 days with the original invoice.",
        "2. Opened food and beverage items cannot be returned unless they are damaged on arrival.",
      ] },
      { documentId: "credit-terms.md", title: "Credit terms policy", rules: [
        "1. Approved business customers may request net-30 payment terms.",
        "2. New customers must pay the first two orders before credit terms are considered.",
      ] },
    ],
  },
  {
    orgId: "company-b",
    documents: [
      { documentId: "discounts.md", title: "Discount policy", rules: [
        "1. Sales staff may offer up to 5% off a new customer's first order without manager approval.",
        "2. Discounts above 5% require approval from the sales manager before the quote is sent.",
      ] },
      { documentId: "returns.md", title: "Returns policy", rules: [
        "1. Unopened items may be returned within 45 days with the original invoice.",
        "2. Opened food and beverage items cannot be returned unless they are damaged on arrival.",
      ] },
      { documentId: "credit-terms.md", title: "Credit terms policy", rules: [
        "1. Approved business customers may request net-45 payment terms.",
        "2. New customers must pay the first two orders before credit terms are considered.",
      ] },
    ],
  },
];
