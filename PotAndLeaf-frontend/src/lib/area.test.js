import { describe, expect, it } from 'vitest';
import { formatArea, sqftToSqm, sqmToSqft } from './area';

describe('area', () => {
  it('shows square meter with square feet in brackets', () => {
    expect(formatArea(1000)).toBe('92.9 sq m (1,000 sq ft)');
    expect(formatArea(0)).toBe('');
    expect(formatArea(null)).toBe('');
  });
  it('converts both ways', () => {
    expect(sqftToSqm(1000)).toBe(92.9);
    expect(sqmToSqft(92.9)).toBeCloseTo(999.98, 1);
  });
});
