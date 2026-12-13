// Saved application mixes: a named set of products and rates that fills the
// Log Application form in one pick.

export interface MixLine {
  productId: string;
  productName: string;
  customName: string;
  category: string;
  target: string;
  rei_hours: string;
  n_lbs_per_1000: string;
  rate_per_1000: string;
  rate_unit: string;
  reapply_gdd: string;
  quantity_used: string;
  cost: string;
  // What this line costs per 1,000 sq ft, so it can be rescaled to any area.
  cost_per_1000: string;
}

export interface SavedMix {
  id: string;
  name: string;
  area_sqft: number | null;
  lines: MixLine[];
}

// How many of each rate unit make one of the unit the product is stocked in.
const SMALLER_UNITS: [RegExp, string, Record<string, number>][] = [
  [/^gal/i, "gal", { oz: 128 }],
  [/^(qt|quart)/i, "qt", { oz: 32 }],
  [/^(pt|pint)/i, "pt", { oz: 16 }],
  [/^(lb|pound)/i, "lb", { oz: 16 }],
];

// Units a rate can be typed in for a product stocked in `productUnit`.
export function rateUnitsFor(productUnit: string): string[] {
  const match = SMALLER_UNITS.find(([pattern]) => pattern.test(productUnit.trim()));
  return match ? ["oz", productUnit] : [productUnit];
}

// Multiply an amount in `rateUnit` by this to get the product's stock unit.
export function rateFactor(rateUnit: string, productUnit: string): number {
  if (!rateUnit || rateUnit === productUnit) return 1;
  const match = SMALLER_UNITS.find(([pattern]) => pattern.test(productUnit.trim()));
  const perStockUnit = match?.[2][rateUnit];
  return perStockUnit ? 1 / perStockUnit : 1;
}
