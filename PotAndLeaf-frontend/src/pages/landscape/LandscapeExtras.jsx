import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BanknotesIcon, CalendarDaysIcon, PencilSquareIcon, PlusIcon, PrinterIcon, TruckIcon, UsersIcon, WalletIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useToast } from '../../lib/toast';
import { apiMessage } from '../../lib/formErrors';
import { useConfirm } from '../../lib/confirm';
import { Panel, TONES } from './LandscapeUi';
import { Badge, Button, Card, Field, Input, Modal, Select, Spinner, Textarea } from '../../components/ui';
import { classNames, formatCurrency, formatDate, todayISO } from '../../lib/format';
import { formatArea, sqftToSqm, sqmToSqft } from '../../lib/area';
import { printLandscapeFinalBill, printPlantVoucher } from '../../lib/landscapePrint';

const money = (n) => formatCurrency(Math.abs(n));
const signed = (n) => `${n < 0 ? '−' : n > 0 ? '+' : ''}${money(n)}`;

/** Area typed in square feet or square meter; the value kept (and sent) is always square feet. */
export function AreaField({ label, sqft, onChange, error }) {
  const [unit, setUnit] = useState('sqft');
  const show = (v) => (v === '' || v === null || v === undefined ? '' : String(unit === 'sqm' ? sqftToSqm(v) : v));
  const [text, setText] = useState(show(sqft));
  useEffect(() => {
    const typed = text === '' ? '' : (unit === 'sqm' ? sqmToSqft(text) : Number(text));
    if (typed !== sqft && Math.abs(Number(typed || 0) - Number(sqft || 0)) > 0.02) setText(show(sqft));
  }, [sqft]); // eslint-disable-line react-hooks/exhaustive-deps
  const type = (v) => { setText(v); onChange(v === '' ? '' : (unit === 'sqm' ? sqmToSqft(v) : v)); };
  const switchUnit = (u) => { setUnit(u); setText(sqft === '' || sqft == null ? '' : String(u === 'sqm' ? sqftToSqm(sqft) : sqft)); };
  return (
    <Field label={label} error={error}>
      <div className="flex gap-1.5">
        <Input type="number" min="0" step="0.01" className="min-w-0 flex-1" value={text} onChange={(e) => type(e.target.value)} />
        <div className="w-28 shrink-0"><Select value={unit} onChange={(e) => switchUnit(e.target.value)}><option value="sqft">sq ft</option><option value="sqm">sq m</option></Select></div>
      </div>
      {sqft !== '' && sqft != null && Number(sqft) > 0 && <p className="mt-1 text-xs text-muted">{formatArea(sqft)}</p>}
    </Field>
  );
}

/** Step between approval and start: the customer signs the printed work order. */
export function SignCard({ d, put, fail }) {
  const p = d.project;
  const m = useMutation({ mutationFn: (signed_) => api.post(`/landscape/projects/${p.id}/sign`, { signed: signed_ }), onSuccess: put, onError: fail });
  if (!p.approved_estimate_id || !['approved', 'in_progress', 'completed'].includes(p.status)) return null;
  return (
    <Card className={classNames('flex flex-wrap items-center justify-between gap-3 border-l-4 p-4', p.signed_at ? 'border-l-[#8EA53F] bg-[#F4F8E8]' : 'border-l-amber-500 bg-amber-50/60')}>
      <div>
        <div className="text-sm font-semibold">Customer signed the work order</div>
        <div className="text-xs text-muted">{p.signed_at ? `Signed copy received on ${formatDate(p.signed_at.slice(0, 10))}.` : 'Print the work order, get the customer\'s signature on paper, then tick this. The work cannot start before.'}</div>
      </div>
      {p.signed_at ? <Badge tone="active">Signed</Badge> : null}
      {d.can.manage && p.status === 'approved' && (
        <Button size="sm" variant={p.signed_at ? 'outline' : 'primary'} disabled={m.isPending} onClick={() => m.mutate(!p.signed_at)}>{p.signed_at ? 'Remove tick' : 'Tick — customer signed'}</Button>
      )}
    </Card>
  );
}

/** Rows of "name + amount" that can be added and removed (extra expenses on a quotation, lines on the final bill). */
export function AmountRows({ rows, onChange, placeholder = 'What is it for', addLabel = '+ Add line', withKind = false, empty }) {
  const set = (i, patch) => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {rows.length === 0 && empty ? <div className="text-xs text-muted">{empty}</div> : null}
      {rows.map((r, i) => (
        <div key={i} className={classNames('grid gap-2', withKind ? 'grid-cols-[7rem_1fr_8rem_auto]' : 'grid-cols-[1fr_8rem_auto]')}>
          {withKind && <Select value={r.kind} onChange={(e) => set(i, { kind: e.target.value })}><option value="add">Add</option><option value="less">Take off</option></Select>}
          <Input placeholder={placeholder} maxLength={120} value={r.label} onChange={(e) => set(i, { label: e.target.value })} />
          <Input type="number" min="0" step="0.01" placeholder="₹" value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} />
          <button type="button" aria-label="Remove line" className="rounded-lg px-2 text-muted hover:text-danger" onClick={() => onChange(rows.filter((_, k) => k !== i))}>✕</button>
        </div>
      ))}
      <button type="button" className="rounded-xl border border-dashed border-leaf/50 px-3 py-1.5 text-sm font-medium text-leaf hover:bg-leaf-soft" onClick={() => onChange([...rows, withKind ? { kind: 'add', label: '', amount: '' } : { label: '', amount: '' }])}>{addLabel}</button>
    </div>
  );
}

/** The lines of the final bill as the screen edits them; older bills with one extra amount and one discount become lines too. */
export function billLinesOf(p) {
  if ((p?.bill_lines ?? []).length) return p.bill_lines.map((l) => ({ kind: l.kind, label: l.label, amount: l.amount }));
  const out = [];
  if (Number(p?.extra_amount) > 0) out.push({ kind: 'add', label: p.extra_note || 'Extra charge', amount: p.extra_amount });
  if (Number(p?.final_discount) > 0) out.push({ kind: 'less', label: 'Discount', amount: p.final_discount });
  return out;
}

/** Lines added to or taken off the final bill. Used in the Work finished box. */
export function FinalBillFields({ value, onChange, report }) {
  const lines = value.bill_lines ?? [];
  const add = lines.filter((l) => l.kind === 'add').reduce((t, l) => t + (Number(l.amount) || 0), 0);
  const less = lines.filter((l) => l.kind === 'less').reduce((t, l) => t + (Number(l.amount) || 0), 0);
  const total = Math.max(0, (report?.contract_value ?? 0) - Number(report?.extra_amount ?? 0) + Number(report?.final_discount ?? 0) + add - less);
  return (
    <div className="mt-3 space-y-3 rounded-xl border border-line p-3">
      <div><div className="text-sm font-semibold">Final bill</div><div className="text-xs text-muted">Add any extra charge or take off a discount. Use as many lines as you need and remove any you do not.</div></div>
      <AmountRows rows={lines} onChange={(bill_lines) => onChange({ ...value, bill_lines })} withKind placeholder="For example extra soil, transport, goodwill discount" addLabel="+ Add a line" empty="No extra charge or discount." />
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="text-muted">Added {formatCurrency(add)} · taken off {formatCurrency(less)}</span><span>Final bill total <b className="tnum">{formatCurrency(total)}</b></span></div>
    </div>
  );
}

const KIND_LABEL = { area: 'Area', plant: 'Number of plants / plant', size: 'Size', category: 'Category', extra_work: 'Extra work', other: 'Anything else' };
const CHANGE_IDEAS = ['Number of plants', 'Pot size', 'Soil / filling', 'Lawn grass', 'Walkway / pebbles', 'Lighting', 'Boundary', 'Seating corner', 'Water feature'];

/** Custom "label: value" rows, for anything the fixed fields do not cover. */
export function ExtraFields({ rows, onChange, title = 'Extra details' }) {
  const set = (i, patch) => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return (
    <div className="rounded-xl border border-dashed border-line p-3">
      <div className="mb-1.5 flex items-center justify-between"><span className="text-xs font-semibold text-ink">{title} <span className="font-normal text-muted">(your own fields)</span></span><button type="button" className="text-xs font-medium text-leaf hover:underline" onClick={() => onChange([...rows, { label: '', value: '' }])}>+ Add field</button></div>
      {rows.length === 0 && <div className="text-xs text-muted">Nothing added. Press “+ Add field” for, say, Weather, Supervisor or Approved by.</div>}
      <div className="space-y-1.5">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_1.4fr_auto] gap-1.5">
            <Input placeholder="Field name" value={r.label} onChange={(e) => set(i, { label: e.target.value })} />
            <Input placeholder="Value" value={r.value} onChange={(e) => set(i, { value: e.target.value })} />
            <button type="button" aria-label="Remove field" className="rounded-lg px-2 text-muted hover:text-danger" onClick={() => onChange(rows.filter((_, k) => k !== i))}>✕</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Every change made while the work is in progress: kept as lines that are never edited or deleted. */
const r2 = (x) => Math.round(x * 100) / 100;
const plain = (n) => String(Number.isInteger(n) ? n : r2(n));

/** Record a change: the approved quotation's own fields with the old value beside a box for the new value, plus any extra field that moves the final bill. */
export function ChangeHistoryCard({ d, put, fail, date, bare }) {
  const p = d.project;
  const [form, setForm] = useState(null);   // { vals: {key: text}, extras: [{label, old, now, amount}], reason }
  const [errors, setErrors] = useState({});
  const working = ['approved', 'in_progress'].includes(p.status);
  const rows = d.changes ?? [];
  const est = (d.estimates ?? []).find((e) => e.id === p.approved_estimate_id);
  const g = 1 + (Number(est?.gst_percent) || 0) / 100;

  // Plants and material: the quotation's lines, then any plant added later through a change.
  const { lines, last } = useMemo(() => {
    const sorted = [...rows].sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
    const lastN = (kind, name) => sorted.filter((c) => c.kind === kind && c.item_name === name && c.new_number != null).pop()?.new_number;
    const out = (est?.items ?? []).map((it) => ({ name: it.name, unit: it.unit, qty: lastN('plant', it.name) ?? Number(it.qty) ?? 0, rate: lastN('other', `Rate: ${it.name}`) ?? Number(it.rate) ?? 0 }));
    const have = new Set(out.map((x) => x.name));
    sorted.filter((c) => c.kind === 'plant' && c.item_name && !have.has(c.item_name)).forEach((c) => {
      have.add(c.item_name);
      const fromExtra = Number((c.extra ?? []).find((x) => x.label === 'Rate each')?.value) || 0;
      out.push({ name: c.item_name, unit: 'nos', qty: lastN('plant', c.item_name) ?? 0, rate: lastN('other', `Rate: ${c.item_name}`) ?? fromExtra });
    });
    return { lines: out, last: lastN };
  }, [rows, est]);

  // The value of each field as it stands now: the quotation, then the latest change recorded for that field.
  const fields = useMemo(() => {
    const out = [
      { key: 'rate', group: 'Work area and rate', label: 'Rate per sq ft (₹)', old: last('other', 'Rate per sq ft') ?? Number(est?.rate_per_sqft ?? 0), money: true },
      { key: 'area', group: 'Work area and rate', label: 'Area (sq ft)', old: last('area', 'Area') ?? Number(est?.area_sqft ?? p.site_area_sqft ?? 0) },
    ];
    lines.forEach((it, i) => {
      out.push({ key: `q${i}`, group: 'Plants and material', label: `${it.name} — quantity${it.unit ? ` (${it.unit})` : ''}`, old: it.qty });
      out.push({ key: `r${i}`, group: 'Plants and material', label: `${it.name} — rate each (₹)`, old: it.rate, money: true });
    });
    [['planting', 'Planting cost', est?.planting_cost], ['service', 'Service charge', est?.service_charge], ['other', 'Other charges', est?.other_charge]].forEach(([key, name, base]) => {
      if (Number(base) > 0 || last('other', name) != null) out.push({ key, group: 'Charges', label: `${name} (₹)`, old: last('other', name) ?? Number(base), money: true, charge: name });
    });
    return out;
  }, [lines, last, est, p.site_area_sqft]);

  // What the form turns into: one history entry per field that was edited, each with its effect on the bill.
  const plan = useMemo(() => {
    if (!form) return { entries: [], total: 0, byKey: {} };
    const v = (k) => { const x = form.vals[k]; return x === undefined || x === '' || Number.isNaN(Number(x)) ? null : Number(x); };
    const f = (k) => fields.find((x) => x.key === k);
    const entries = [];
    let A = f('area')?.old ?? 0;
    let R = f('rate')?.old ?? 0;
    if (v('rate') !== null && v('rate') !== R) { const n = v('rate'); entries.push({ key: 'rate', body: { kind: 'other', item_name: 'Rate per sq ft', old_value: money(R), new_value: money(n), old_number: R, new_number: n, price_effect: r2((n - R) * A * g) } }); R = n; }
    if (v('area') !== null && v('area') !== A) { const n = v('area'); entries.push({ key: 'area', body: { kind: 'area', item_name: 'Area', new_area: n, area_unit: 'sqft', price_effect: r2((n - A) * R * g) } }); A = n; }
    lines.forEach((it, i) => {
      let q = f(`q${i}`).old; let r = f(`r${i}`).old;
      if (v(`r${i}`) !== null && v(`r${i}`) !== r) { const n = v(`r${i}`); entries.push({ key: `r${i}`, body: { kind: 'other', item_name: `Rate: ${it.name}`, old_value: money(r), new_value: money(n), old_number: r, new_number: n, price_effect: r2((n - r) * q * g) } }); r = n; }
      if (v(`q${i}`) !== null && v(`q${i}`) !== q) { const n = v(`q${i}`); const u = it.unit || 'nos'; entries.push({ key: `q${i}`, body: { kind: 'plant', item_name: it.name, old_qty: q, new_qty: n, rate: r, old_value: `${plain(q)} ${u}`, new_value: `${plain(n)} ${u}`, price_effect: r2((n - q) * r * g) } }); }
    });
    fields.filter((x) => x.charge).forEach((x) => {
      const n = v(x.key);
      if (n !== null && n !== x.old) entries.push({ key: x.key, body: { kind: 'other', item_name: x.charge, old_value: money(x.old), new_value: money(n), old_number: x.old, new_number: n, price_effect: r2((n - x.old) * g) } });
    });
    form.extras.forEach((x, i) => {
      const name = x.label.trim();
      if (!name) return;
      if (x.type === 'field') {
        entries.push({ key: `x${i}`, body: { kind: 'other', item_name: name, new_value: x.value || null, price_effect: r2(Number(x.amount) || 0) } });
        return;
      }
      const n = Number(x.qty) || 0; const rt = Number(x.rate) || 0;
      if (n <= 0) return;
      const eff = r2(n * rt * g);
      if (x.type === 'plant') entries.push({ key: `x${i}`, body: { kind: 'plant', item_name: name, old_qty: 0, new_qty: n, rate: rt, old_value: '0 nos', new_value: `${plain(n)} nos`, extra: [{ label: 'Rate each', value: String(rt) }], price_effect: eff } });
      else entries.push({ key: `x${i}`, body: { kind: 'other', item_name: `New material: ${name}`, new_value: `${plain(n)} @ ${money(rt)}`, price_effect: eff } });
    });
    const byKey = Object.fromEntries(entries.map((e) => [e.key, e.body.price_effect]));
    return { entries, total: r2(entries.reduce((t, e) => t + e.body.price_effect, 0)), byKey };
  }, [form, fields, lines, g]);

  const m = useMutation({
    mutationFn: async () => {
      let res = null;
      for (const e of plan.entries) {
        // one at a time, in order; each entry is kept in the history as it is saved
        res = await api.post(`/landscape/projects/${p.id}/changes`, { ...e.body, reason: form.reason || null, changed_on: date || undefined });
      }
      return res;
    },
    onSuccess: (res) => { if (res) put(res); setForm(null); },
    onError: (e) => { setErrors(e?.response?.data?.errors ?? {}); fail(e); },
  });
  const productsQ = useQuery({ queryKey: ['landscape-products'], queryFn: () => api.get('/landscape/products').then((x) => x.data.data), enabled: Boolean(form), staleTime: 60000 });
  const products = productsQ.data ?? [];
  const r = d.report ?? {};
  const now = Number(r.contract_value) || 0;
  const setVal = (k, x) => setForm((f) => ({ ...f, vals: { ...f.vals, [k]: x } }));
  // Typing a name that is in stock fills the rate in by itself.
  const setExtraName = (i, name) => { const pr = products.find((x) => x.name === name); setExtra(i, { label: name, ...(pr && !form.extras[i].rate ? { rate: String(pr.retail_price ?? '') } : {}) }); };
  const addExtra = (type) => setForm((f) => ({ ...f, extras: [...f.extras, { type, label: '', qty: '', rate: '', value: '', amount: '' }] }));
  const setExtra = (i, patch) => setForm((f) => ({ ...f, extras: f.extras.map((x, k) => (k === i ? { ...x, ...patch } : x)) }));
  const effectCell = (k) => { const x = plan.byKey[k]; return x === undefined ? <span className="text-faint">—</span> : <span className={classNames('tnum font-medium', x > 0 ? 'text-danger' : x < 0 ? 'text-leaf' : 'text-muted')}>{x === 0 ? 'no price change' : signed(x)}</span>; };
  const fieldRow = (x) => (
    <tr key={x.key} className="border-b border-line/60 last:border-0">
      <td className="px-3 py-2">{x.label}</td>
      <td className="tnum px-3 py-2 text-right text-muted">{x.money ? formatCurrency(x.old) : plain(x.old)}</td>
      <td className="w-36 px-3 py-1.5"><Input type="number" min="0" step="0.01" placeholder="no change" value={form.vals[x.key] ?? ''} onChange={(e) => setVal(x.key, e.target.value)} /></td>
      <td className="px-3 py-2 text-right text-xs">{effectCell(x.key)}</td>
    </tr>
  );
  const groups = [...new Set(fields.map((x) => x.group))];

  return (
    <Card className={bare ? 'overflow-hidden !rounded-none !border-0 !bg-transparent !shadow-none' : 'overflow-hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper/60 px-4 py-2.5">
        <div><div className="text-sm font-semibold">Changes during the work</div><div className="text-xs text-muted">Edit the quotation as the work goes on. The old value stays here with the new one and the final bill moves with it.</div></div>
        {d.can.manage && working && <Button size="sm" variant="outline" onClick={() => { setErrors({}); setForm({ vals: {}, extras: [], reason: '' }); }}><PlusIcon className="size-4" /> Record a change</Button>}
      </div>
      {rows.length === 0 ? <div className="p-6 text-center text-sm text-muted">No changes yet.</div> : (
        <ul>
          {rows.map((c) => (
            <li key={c.id} className="border-b border-line/60 px-4 py-2.5 text-sm last:border-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">{c.kind === 'other' ? (c.item_name || 'Change') : `${KIND_LABEL[c.kind] ?? c.kind}${c.item_name && c.item_name !== KIND_LABEL[c.kind] ? ` — ${c.item_name}` : ''}`}</div>
                  {(c.old_value || c.new_value) && <div className="text-xs text-muted">Old <b className="text-ink">{c.old_value || '—'}</b> → New <b className="text-ink">{c.new_value || '—'}</b></div>}
                  {c.reason && <div className="text-xs text-muted">Reason: {c.reason}</div>}
                  {(c.extra ?? []).length > 0 && <div className="text-xs text-muted">{c.extra.map((x) => `${x.label}: ${x.value}`).join(' · ')}</div>}
                  <div className="text-xs text-faint">{formatDate(c.at?.slice(0, 10))} {c.at?.slice(11, 16)}{c.changed_by ? ` · ${c.changed_by}` : ''}</div>
                </div>
                <div className="text-right"><div className={classNames('tnum font-semibold', c.price_effect > 0 ? 'text-danger' : c.price_effect < 0 ? 'text-leaf' : '')}>{c.price_effect === 0 ? 'No price change' : signed(c.price_effect)}</div>
                  <div className="tnum text-xs text-muted">{formatCurrency(c.price_before)} → {formatCurrency(c.price_after)}</div></div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Modal open={Boolean(form)} onClose={() => setForm(null)} title="Record a change" size="xl"
        footer={<><span className="text-sm sm:mr-auto sm:self-center">Final bill after this <b className="tnum text-base">{formatCurrency(now + plan.total)}</b></span><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={m.isPending || plan.entries.length === 0} onClick={() => m.mutate()}>Save {plan.entries.length > 1 ? `${plan.entries.length} changes` : 'change'}</Button></>}>
        {form && (
          <div className="space-y-4">
            <p className="text-xs text-muted">Type the new value only where something changed; leave the rest empty. The price effect is worked out from the quotation rate{g > 1 ? ` and ${est.gst_percent}% GST` : ''}.</p>
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[520px] text-sm">
                <thead><tr className="text-left"><th className="microlabel px-3 py-2 font-semibold">Field</th><th className="microlabel px-3 py-2 text-right font-semibold">Old value</th><th className="microlabel px-3 py-2 font-semibold">New value</th><th className="microlabel px-3 py-2 text-right font-semibold">Final bill</th></tr></thead>
                <tbody>
                  {groups.map((gr) => (
                    <Fragment key={gr}>
                      <tr><td colSpan={4} className="bg-[#F4F8E8] px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#647A24]">{gr}</td></tr>
                      {fields.filter((x) => x.group === gr).map(fieldRow)}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Add to the work</h3>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => addExtra('plant')}><PlusIcon className="size-4" /> New plant</Button>
                  <Button size="sm" variant="outline" onClick={() => addExtra('field')}><PlusIcon className="size-4" /> Another field</Button>
                </div></div>
              {form.extras.length === 0 ? <p className="rounded-xl border border-dashed border-line px-3 py-3 text-xs text-muted">A plant that was not in the quotation, or any other field (extra work, lighting…). A new plant is priced from quantity × rate; another field takes the amount you type.</p> : (
                <div className="space-y-2">
                  {form.extras.map((x, i) => (
                    <div key={i} className="grid grid-cols-2 items-end gap-2 rounded-xl border border-line/70 p-2 sm:grid-cols-12">
                      {x.type === 'field' ? (
                        <>
                          <Field label="Field" className="col-span-2 sm:col-span-5" error={errors.item_name?.[0]}><Input list="change-ideas" placeholder="For example: lighting, extra work" value={x.label} onChange={(e) => setExtra(i, { label: e.target.value })} /></Field>
                          <Field label="Details (optional)" className="col-span-2 sm:col-span-4"><Input value={x.value} onChange={(e) => setExtra(i, { value: e.target.value })} /></Field>
                          <Field label="Amount (₹) ±" className="col-span-2 sm:col-span-2"><Input type="number" step="0.01" placeholder="0" value={x.amount} onChange={(e) => setExtra(i, { amount: e.target.value })} /></Field>
                        </>
                      ) : (
                        <>
                          <Field label={x.type === 'plant' ? 'New plant' : 'New material'} className="col-span-2 sm:col-span-5"><Input list="stock-items" placeholder="Type or pick from stock" value={x.label} onChange={(e) => setExtraName(i, e.target.value)} /></Field>
                          <Field label="Qty" className="sm:col-span-1"><Input type="number" min="0" step="0.001" value={x.qty} onChange={(e) => setExtra(i, { qty: e.target.value })} /></Field>
                          <Field label="Rate (₹)" className="sm:col-span-2"><Input type="number" min="0" step="0.01" value={x.rate} onChange={(e) => setExtra(i, { rate: e.target.value })} /></Field>
                          <div className="tnum pb-2 text-sm font-medium sm:col-span-3 sm:text-right">{plan.byKey[`x${i}`] !== undefined ? signed(plan.byKey[`x${i}`]) : '—'}</div>
                        </>
                      )}
                      <button type="button" aria-label="Remove" className="justify-self-end rounded-lg p-2 text-muted hover:bg-paper hover:text-danger sm:col-span-1" onClick={() => setForm((f) => ({ ...f, extras: f.extras.filter((_, k) => k !== i) }))}>✕</button>
                    </div>
                  ))}
                </div>
              )}
              <datalist id="change-ideas">{CHANGE_IDEAS.map((y) => <option key={y} value={y} />)}</datalist>
              <datalist id="stock-items">{products.map((y) => <option key={y.id} value={y.name} />)}</datalist>
            </div>

            <div className="rounded-xl border border-[#8EA53F]/40 bg-[#F4F8E8] p-3 text-sm">
              <div className="mb-1.5 text-xs font-semibold text-[#647A24]">Final bill</div>
              <table className="w-full"><tbody>
                <tr><td className="py-0.5 text-muted">Bill now</td><td className="tnum py-0.5 text-right">{formatCurrency(now)}</td></tr>
                <tr><td className="py-0.5 text-muted">These changes ({plan.entries.length})</td><td className={classNames('tnum py-0.5 text-right', plan.total > 0 ? 'text-danger' : plan.total < 0 ? 'text-leaf' : 'text-muted')}>{plan.total === 0 ? 'No price change' : signed(plan.total)}</td></tr>
                <tr className="border-t border-line/60"><td className="py-1 font-semibold">Final bill after</td><td className="tnum py-1 text-right text-base font-semibold">{formatCurrency(now + plan.total)}</td></tr>
              </tbody></table>
            </div>
            <Field label="Reason (optional)"><Textarea rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </Card>
  );
}

/** Money the customer paid for this job. Cash goes to the landscaping account; bank, UPI, card and cheque go to the main bank account. */
export function PaymentsCard({ d, put, fail, ctx, date, bare }) {
  const p = d.project;
  const confirm = useConfirm();
  const [form, setForm] = useState(null);
  const addM = useMutation({ mutationFn: (f) => api.post(`/landscape/projects/${p.id}/payments`, f), onSuccess: (res) => { put(res); setForm(null); }, onError: fail });
  const cancelM = useMutation({ mutationFn: (id) => api.delete(`/landscape/payments/${id}`), onSuccess: put, onError: fail });
  const rows = d.payments ?? [];
  const canAdd = d.can.manage && !['cancelled', 'completed'].includes(p.status);
  return (
    <Card className={bare ? 'overflow-hidden !rounded-none !border-0 !bg-transparent !shadow-none' : 'overflow-hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-gradient-to-r from-[#F4F8E8] via-white to-white px-5 py-3.5">
        <div><div className="text-sm font-semibold">Advance and payments from the customer</div><div className="text-xs text-muted">Cash is credited to the landscaping account. Bank, UPI, card and cheque are credited to the main bank account.</div></div>
        <div className="flex gap-2">
          {d.report?.contract_value > 0 && <Button size="sm" variant="outline" onClick={() => printLandscapeFinalBill({ ...ctx, report: d.report, changes: d.changes, payments: d.payments })}><PrinterIcon className="size-4" /> Final bill</Button>}
          {canAdd && <><Button size="sm" onClick={() => setForm({ kind: 'advance', amount: '', mode: 'cash', paid_on: date || todayISO(), note: '' })}><PlusIcon className="size-4" /> Add advance</Button><Button size="sm" variant="outline" onClick={() => setForm({ kind: 'payment', amount: '', mode: 'cash', paid_on: date || todayISO(), note: '' })}><PlusIcon className="size-4" /> Add payment</Button></>}
        </div>
      </div>
      {rows.length === 0 ? <div className="flex flex-col items-center gap-2 p-10 text-center text-sm text-muted"><span className="flex size-12 items-center justify-center rounded-full bg-[#EAF2D3] text-[#647A24]"><BanknotesIcon className="size-6" /></span>No advance or payment yet. Press Add advance when the customer pays.</div> : (
        <ul>
          {rows.map((x) => (
            <li key={x.id} className={classNames('flex items-center justify-between gap-3 border-b border-line/60 px-5 py-3 text-sm last:border-0 hover:bg-[#F4F8E8]', x.status === 'cancelled' && 'opacity-50')}>
              <div className="flex min-w-0 items-center gap-3"><span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#EAF2D3] text-[#647A24]"><BanknotesIcon className="size-4" /></span><div className="min-w-0"><div className="font-medium">{formatDate(x.paid_on)} · {x.mode}{x.status === 'cancelled' ? ' · cancelled' : ''}</div><div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted"><span className={classNames('rounded-full px-2 py-0.5 font-medium', x.mode === 'cash' ? 'bg-[#EAF2D3] text-[#54681D]' : 'bg-indigo-50 text-indigo-700')}>{x.mode === 'cash' ? 'Landscaping account' : 'Main bank account'}</span>{(() => { const n = (x.note ?? '').replace(/^(Cash c|C)redited to the (landscaping|main bank) account\.?\s*/, ''); const adv = /^Advance\b/.test(n); const rest = n.replace(/^Advance\s*·?\s*/, ''); return <>{adv && <span className="rounded-full bg-[#647A24] px-2 py-0.5 font-medium text-white">Advance</span>}{rest && <span>{rest}</span>}</>; })()}</div></div></div>
              <div className="flex items-center gap-2"><span className="tnum font-semibold">{formatCurrency(x.amount)}</span>
                {canAdd && x.status === 'received' && <button type="button" className="text-xs text-muted hover:text-danger" onClick={async () => { if (await confirm({ title: 'Cancel this payment?', message: `${formatCurrency(x.amount)} will be removed from the bank book.`, confirmLabel: 'Cancel payment' })) cancelM.mutate(x.id); }}>Cancel</button>}</div>
            </li>
          ))}
        </ul>
      )}
      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={form?.kind === 'advance' ? 'Advance from the customer' : 'Payment from the customer'}
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={addM.isPending || !Number(form?.amount)} onClick={() => { const { kind, ...rest } = form; addM.mutate({ ...rest, amount: Number(form.amount), note: kind === 'advance' ? `Advance${form.note ? ` · ${form.note}` : ''}` : form.note }); }}>Save payment</Button></>}>
        {form && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#F4F8E8] p-1 text-sm font-semibold">
              {[['advance', 'Advance'], ['payment', 'Payment']].map(([v, l]) => <button key={v} type="button" onClick={() => setForm({ ...form, kind: v })} className={classNames('rounded-lg py-2 transition', form.kind === v ? 'bg-[#647A24] text-white shadow-sm' : 'text-[#54681D] hover:bg-[#EAF2D3]')}>{l}</button>)}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount (₹)"><Input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
              <Field label="Paid by"><Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>{['cash', 'upi', 'card', 'bank', 'cheque'].map((m) => <option key={m} value={m}>{m}</option>)}</Select></Field>
              <Field label="Date"><Input type="date" value={form.paid_on} onChange={(e) => setForm({ ...form, paid_on: e.target.value })} /></Field>
              <Field label="Note (optional)"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            </div>
            <p className="rounded-lg bg-leaf-soft/60 p-2.5 text-xs text-muted">Goes to: <b className="text-[#54681D]">{form.mode === 'cash' ? 'Landscaping account (cash book)' : 'Main bank account'}</b>. {form.mode === 'cash' ? 'Cash stays with the landscaping team.' : 'Bank, UPI, card and cheque are credited to the main account.'}</p>
          </div>
        )}
      </Modal>
    </Card>
  );
}

const MOVE_TONE = { done: 'active', pending: 'warning', rejected: 'blocked', cancelled: 'blocked' };

/** Plants sent to the project on a delivery issue, and plants taken back (needs the sales manager's approval). */
export function PlantsCard({ d, put, fail, ctx, date, bare }) {
  const p = d.project;
  const confirm = useConfirm();
  const [form, setForm] = useState(null);   // { type, product_id, qty, location_id, note }
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  const productsQ = useQuery({ queryKey: ['landscape-products'], queryFn: () => api.get('/landscape/products').then((r) => r.data.data), enabled: Boolean(form), staleTime: 60000 });
  const products = productsQ.data ?? [];
  const working = ['approved', 'in_progress'].includes(p.status);
  const saveM = useMutation({
    mutationFn: (f) => api.post(`/landscape/projects/${p.id}/plants/${f.type}`, { product_id: f.product_id, qty: Number(f.qty), location_id: f.location_id || null, note: f.note || null, moved_on: date || undefined }),
    onSuccess: (res) => { put(res); setForm(null); }, onError: fail,
  });
  const approveM = useMutation({ mutationFn: (id) => api.post(`/landscape/plant-movements/${id}/approve`), onSuccess: put, onError: fail });
  const cancelIssueM = useMutation({ mutationFn: (id) => api.delete(`/landscape/plant-movements/${id}`), onSuccess: put, onError: fail });
  const rejectM = useMutation({ mutationFn: (id) => api.post(`/landscape/plant-movements/${id}/reject`, { reason }), onSuccess: (res) => { put(res); setRejecting(null); setReason(''); }, onError: fail });
  const rows = d.movements ?? [];
  const issuedProducts = useMemo(() => {
    const m = {};
    rows.filter((r) => r.type === 'issue' && r.status === 'done').forEach((r) => { m[r.product_id] = r.product_name; });
    return Object.entries(m).map(([id, name]) => ({ id, name }));
  }, [rows]);
  const open = (type) => setForm({ type, product_id: '', qty: '', location_id: p.location_id ?? '', note: '' });
  const stockAt = (x) => Number(x?.stocks?.[form?.location_id] ?? 0);
  return (
    <Card className={bare ? 'overflow-hidden !rounded-none !border-0 !bg-transparent !shadow-none' : 'overflow-hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper/60 px-4 py-2.5">
        <div><div className="text-sm font-semibold">Plants sent to this project</div><div className="text-xs text-muted">Plants go out on a delivery issue (no bill; the cost is charged to the project). A return needs the sales manager&apos;s approval and a return voucher.</div></div>
        {d.can.manage && working && <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => open('issue')}><PlusIcon className="size-4" /> Issue plants</Button><Button size="sm" variant="outline" disabled={!issuedProducts.length} onClick={() => open('return')}>Return plants</Button></div>}
      </div>
      {rows.length === 0 ? <div className="p-6 text-center text-sm text-muted">No plants sent yet.</div> : (
        <ul>
          {rows.map((r) => (
            <li key={r.id} className={classNames('border-b border-line/60 px-4 py-2.5 text-sm last:border-0', r.status === 'cancelled' && 'opacity-60')}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">{r.type === 'issue' ? 'Issued' : 'Returned'} — {r.product_name} × {r.qty} <span className="text-xs text-muted">({r.movement_no})</span></div>
                  <div className="text-xs text-muted">{formatDate(r.moved_on)} · {r.type === 'issue' ? 'taken from' : 'back to'} {r.branch || '—'}{r.requested_by ? ` · ${r.requested_by}` : ''}{r.approved_by && r.type === 'return' ? ` · approved by ${r.approved_by}` : ''}</div>
                  {r.reject_reason && <div className="text-xs text-danger">Rejected: {r.reject_reason}</div>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {r.type === 'return' && <span className="tnum text-sm font-semibold text-leaf">−{formatCurrency(r.amount)}</span>}
                  <Badge tone={MOVE_TONE[r.status] ?? 'default'}>{r.status === 'done' ? (r.type === 'return' ? 'Approved' : 'Issued') : r.status === 'pending' ? 'Waiting for approval' : r.status === 'cancelled' ? 'Cancelled' : 'Rejected'}</Badge>
                  {r.status === 'done' && <button type="button" aria-label="Print voucher" className="text-muted hover:text-ink" onClick={() => printPlantVoucher({ ...ctx, movement: r })}><PrinterIcon className="size-4" /></button>}
                  {r.type === 'issue' && r.status === 'done' && d.can.manage && working && <button type="button" className="text-xs text-muted hover:text-danger" onClick={async () => { if (await confirm({ title: 'Cancel this plant issue?', message: `${r.qty} × ${r.product_name} go back to ${r.branch || 'stock'} and the cost is removed from the project.`, confirmLabel: 'Cancel issue' })) cancelIssueM.mutate(r.id); }}>Cancel issue</button>}
                  {r.status === 'pending' && d.can.approve_return && <><Button size="sm" disabled={approveM.isPending} onClick={async () => { if (await confirm({ title: 'Approve this return?', message: `${r.qty} × ${r.product_name} go back to stock and ${formatCurrency(r.amount)} comes off the customer's bill.`, confirmLabel: 'Approve' })) approveM.mutate(r.id); }}>Approve</Button><Button size="sm" variant="outline" onClick={() => setRejecting(r)}>Reject</Button></>}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={form?.type === 'return' ? 'Return plants from this project' : 'Issue plants to this project'}
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={saveM.isPending || !form?.product_id || !Number(form?.qty)} onClick={() => saveM.mutate(form)}>{form?.type === 'return' ? 'Send return' : 'Issue plants'}</Button></>}>
        {form && (
          <div className="space-y-3">
            <Field label={form.type === 'return' ? 'Plants go back to branch' : 'Take the plants from branch'}>
              <Select value={form.location_id} onChange={(e) => setForm({ ...form, location_id: e.target.value, product_id: '' })}>
                {(d.branches ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.id === p.location_id ? ' (project branch)' : ''}</option>)}
              </Select>
            </Field>
            <Field label="Plant">
              <Select value={form.product_id} onChange={(e) => setForm({ ...form, product_id: e.target.value })}>
                <option value="">Choose…</option>
                {(form.type === 'return' ? issuedProducts : [...products].sort((x, y) => (stockAt(y) > 0) - (stockAt(x) > 0))).map((x) => <option key={x.id} value={x.id}>{x.name}{form.type === 'issue' ? ` — ${stockAt(x)} in stock at this branch` : ''}</option>)}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Quantity"><Input type="number" min="0" step="1" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} /></Field>
              {form.type === 'issue' && form.product_id && Number(form.qty) > stockAt(products.find((x) => x.id === form.product_id) ?? {}) && <p className="self-end text-xs text-danger">Only {stockAt(products.find((x) => x.id === form.product_id) ?? {})} at this branch. Transfer stock here first.</p>}
            </div>
            <Field label="Note (optional)"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            {form.type === 'return' && !d.can.approve_return && <p className="rounded-lg bg-warning/10 p-2 text-xs text-muted">The plants stay with the project until the sales manager approves this return.</p>}
          </div>
        )}
      </Modal>
      <Modal open={Boolean(rejecting)} onClose={() => setRejecting(null)} title="Reject this return"
        footer={<><Button variant="ghost" size="sm" onClick={() => setRejecting(null)}>Back</Button><Button size="sm" disabled={rejectM.isPending || !reason.trim()} onClick={() => rejectM.mutate(rejecting.id)}>Reject return</Button></>}>
        <Field label="Reason"><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
    </Card>
  );
}

/** Cash given to the landscape team for running expenses. It leaves the landscape cash book. */
export function PettyCashCard({ projectId, staff = [], canManage, date, bare }) {
  const confirm = useConfirm();
  const [form, setForm] = useState(null);
  const [spend, setSpend] = useState(null);   // { row, mode: 'spend' | 'back', amount, what, category, spent_on }
  const [errors, setErrors] = useState({});
  const [open, setOpen] = useState({});
  const projQ = useQuery({ queryKey: ['landscape-working-projects'], queryFn: () => api.get('/landscape/projects', { params: { per_page: 100 } }).then((r) => r.data.data.filter((x) => ['approved', 'in_progress'].includes(x.status))), enabled: !projectId, staleTime: 60000 });
  const key = ['landscape-petty-cash', projectId ?? 'all'];
  const q = useQuery({ queryKey: key, queryFn: () => api.get('/landscape/petty-cash', { params: projectId ? { project_id: projectId } : {} }).then((r) => r.data.data) });
  const refresh = () => q.refetch();
  const onErr = (e) => setErrors(e?.response?.data?.errors ?? {});
  const addM = useMutation({ mutationFn: (f) => api.post('/landscape/petty-cash', f), onSuccess: () => { setForm(null); refresh(); }, onError: onErr });
  const cancelM = useMutation({ mutationFn: (id) => api.delete(`/landscape/petty-cash/${id}`), onSuccess: refresh, onError: (e) => window.alert(e?.response?.data?.errors?.status?.[0] ?? 'Could not cancel.') });
  const spendM = useMutation({
    mutationFn: (f) => api.post(`/landscape/petty-cash/${f.row.id}/${f.mode === 'back' ? 'hand-back' : 'spend'}`, f.mode === 'back' ? { amount: Number(f.amount), spent_on: f.spent_on } : { amount: Number(f.amount), what: f.what, category: f.category, spent_on: f.spent_on, project_id: f.project_id || undefined }),
    onSuccess: () => { setSpend(null); refresh(); }, onError: onErr,
  });
  const lineM = useMutation({ mutationFn: (id) => api.delete(`/landscape/petty-spends/${id}`), onSuccess: refresh, onError: (e) => window.alert(e?.response?.data?.errors?.status?.[0] ?? 'Could not cancel.') });
  const rows = q.data?.rows ?? [];
  return (
    <Card className={bare ? 'overflow-hidden !rounded-none !border-0 !bg-transparent !shadow-none' : 'overflow-hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper/60 px-4 py-2.5">
        <div><div className="text-sm font-semibold">Petty cash for the landscape team</div><div className="text-xs text-muted">Always given to a whole project, not to one person. Spends are charged to that project. It leaves the landscape cash book. Note what is spent; unspent cash can be handed back.</div></div>
        {canManage && <Button size="sm" variant="outline" onClick={() => { setErrors({}); setForm({ scope: 'project', project_id: projectId ?? '', user_id: '', given_to: '', amount: '', given_on: date || todayISO(), note: '' }); }}><PlusIcon className="size-4" /> Give petty cash</Button>}
      </div>
      {rows.length === 0 ? <div className="p-6 text-center text-sm text-muted">Nothing given yet.</div> : (
        <ul>
          {rows.map((r) => (
            <li key={r.id} className={classNames('border-b border-line/60 px-4 py-2.5 text-sm last:border-0', r.status === 'cancelled' && 'opacity-50')}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0"><div className="font-medium">{r.given_to} <span className="text-xs text-muted">· {r.scope === 'person' ? 'one person (old entry)' : r.scope === 'team' ? 'whole team (old entry)' : 'whole project'}{!projectId && r.project ? ` · ${r.project}` : ''}</span></div><div className="text-xs text-muted">{formatDate(r.given_on)}{r.note ? ` · ${r.note}` : ''}{r.status === 'cancelled' ? ' · cancelled' : ''}</div></div>
                <div className="text-right text-xs"><div><span className="text-muted">Given</span> <b className="tnum text-sm">{formatCurrency(r.amount)}</b></div>{r.status === 'given' && <div className="text-muted">Spent <span className="tnum">{formatCurrency(r.spent)}</span>{r.handed_back > 0 && <> · back <span className="tnum">{formatCurrency(r.handed_back)}</span></>} · <b className="tnum text-ink">{formatCurrency(r.balance)} left</b></div>}</div>
              </div>
              {r.status === 'given' && (
                <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs">
                  {canManage && r.balance > 0 && <button type="button" className="font-medium text-leaf hover:underline" onClick={() => { setErrors({}); setSpend({ row: r, mode: 'spend', amount: '', what: '', category: 'other', spent_on: date || todayISO() }); }}>+ Note a spend</button>}
                  {canManage && r.balance > 0 && <button type="button" className="font-medium text-leaf hover:underline" onClick={() => { setErrors({}); setSpend({ row: r, mode: 'back', amount: String(r.balance), what: '', category: 'other', spent_on: date || todayISO() }); }}>Hand back unspent cash</button>}
                  {r.lines.length > 0 && <button type="button" className="text-muted hover:text-ink" onClick={() => setOpen({ ...open, [r.id]: !open[r.id] })}>{open[r.id] ? 'Hide' : 'Show'} {r.lines.length} line{r.lines.length > 1 ? 's' : ''}</button>}
                  {canManage && <button type="button" className="ml-auto text-muted hover:text-danger" onClick={async () => { if (await confirm({ title: 'Cancel this petty cash?', message: `${r.given_to} — ${formatCurrency(r.amount)}`, confirmLabel: 'Cancel entry' })) cancelM.mutate(r.id); }}>Cancel</button>}
                </div>
              )}
              {open[r.id] && (
                <ul className="mt-1.5 rounded-lg bg-paper/70 px-3 py-1.5 text-xs">
                  {r.lines.map((l) => (
                    <li key={l.id} className={classNames('flex items-center justify-between gap-2 py-0.5', l.status === 'cancelled' && 'line-through opacity-50')}>
                      <span>{formatDate(l.spent_on)} · {l.kind === 'return' ? 'Handed back' : l.what}</span>
                      <span className="flex items-center gap-2"><span className="tnum">{l.kind === 'return' ? '+' : '−'}{formatCurrency(l.amount)}</span>{canManage && l.status === 'active' && <button type="button" className="text-muted hover:text-danger" onClick={async () => { if (await confirm({ title: 'Cancel this line?', message: `${l.what} — ${formatCurrency(l.amount)}`, confirmLabel: 'Cancel line' })) lineM.mutate(l.id); }}>Cancel</button>}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && <div className="flex flex-wrap justify-end gap-x-5 gap-y-1 border-t border-line px-4 py-2 text-sm"><span>Given <b className="tnum">{formatCurrency(q.data?.given_total)}</b></span><span>Spent <b className="tnum">{formatCurrency(q.data?.spent_total)}</b></span><span>Still with staff <b className="tnum">{formatCurrency(q.data?.with_staff_total)}</b></span></div>}
      <Modal open={Boolean(form)} onClose={() => setForm(null)} title="Give petty cash"
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={addM.isPending || !Number(form?.amount) || !(projectId ?? form?.project_id)} onClick={() => addM.mutate({ ...form, amount: Number(form.amount), user_id: form.scope === 'person' && form.user_id ? Number(form.user_id) : null, project_id: projectId ?? form.project_id, given_to: form.scope === 'person' ? (form.given_to || null) : null, note: form.note || null })}>Save</Button></>}>
        {form && (
          <div className="space-y-3">
            <p className="rounded-lg bg-paper/70 p-2 text-xs text-muted">Cash in the landscape cash book now: <b className="tnum text-ink">{formatCurrency(q.data?.cash_available ?? 0)}</b>. You cannot give more than this.</p>
            <Field label="Project" required>
              {projectId ? <div className="rounded-xl border border-line bg-paper/60 px-3 py-2 text-sm font-medium">This project</div> : (
                <Select value={form.project_id} onChange={(e) => setForm({ ...form, project_id: e.target.value })}><option value="">Choose the project…</option>{(projQ.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.project_no} — {x.title}</option>)}</Select>
              )}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount (₹)" error={errors.amount?.[0]}><Input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
              <Field label="Date"><Input type="date" value={form.given_on} onChange={(e) => setForm({ ...form, given_on: e.target.value })} /></Field>
            </div>
            <Field label="Note (optional)"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
      <Modal open={Boolean(spend)} onClose={() => setSpend(null)} title={spend?.mode === 'back' ? 'Hand back unspent cash' : 'Note a spend'}
        footer={<><Button variant="ghost" size="sm" onClick={() => setSpend(null)}>Cancel</Button><Button size="sm" disabled={spendM.isPending || !Number(spend?.amount) || (spend?.mode === 'spend' && !spend?.what.trim())} onClick={() => spendM.mutate(spend)}>Save</Button></>}>
        {spend && (
          <div className="space-y-3">
            <p className="rounded-lg bg-paper/70 p-2 text-xs text-muted">{spend.row.given_to} still has <b className="tnum text-ink">{formatCurrency(spend.row.balance)}</b> of this cash.{spend.mode === 'spend' && (spend.row.project_id || projectId) ? ' The spend is charged to the project as an expense.' : ''}{spend.mode === 'back' ? ' It goes back into the landscape cash book.' : ''}</p>
            {spend.mode === 'spend' && <Field label="What was it for?" error={errors.what?.[0]}><Input value={spend.what} onChange={(e) => setSpend({ ...spend, what: e.target.value })} /></Field>}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount (₹)" error={errors.amount?.[0]}><Input type="number" min="0" step="0.01" value={spend.amount} onChange={(e) => setSpend({ ...spend, amount: e.target.value })} /></Field>
              <Field label="Date"><Input type="date" value={spend.spent_on} onChange={(e) => setSpend({ ...spend, spent_on: e.target.value })} /></Field>
            </div>
            {spend.mode === 'spend' && !spend.row.project_id && !projectId && (
              <Field label="Charge to a project (optional)"><Select value={spend.project_id ?? ''} onChange={(e) => setSpend({ ...spend, project_id: e.target.value })}><option value="">Not for one project</option>{(projQ.data ?? []).map((x) => <option key={x.id} value={x.id}>{x.project_no} — {x.title}</option>)}</Select></Field>
            )}
            {spend.mode === 'spend' && <Field label="Type"><Select value={spend.category} onChange={(e) => setSpend({ ...spend, category: e.target.value })}><option value="plants">Plants</option><option value="material">Material</option><option value="transport">Transport</option><option value="fuel">Petrol / fuel</option><option value="food">Food</option><option value="site_visit">Site visit</option><option value="other">Other</option></Select></Field>}
          </div>
        )}
      </Modal>
    </Card>
  );
}


const num0 = (v) => Number(v) || 0;
const blankRow = () => ({ name: '', amount: '' });

/** Name + amount rows. A new empty row appears by itself as you type in the last one. */
function RowsEditor({ title, rows, onChange, placeholder, amountLabel, listId, onNamePicked }) {
  const total = rows.reduce((t, r) => t + num0(r.amount), 0);
  const set = (i, patch) => {
    const next = rows.map((r, k) => (k === i ? { ...r, ...patch } : r));
    const last = next[next.length - 1];
    onChange(last.name.trim() || num0(last.amount) ? [...next, blankRow()] : next);
  };
  return (
    <div>
      <div className="mb-2 flex items-center justify-between"><span className="text-sm font-medium">{title}</span><span className="tnum text-sm text-muted">{formatCurrency(total)}</span></div>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_6rem] gap-2">
            <Input list={listId} placeholder={placeholder} value={r.name} onChange={(e) => { const patch = { name: e.target.value }; const w = onNamePicked?.(e.target.value); if (w && !num0(r.amount)) patch.amount = String(w); set(i, patch); }} />
            <Input type="number" inputMode="decimal" min="0" step="0.01" placeholder={amountLabel} value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} />
          </div>
        ))}
      </div>
    </div>
  );
}

const CARD_ICON = { work: UsersIcon, plants: TruckIcon, changes: PencilSquareIcon, payments: BanknotesIcon, petty: WalletIcon };
const CARD_TONE = { work: 'green', plants: 'blue', changes: 'amber', payments: 'violet', petty: 'rose' };

/** One card of the Work tab. Pressing it opens a pop-up to add the data. */
const ACC_GREEN = {
  work:    { bg: 'bg-[#E6F0C4] hover:bg-[#DCE9B2]', ink: 'text-[#3F4F16]', chip: 'bg-white text-[#647A24]', arrow: 'bg-[#647A24] text-white' },
  plants:  { bg: 'bg-[#CBDC8E] hover:bg-[#C0D37E]', ink: 'text-[#37460F]', chip: 'bg-white/90 text-[#647A24]', arrow: 'bg-[#54681D] text-white' },
  changes: { bg: 'bg-[#A9C05A] hover:bg-[#9FB84C]', ink: 'text-[#2D3A0B]', chip: 'bg-white/85 text-[#54681D]', arrow: 'bg-[#3F4F16] text-white' },
  payments:{ bg: 'bg-[#8EA53F] hover:bg-[#839A36]', ink: 'text-white', chip: 'bg-white/25 text-white', arrow: 'bg-white text-[#54681D]' },
  petty:   { bg: 'bg-[#647A24] hover:bg-[#586D1E]', ink: 'text-white', chip: 'bg-white/20 text-white', arrow: 'bg-white text-[#3F4F16]' },
};

function Acc({ k, title, hint, value, section, setSection, children }) {
  const Icon = CARD_ICON[k] ?? PlusIcon;
  const g = ACC_GREEN[k] ?? ACC_GREEN.work;
  return (
    <>
      <button type="button" onClick={() => setSection(k)} className={classNames('group flex min-h-[132px] flex-col items-start gap-3 rounded-2xl p-5 text-left shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md', g.bg, g.ink)}>
        <span className={classNames('flex size-10 items-center justify-center rounded-full', g.chip)}><Icon className="size-5" /></span>
        <span className="block w-full">
          <span className="block text-sm font-semibold">{title}</span>
          {value !== undefined && <span className="tnum mt-1 block text-xl font-bold leading-tight">{value}</span>}
        </span>
      </button>
      <Modal open={section === k} onClose={() => setSection('')} title={title} size="xl">{children}</Modal>
    </>
  );
}

/**
 * The project's day, as a tab of the project page: the day, then one section at a time —
 * daily work (workers & wages, cash paid, materials), plants, changes, customer payments, petty cash.
 */
export function ProjectDayPanel({ projectId, date: dateProp }) {
  const open = true;
  const [section, setSection] = useState('');
  const qc = useQueryClient();
  const toast = useToast();
  const [date, setDate] = useState(dateProp || todayISO());
  const [day, setDay] = useState(null);   // { work_status, workers, payments, materials }
  useEffect(() => { if (open) setDate(dateProp || todayISO()); }, [open, dateProp]);
  const q = useQuery({ queryKey: ['landscape-project', projectId], queryFn: () => api.get(`/landscape/projects/${projectId}`).then((r) => r.data.data), enabled: open && Boolean(projectId) });
  const dayQ = useQuery({ queryKey: ['landscape-project-day', projectId, date], queryFn: () => api.get(`/landscape/projects/${projectId}/day`, { params: { date } }).then((r) => r.data.data), enabled: open && Boolean(projectId) && Boolean(date), staleTime: 0, gcTime: 0 });
  const dayMissing = day === null;   // data can arrive before the sheet is built, or the sheet be cleared while the data stays: build it again
  useEffect(() => {
    const x = dayQ.data;
    if (!x) return;
    const lines = (rows, key) => [...(rows ?? []).map((r) => ({ name: r.name, amount: r[key] || '' })), blankRow()];
    setDay({ work_status: x.work_status ?? '', workers: lines(x.workers, 'wage'), expenses: [...(x.payments ?? []).map((r) => ({ name: r.name, amount: r.amount || '', src: 'payments' })), ...(x.materials ?? []).map((r) => ({ name: r.name, amount: r.amount || '', src: 'materials' }))], extra: x.extra ?? [] });
  }, [dayQ.data, dayMissing]);
  const put = (res) => { qc.setQueryData(['landscape-project', projectId], res.data.data); qc.invalidateQueries({ queryKey: ['landscape'] }); if (res.data.message) toast.success(res.data.message); };
  const fail = (e) => toast.error(apiMessage(e, 'Something went wrong.'));
  const saveDayM = useMutation({
    mutationFn: () => api.put(`/landscape/projects/${projectId}/day`, {
      date, work_status: day.work_status || null,
      workers: day.workers.filter((r) => r.name.trim()).map((r) => ({ name: r.name, wage: num0(r.amount) })),
      payments: day.expenses.filter((r) => r.src === 'payments' && (r.name.trim() || num0(r.amount))).map((r) => ({ name: r.name, amount: num0(r.amount) })),
      materials: day.expenses.filter((r) => r.src !== 'payments' && (r.name.trim() || num0(r.amount))).map((r) => ({ name: r.name, amount: num0(r.amount) })),
      extra: (day.extra ?? []).filter((x) => x.label.trim()),
    }),
    onSuccess: async () => { setSection(''); toast.success('Daily work saved.'); await qc.invalidateQueries({ queryKey: ['landscape-project', projectId] }); qc.invalidateQueries({ queryKey: ['landscape'] }); dayQ.refetch(); },
    onError: fail,
  });
  const d = q.data;
  const working = d && ['approved', 'in_progress'].includes(d.project.status);
  const needsSign = d && d.project.status === 'approved' && !d.project.signed_at;
  const ctx = d ? { company: d.company, project: d.project, estimate: d.estimates?.find((e) => e.id === d.project.approved_estimate_id) ?? d.estimates?.[0] } : null;
  const set = (patch) => setDay((x) => ({ ...x, ...patch }));
  const known = dayQ.data?.known_workers ?? [];
  const previous = dayQ.data?.previous;
  const wageOf = (name) => known.find((k) => k.name.toLowerCase() === name.trim().toLowerCase())?.wage;
  const dayTotal = day ? ['workers', 'expenses'].reduce((t, k) => t + day[k].reduce((a, r) => a + num0(r.amount), 0), 0) : 0;
  const copyPrevious = () => set({ workers: [...previous.workers.map((w) => ({ name: w.name, amount: w.wage || '' })), blankRow()] });
  const ready = d && working && !needsSign;
  return (
    <Panel icon={CalendarDaysIcon} title="Add today's work" sub="Pick the day, then open the part you need"
      right={<div className="flex items-center gap-2 text-sm"><span className="text-muted">Day</span><Input type="date" className="w-44" value={date} onChange={(e) => { setDay(null); setDate(e.target.value); }} /></div>}>
      <div className="space-y-5 p-1">
      {(q.isLoading || (working && !day && dayQ.isLoading)) && <div className="flex justify-center py-10"><Spinner className="size-5" /></div>}
      {d && !working && <Card className="p-5 text-sm text-muted">This project is {d.project.status.replace('_', ' ')}, so nothing more can be added.</Card>}
      {d && working && needsSign && <Card className="p-5 text-sm text-warning">Tick “Customer signed the work order” (Work order tab) before the work starts.</Card>}
      {d && working && !d.project.approved_estimate_id && <Card className="p-5 text-sm text-muted">Approve an estimate first.</Card>}
      {ready && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
          <Acc section={section} setSection={setSection} k="work" title="Labour" value={formatCurrency(day ? day.workers.reduce((a, r) => a + num0(r.amount), 0) : 0)} hint="Workers and daily wages">{day ? (
            <div className="space-y-6 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><div className="text-base font-semibold">Labour — {formatDate(date)}</div><div className="mt-0.5 text-sm text-muted">Workers and their daily wage become this project&apos;s cost and go out of the landscaping cash book.{d.project.status === 'approved' ? ' Saving the first day starts the work.' : ''}</div></div>
                <div className="text-right"><div className="microlabel text-faint">Labour of the day</div><div className="tnum text-2xl font-semibold">{formatCurrency(day ? day.workers.reduce((a, r) => a + num0(r.amount), 0) : 0)}</div></div>
              </div>
              <div>
                <RowsEditor title="Labour wages — workers and daily wage" rows={day.workers} onChange={(workers) => set({ workers })} placeholder="Worker name" amountLabel="Wage" listId="pd-workers" onNamePicked={wageOf} />
                <datalist id="pd-workers">{known.map((k) => <option key={k.name} value={k.name} />)}</datalist>
                {previous && !day.workers.some((r) => r.name.trim()) && <button type="button" className="mt-2 text-sm font-medium text-leaf hover:underline" onClick={copyPrevious}>Same workers as {formatDate(previous.date)} ({previous.workers.length})</button>}
              </div>
              <div className="flex justify-end border-t border-line pt-4"><Button disabled={saveDayM.isPending} onClick={() => saveDayM.mutate()}>Save daily work</Button></div>
            </div>
          ) : dayQ.isError ? (
            <div className="space-y-3 p-6 text-center text-sm"><p className="text-danger">{apiMessage(dayQ.error, 'The day could not be loaded.')}</p><Button size="sm" variant="outline" onClick={() => dayQ.refetch()}>Try again</Button></div>
          ) : <div className="flex justify-center p-6"><Spinner className="size-5" /></div>}</Acc>
          <Acc section={section} setSection={setSection} k="expenses" title="Expenses" value={formatCurrency(day ? day.expenses.reduce((a, r) => a + num0(r.amount), 0) : 0)} hint="Petrol, food, transport and more">{day ? (
            <div className="space-y-6 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><div className="text-base font-semibold">Expenses — {formatDate(date)}</div><div className="mt-0.5 text-sm text-muted">Petrol, food, transport and other site expenses. Each line is charged to this project and taken out of the landscaping cash book with its name and amount.</div></div>
                <div className="text-right"><div className="microlabel text-faint">Expenses of the day</div><div className="tnum text-2xl font-semibold">{formatCurrency(day ? day.expenses.reduce((a, r) => a + num0(r.amount), 0) : 0)}</div></div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">Quick add:</span>
                {['Petrol', 'Food', 'Transport', 'Tea', 'Auto fare', 'Material', 'Site visit'].map((n) => (
                  <button key={n} type="button" className="rounded-full border border-[#C3D587] bg-[#F4F8E8] px-2.5 py-1 font-medium text-[#54681D] hover:bg-[#EAF2D3]" onClick={() => set({ expenses: [...day.expenses.filter((r) => r.name.trim() || num0(r.amount)), { name: n, amount: '', src: n === 'Material' ? 'materials' : 'payments' }] })}>{n}</button>
                ))}
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between"><span className="text-sm font-medium">Other expenses</span>{day.expenses.length > 0 && <span className="tnum text-sm text-muted">{formatCurrency(day.expenses.reduce((t, r) => t + num0(r.amount), 0))}</span>}</div>
                <div className="space-y-2">
                  {day.expenses.map((r, i) => (
                    <div key={i} className="grid grid-cols-[1fr_8rem_auto] gap-2">
                      <Input placeholder="Expense (for example transport, cement, tea)" value={r.name} onChange={(e) => set({ expenses: day.expenses.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)) })} />
                      <Input type="number" min="0" step="0.01" placeholder="₹" value={r.amount} onChange={(e) => set({ expenses: day.expenses.map((x, k) => (k === i ? { ...x, amount: e.target.value } : x)) })} />
                      <button type="button" aria-label="Remove expense" className="rounded-lg px-2 text-muted hover:text-danger" onClick={() => set({ expenses: day.expenses.filter((_, k) => k !== i) })}>✕</button>
                    </div>
                  ))}
                </div>
                <button type="button" className="mt-2 rounded-xl border border-dashed border-leaf/50 px-3 py-1.5 text-sm font-medium text-leaf hover:bg-leaf-soft" onClick={() => set({ expenses: [...day.expenses, { name: '', amount: '', src: 'materials' }] })}>+ Add expense</button>
              </div>
              <div className="flex justify-end border-t border-line pt-4"><Button disabled={saveDayM.isPending} onClick={() => saveDayM.mutate()}>Save daily work</Button></div>
            </div>
          ) : dayQ.isError ? (
            <div className="space-y-3 p-6 text-center text-sm"><p className="text-danger">{apiMessage(dayQ.error, 'The day could not be loaded.')}</p><Button size="sm" variant="outline" onClick={() => dayQ.refetch()}>Try again</Button></div>
          ) : <div className="flex justify-center p-6"><Spinner className="size-5" /></div>}</Acc>
          {d.project.approved_estimate_id && (
            <>
              <Acc section={section} setSection={setSection} k="plants" title="Plants sent" value={(d.movements ?? []).filter((x) => x.status !== 'cancelled' && x.status !== 'rejected').length} hint="issue / return lines of plants"><PlantsCard d={d} put={put} fail={fail} ctx={ctx} date={date} bare /></Acc>
              <Acc section={section} setSection={setSection} k="changes" title="Changes" value={(d.changes ?? []).length} hint="changes recorded on this job"><ChangeHistoryCard d={d} put={put} fail={fail} date={date} bare /></Acc>
              <Acc section={section} setSection={setSection} k="payments" title="Customer payments" value={formatCurrency((d.payments ?? []).filter((x) => x.status === 'received').reduce((t, x) => t + x.amount, 0))} hint="received from the customer"><PaymentsCard d={d} put={put} fail={fail} ctx={ctx} date={date} bare /></Acc>
              <Acc section={section} setSection={setSection} k="petty" title="Petty cash" value="Staff cash" hint="Given to staff, spent and handed back"><PettyCashCard projectId={d.project.id} staff={d.staff ?? []} canManage={d.can.manage} date={date} bare /></Acc>
            </>
          )}
        </div>
      )}
      </div>
    </Panel>
  );
}
