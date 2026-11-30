// Pack-content splitting helpers (kept apart from the page so they can be tested).
// A pack split opens whole packs (say 1 bag of 50 kg) and divides ALL of the content into packets.
// A row is { size, qty, unit_id, retail_price... }: `qty` packets, each holding `size` of the pack unit.

export const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
export const fmtNum = (n) => String(round3(n));
export const packLabel = (size, unit) => `${fmtNum(size)} ${unit || ''}`.trim();

const sameSize = (a, b) => Math.abs(Number(a) - Number(b)) < 0.0005;

/** Content opened, content already placed in packets, and what is still unsplit. */
export function packTotals(lines, packsOpened, packSize) {
  const content = round3((Number(packsOpened) || 0) * (Number(packSize) || 0));
  const made = round3(lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.size) || 0), 0));
  return { content, made, left: round3(content - made) };
}

/** Would `qty` more packets of this size still fit in what is left? */
export const fitsLeft = (size, left, qty = 1) => Number(size) * qty <= Number(left) + 0.0005;

/** Add one row of this size, or one more packet to the row that already has this size. */
export function addPackRow(lines, size, unitId, qty = 1) {
  const i = lines.findIndex((l) => sameSize(l.size, size));
  if (i >= 0) return lines.map((l, idx) => (idx === i ? { ...l, qty: String(round3((Number(l.qty) || 0) + qty)) } : l));
  return [...lines, { size: String(round3(size)), qty: String(qty), unit_id: unitId ?? '', weight: 1, retail_price: '' }];
}

/** A blank row for the user to type a custom size into. */
export function blankPackRow(unitId) {
  return { size: '', qty: '1', unit_id: unitId ?? '', weight: 1, retail_price: '' };
}

/** Put everything still unsplit into packets so nothing is left over (same size as the last row where it fits). */
export function fillRest(lines, left, unitId) {
  const remaining = round3(left);
  if (remaining <= 0) return lines;
  const lastSize = Number(lines[lines.length - 1]?.size) || 0;
  if (lastSize <= 0) return addPackRow(lines, remaining, unitId, 1);
  const whole = Math.floor(remaining / lastSize + 1e-9);
  let next = lines;
  if (whole > 0) next = addPackRow(next, lastSize, unitId, whole);
  const rest = round3(remaining - whole * lastSize);
  if (rest > 0.0005) next = addPackRow(next, rest, unitId, 1);
  return next;
}

/** The unit a packet is counted in: a "packet"-like unit if you have one, else the content unit (kg…), else the source unit. */
export function defaultPackUnitId(units, packUnit, sourceUnitId) {
  const norm = (s) => String(s || '').trim().toLowerCase();
  const find = (names) => units.find((u) => names.includes(norm(u.name)) || names.includes(norm(u.short_name)));
  return find(['pkt', 'packet', 'pack', 'packets'])?.id
    ?? (packUnit ? find([norm(packUnit)])?.id : undefined)
    ?? sourceUnitId
    ?? '';
}

/** Why Save / Confirm is off, in words — or '' when everything is fine. */
export function packBlockReason({ sourceId, batchId, packsOpened, packSize, packUnit, lines, left }) {
  if (!sourceId) return 'Choose the bulk product.';
  if (!batchId) return 'Choose the batch.';
  if (!(Number(packSize) > 0)) return 'Enter how much one pack holds (for example 50).';
  if (!packUnit) return 'Choose the unit the pack is measured in (kg, litre…).';
  if (!(Number(packsOpened) > 0)) return 'Enter how many packs to open.';
  if (lines.length === 0) return 'Add at least one packet size.';
  if (lines.some((l) => !(Number(l.size) > 0))) return 'Every packet needs a size.';
  if (lines.some((l) => !(Number(l.qty) > 0))) return 'Every packet needs a count above zero.';
  if (left > 0.0015) return `${fmtNum(left)} ${packUnit} is still unsplit — tap “Fill the rest”.`;
  if (left < -0.0015) return `Packets are ${fmtNum(-left)} ${packUnit} more than the pack content — reduce a count.`;
  return '';
}
