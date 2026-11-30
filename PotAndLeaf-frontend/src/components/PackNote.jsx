import { fmtNum } from '../lib/packSplit';

/** "10 × 50 kg = 500 kg" under a line item, when the product has a pack content (any unit: kg, pcs, litre…). */
export function packText(qty, size, unit, total) {
  if (!(Number(size) > 0)) return '';
  const t = total ?? Number(qty) * Number(size);
  return `${fmtNum(qty)} × ${fmtNum(size)} ${unit || ''} = ${fmtNum(t)} ${unit || ''}`.replace(/\s+/g, ' ').trim();
}

export default function PackNote({ item, qty, className = '' }) {
  const text = packText(qty ?? item?.qty, item?.pack_size, item?.pack_unit, qty === undefined ? item?.pack_total : undefined);
  if (!text) return null;
  return <span className={`mt-0.5 block text-xs font-normal text-muted ${className}`}>{text}</span>;
}
