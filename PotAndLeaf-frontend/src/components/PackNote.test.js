import { describe, expect, it } from 'vitest';
import { packText } from './PackNote';

describe('packText', () => {
  it('shows packs × content = total in any unit', () => {
    expect(packText(10, 50, 'kg')).toBe('10 × 50 kg = 500 kg');
    expect(packText(10, 50, 'pcs')).toBe('10 × 50 pcs = 500 pcs');
    expect(packText(3, 12.5, 'litre')).toBe('3 × 12.5 litre = 37.5 litre');
    expect(packText(2, 50, 'kg', 100)).toBe('2 × 50 kg = 100 kg');
  });
  it('shows nothing without a pack content', () => {
    expect(packText(10, null, 'kg')).toBe('');
    expect(packText(10, 0, 'kg')).toBe('');
  });
});
