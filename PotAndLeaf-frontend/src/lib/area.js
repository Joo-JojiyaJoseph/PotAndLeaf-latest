// Area is kept in square feet in the database. Customers see square meter with square feet in brackets.
export const SQM_PER_SQFT = 0.09290304;

export const sqftToSqm = (sqft) => Math.round(Number(sqft || 0) * SQM_PER_SQFT * 100) / 100;
export const sqmToSqft = (sqm) => Math.round((Number(sqm || 0) / SQM_PER_SQFT) * 100) / 100;

const trim = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });

/** 1000 → "92.9 sq m (1,000 sq ft)". Empty when there is no area. */
export function formatArea(sqft) {
  if (sqft === null || sqft === undefined || sqft === '' || Number(sqft) === 0) return '';
  return `${trim(sqftToSqm(sqft))} sq m (${trim(sqft)} sq ft)`;
}
