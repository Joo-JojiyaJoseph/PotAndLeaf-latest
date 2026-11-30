import { describe, expect, it } from 'vitest';
import { fitsLeft, addPackRow, blankPackRow, defaultPackUnitId, fillRest, packBlockReason, packLabel, packTotals } from './packSplit';

describe('pack split', () => {
  it('works out content, made and left (10 bags x 50 kg, open 1)', () => {
    expect(packTotals([], 1, 50)).toEqual({ content: 50, made: 0, left: 50 });
    const lines = [{ size: '1', qty: '30' }, { size: '0.5', qty: '40' }];
    expect(packTotals(lines, 1, 50)).toEqual({ content: 50, made: 50, left: 0 });
    expect(packTotals(lines, 2, 50).left).toBe(50);
  });

  it('quick add of the same size adds a packet instead of a duplicate row', () => {
    let l = addPackRow([], 1, 'u1');
    l = addPackRow(l, 1, 'u1');
    l = addPackRow(l, 0.5, 'u1');
    expect(l).toHaveLength(2);
    expect(l[0].qty).toBe('2');
    expect(l[1].size).toBe('0.5');
  });

  it('a row keeps the unit it was created with', () => {
    const l = addPackRow(addPackRow([], 1, 'pkt'), 2, 'kg');
    expect(l.map((x) => x.unit_id)).toEqual(['pkt', 'kg']);
  });

  it('fill the rest splits everything, whole multiples of the last size then the remainder', () => {
    let l = addPackRow([], 1, 'u', 30);                 // 30 kg
    const { left } = packTotals(l, 1, 50);              // 20 kg left
    l = fillRest(l, left, 'u');
    expect(packTotals(l, 1, 50).left).toBe(0);
    expect(l).toHaveLength(1);                           // 50 x 1 kg
    expect(l[0].qty).toBe('50');
    let m = addPackRow([], 3, 'u', 1);                   // 3 kg of a 10 kg pack
    m = fillRest(m, packTotals(m, 1, 10).left, 'u');     // 7 left -> 2 x 3 + 1
    expect(packTotals(m, 1, 10).left).toBe(0);
    expect(m.map((x) => [x.size, x.qty])).toEqual([['3', '3'], ['1', '1']]);
  });

  it('fill the rest with no rows makes one packet of the whole content', () => {
    const l = fillRest([], 10, 'u');
    expect(l).toHaveLength(1);
    expect(l[0].size).toBe('10');
  });

  it('fill the rest does nothing when nothing is left', () => {
    const l = addPackRow([], 1, 'u', 10);
    expect(fillRest(l, 0, 'u')).toBe(l);
  });

  it('handles decimals without drift (0.1 kg packets)', () => {
    const l = addPackRow([], 0.1, 'u', 100);
    expect(packTotals(l, 1, 10).left).toBe(0);
  });

  it('chooses a packet-like unit first, then the content unit, then the source unit', () => {
    const units = [{ id: 'a', name: 'Kilogram', short_name: 'kg' }, { id: 'b', name: 'Packet', short_name: 'Pkt' }, { id: 'c', name: 'Bag', short_name: 'Bag' }];
    expect(defaultPackUnitId(units, 'kg', 'c')).toBe('b');
    expect(defaultPackUnitId(units.filter((u) => u.id !== 'b'), 'kg', 'c')).toBe('a');
    expect(defaultPackUnitId([{ id: 'c', name: 'Bag', short_name: 'Bag' }], 'litre', 'c')).toBe('c');
  });

  it('labels packets from size and unit', () => {
    expect(packLabel('0.5', 'kg')).toBe('0.5 kg');
    expect(packLabel(1, '')).toBe('1');
  });

  it('says why the buttons are off', () => {
    const base = { sourceId: 's', batchId: 'b', packsOpened: 1, packSize: 50, packUnit: 'kg', lines: [{ size: '1', qty: '10' }], left: 40 };
    expect(packBlockReason({ ...base, sourceId: '' })).toMatch(/product/);
    expect(packBlockReason({ ...base, batchId: '' })).toMatch(/batch/);
    expect(packBlockReason({ ...base, packSize: 0 })).toMatch(/one pack holds/);
    expect(packBlockReason({ ...base, packUnit: '' })).toMatch(/unit/);
    expect(packBlockReason({ ...base, packsOpened: 0 })).toMatch(/how many packs/);
    expect(packBlockReason({ ...base, lines: [] })).toMatch(/at least one/);
    expect(packBlockReason({ ...base, lines: [blankPackRow('u')] })).toMatch(/needs a size/);
    expect(packBlockReason(base)).toMatch(/40 kg is still unsplit/);
    expect(packBlockReason({ ...base, left: -2 })).toMatch(/2 kg more/);
    expect(packBlockReason({ ...base, left: 0 })).toBe('');
  });

  it('does not allow adding past what is left', () => {
    expect(fitsLeft(1, 0)).toBe(false);
    expect(fitsLeft(1, 0.9)).toBe(false);
    expect(fitsLeft(0.5, 0.5)).toBe(true);
    expect(fitsLeft(0.1, 0.3, 3)).toBe(true);
    expect(fitsLeft(0.1, 0.3, 4)).toBe(false);
  });
});
