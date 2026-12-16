import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BanknotesIcon, PencilSquareIcon, PlusIcon, PrinterIcon, TruckIcon, UsersIcon, WalletIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useToast } from '../../lib/toast';
import { apiMessage } from '../../lib/formErrors';
import { useConfirm } from '../../lib/confirm';
import { TONES } from './LandscapeUi';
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
        <Input type="number" min="0" step="0.01" value={text} onChange={(e) => type(e.target.value)} />
        <Select value={unit} onChange={(e) => switchUnit(e.target.value)} className="w-24 shrink-0"><option value="sqft">sq ft</option><option value="sqm">sq m</option></Select>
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
    <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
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

/** Extra amount and discount on the final bill. Used in the Work finished box. */
export function FinalBillFields({ value, onChange, report }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  const total = Math.max(0, (report?.contract_value ?? 0) - Number(report?.extra_amount ?? 0) + Number(report?.final_discount ?? 0) + Number(value.extra_amount || 0) - Number(value.final_discount || 0));
  return (
    <div className="mt-3 space-y-3 rounded-xl border border-line p-3">
      <div className="text-sm font-semibold">Final bill</div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Extra amount to add (₹)"><Input type="number" min="0" step="0.01" value={value.extra_amount} onChange={set('extra_amount')} /></Field>
        <Field label="Discount to give (₹)"><Input type="number" min="0" step="0.01" value={value.final_discount} onChange={set('final_discount')} /></Field>
        <Field label="What the extra amount is for (optional)" className="sm:col-span-2"><Input maxLength={200} value={value.extra_note} onChange={set('extra_note')} /></Field>
      </div>
      <div className="text-sm">Final bill total <b className="tnum">{formatCurrency(total)}</b></div>
    </div>
  );
}

const KIND_LABEL = { area: 'Area', plant: 'Number of plants / plant', size: 'Size', category: 'Category', extra_work: 'Extra work', other: 'Anything else' };
const KIND_CHIPS = [['other', 'Anything'], ['area', 'Area'], ['plant', 'Plants'], ['size', 'Size'], ['extra_work', 'Extra work']];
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
export function ChangeHistoryCard({ d, put, fail, date, bare }) {
  const p = d.project;
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const working = ['approved', 'in_progress'].includes(p.status);
  const m = useMutation({
    mutationFn: (f) => api.post(`/landscape/projects/${p.id}/changes`, f),
    onSuccess: (res) => { put(res); setForm(null); }, onError: (e) => { setErrors(e?.response?.data?.errors ?? {}); fail(e); },
  });
  const blank = { kind: 'other', pick: '', item_name: '', old_value: '', new_value: '', old_qty: '', new_qty: '', rate: '', new_area: '', area_unit: 'sqft', price_effect: '', reason: '', extra: [], product_id: '' };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const submit = () => {
    const f = form; const body = { kind: f.kind, reason: f.reason || null, changed_on: date || undefined };
    if (f.item_name) body.item_name = f.item_name;
    if (f.kind === 'other') { body.old_value = f.old_value || null; body.new_value = f.new_value || null; }
    if (f.kind === 'area') { body.new_area = Number(f.new_area); body.area_unit = f.area_unit; }
    if (f.kind === 'plant') { ['old_qty', 'new_qty', 'rate'].forEach((k) => { if (f[k] !== '') body[k] = Number(f[k]); }); if (f.old_value) body.old_value = f.old_value; if (f.new_value) body.new_value = f.new_value; }
    if (f.kind === 'size') { body.old_value = f.old_value || null; body.new_value = f.new_value; }
    if (f.price_effect !== '') body.price_effect = Number(f.price_effect);
    const extra = (f.extra ?? []).filter((x) => x.label.trim());
    if (extra.length) body.extra = extra;
    m.mutate(body);
  };
  const rows = d.changes ?? [];
  // The bill as it stands, and as it will be after the change being typed.
  const preview = (f) => {
    const est = (d.estimates ?? []).find((e) => e.id === p.approved_estimate_id);
    const gst = 1 + (Number(est?.gst_percent) || 0) / 100;
    let effect = 0;
    if (f.price_effect !== '' && f.price_effect != null) effect = Number(f.price_effect) || 0;
    else if (f.kind === 'area' && Number(f.new_area)) {
      const newSqft = f.area_unit === 'sqm' ? Number(f.new_area) / 0.09290304 : Number(f.new_area);
      const lastArea = rows.filter((c) => c.kind === 'area').sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
      const oldSqft = (lastArea ? parseFloat(lastArea.new_value) : null) ?? Number(est?.area_sqft ?? p.site_area_sqft ?? 0);
      effect = (newSqft - (oldSqft || 0)) * (Number(est?.rate_per_sqft) || 0) * gst;
    } else if (f.kind === 'plant' && (f.old_qty !== '' || f.new_qty !== '')) effect = ((Number(f.new_qty) || 0) - (Number(f.old_qty) || 0)) * (Number(f.rate) || 0) * gst;
    effect = Math.round(effect * 100) / 100;
    const r = d.report ?? {};
    return { effect, lines: [['Estimate', r.estimate_total], ['Changes so far', r.changes_total], ['Extra charge', r.extra_amount], ['Plants returned', -(r.returns_value || 0)], ['Final discount', -(r.final_discount || 0)]].filter(([l, v]) => l === 'Estimate' || Number(v)), now: Number(r.contract_value) || 0 };
  };
  // What can be changed depends on the project's own data: the approved estimate lines and the plants issued to it.
  const options = useMemo(() => {
    const out = [];
    const est = (d.estimates ?? []).find((e) => e.id === p.approved_estimate_id);
    (est?.items ?? []).forEach((it, i) => out.push({ key: `e${i}`, product_id: it.product_id, name: it.name, qty: Number(it.qty) || 0, rate: Number(it.rate) || 0, plant: (it.kind ?? 'plant') === 'plant', label: `${it.name} — ${Number(it.qty) || 0} in the estimate @ ${formatCurrency(Number(it.rate) || 0)}` }));
    const net = {};
    (d.movements ?? []).filter((m) => m.status === 'done').forEach((m) => { const n = (net[m.product_name] ??= { qty: 0, rate: m.bill_rate, product_id: m.product_id }); n.qty += m.type === 'issue' ? m.qty : -m.qty; if (m.type === 'issue') n.rate = m.bill_rate; });
    Object.entries(net).filter(([, v]) => v.qty > 0).forEach(([name, v]) => out.push({ key: `m${name}`, product_id: v.product_id, name, qty: v.qty, rate: v.rate, plant: true, label: `${name} — ${v.qty} now with the project (issued) @ ${formatCurrency(v.rate)}` }));
    return out;
  }, [d.estimates, d.movements, p.approved_estimate_id]);
  const productsQ = useQuery({ queryKey: ['landscape-products'], queryFn: () => api.get('/landscape/products').then((r) => r.data.data), enabled: Boolean(form), staleTime: 60000 });
  const products = productsQ.data ?? [];
  // The "before" value fills in by itself: the last value recorded for this item, else what the plant's stock record says.
  const autoBefore = (kind, name, productId) => {
    if (kind !== 'size' || !name) return '';
    const last = rows.filter((c) => c.kind === kind && c.item_name === name && c.new_value).sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
    if (last) return last.new_value;
    const prod = products.find((x) => x.id === productId) ?? products.find((x) => x.name === name);
    return prod?.size || '';
  };
  const pick = (key) => {
    const o = options.find((x) => x.key === key);
    setForm((f) => ({ ...f, pick: key, product_id: o?.product_id ?? '', item_name: o ? o.name : '', old_value: autoBefore(f.kind, o?.name, o?.product_id), ...(f.kind === 'plant' && o ? { old_qty: String(o.qty), new_qty: String(o.qty), rate: String(o.rate) } : {}) }));
  };
  const pickStock = (id) => {
    const pr = products.find((x) => x.id === id);
    setForm((f) => ({ ...f, product_id: id, item_name: pr?.name ?? '', old_value: autoBefore(f.kind, pr?.name, id), ...(f.kind === 'plant' && pr ? { old_qty: '0', new_qty: '', rate: String(pr.retail_price ?? '') } : {}) }));
  };
  const picker = (list) => (
    <Field label={form.kind === 'plant' ? 'Which plant?' : 'Which item?'} error={errors.item_name?.[0]} className="col-span-2">
      <Select value={form.pick ?? ''} onChange={(e) => pick(e.target.value)}>
        <option value="">{list.length ? 'Choose from this project…' : 'Nothing in this project yet — type below'}</option>
        {list.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        <option value="__other">Other (type the name)</option>
      </Select>
      {(form.pick === '__other' || list.length === 0) && (
        <div className="mt-1.5 space-y-1.5">
          <Select value={form.product_id} onChange={(e) => pickStock(e.target.value)}><option value="">{products.length ? 'Choose a plant / item from stock…' : 'Loading stock…'}</option>{products.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>
          <Input placeholder="…or type a name" value={form.item_name} onChange={(e) => setForm({ ...form, item_name: e.target.value, product_id: '' })} />
        </div>
      )}
    </Field>
  );
  return (
    <Card className={bare ? 'overflow-hidden !rounded-none !border-0 !bg-transparent !shadow-none' : 'overflow-hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper/60 px-4 py-2.5">
        <div><div className="text-sm font-semibold">Changes during the work</div><div className="text-xs text-muted">Any change — area, number of plants, a plant, size, extra work or anything else. Add a price change if there is one. Each change stays here for good.</div></div>
        {d.can.manage && working && <Button size="sm" variant="outline" onClick={() => { setErrors({}); setForm(blank); }}><PlusIcon className="size-4" /> Record a change</Button>}
      </div>
      {rows.length === 0 ? <div className="p-6 text-center text-sm text-muted">No changes yet.</div> : (
        <ul>
          {rows.map((c) => (
            <li key={c.id} className="border-b border-line/60 px-4 py-2.5 text-sm last:border-0">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">{c.kind === 'other' ? (c.item_name || 'Change') : `${KIND_LABEL[c.kind] ?? c.kind}${c.item_name && c.item_name !== KIND_LABEL[c.kind] ? ` — ${c.item_name}` : ''}`}</div>
                  {(c.old_value || c.new_value) && <div className="text-xs text-muted">{c.old_value || '—'} → {c.new_value || '—'}</div>}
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
      <Modal open={Boolean(form)} onClose={() => setForm(null)} title="Record a change" size="lg"
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={m.isPending} onClick={submit}>Save change</Button></>}>
        {form && (
          <div className="space-y-3">
            <div>
              <div className="mb-1.5 text-sm font-medium">What changed?</div>
              <div className="flex flex-wrap gap-2">
                {KIND_CHIPS.map(([k, l]) => <button key={k} type="button" onClick={() => setForm({ ...blank, kind: k })} className={classNames('rounded-full border px-3.5 py-1.5 text-sm font-medium', form.kind === k ? 'border-leaf bg-leaf text-white' : 'border-line bg-white text-muted hover:border-leaf hover:text-leaf')}>{l}</button>)}
              </div>
              <p className="mt-1 text-xs text-muted">Pick “Anything” to record any change in your own words. The other buttons help with area, plants and size.</p>
            </div>
            {form.kind === 'other' && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="What changed? (type anything)" error={errors.item_name?.[0]} className="col-span-2"><Input list="change-ideas" placeholder="For example: number of plants, pot size, lawn area, lighting…" value={form.item_name} onChange={set('item_name')} /><datalist id="change-ideas">{CHANGE_IDEAS.map((x) => <option key={x} value={x} />)}</datalist></Field>
                <Field label="Before"><Input value={form.old_value} onChange={set('old_value')} placeholder="Old value (if any)" /></Field>
                <Field label="Now" error={errors.new_value?.[0]}><Input value={form.new_value} onChange={set('new_value')} placeholder="New value" /></Field>
              </div>
            )}
            {form.kind === 'area' && (
              <div className="grid grid-cols-2 gap-3">
                <p className="col-span-2 rounded-lg bg-paper/70 p-2 text-xs text-muted">Current area of this project: <b className="text-ink">{p.site_area_sqft ? formatArea(p.site_area_sqft) : 'not entered'}</b></p>
                <Field label="New total area" error={errors.new_area?.[0]}><Input type="number" min="0" step="0.01" value={form.new_area} onChange={set('new_area')} /></Field>
                <Field label="Unit"><Select value={form.area_unit} onChange={set('area_unit')}><option value="sqft">sq ft</option><option value="sqm">sq m</option></Select></Field>
                <p className="col-span-2 text-xs text-muted">The price is worked out from the approved rate per sq ft. Change it below if you agreed something else.</p>
              </div>
            )}
            {form.kind === 'plant' && (
              <div className="grid grid-cols-2 gap-3">
                {picker(options.filter((o) => o.plant))}
                <Field label="Quantity before"><Input type="number" min="0" value={form.old_qty} onChange={set('old_qty')} /></Field>
                <Field label="Quantity now"><Input type="number" min="0" value={form.new_qty} onChange={set('new_qty')} /></Field>
                <Field label="Rate each (₹)"><Input type="number" min="0" step="0.01" value={form.rate} onChange={set('rate')} /></Field>
              </div>
            )}
            {form.kind === 'size' && (
              <div className="grid grid-cols-2 gap-3">
                {picker(options)}
                <Field label={`${KIND_LABEL[form.kind]} before${form.old_value ? ' (filled in automatically)' : ''}`}><Input placeholder={form.item_name ? 'Not known yet — type it once' : 'Choose the item first'} value={form.old_value} onChange={set('old_value')} /></Field>
                <Field label={`${KIND_LABEL[form.kind]} now`} error={errors.new_value?.[0]}><Input value={form.new_value} onChange={set('new_value')} /></Field>
              </div>
            )}
            {form.kind === 'extra_work' && <Field label="Extra work" error={errors.item_name?.[0]}><Input value={form.item_name} onChange={set('item_name')} /></Field>}
            <Field label={form.kind === 'extra_work' ? 'Price of the extra work (₹)' : form.kind === 'other' ? 'Price change (₹) — leave empty if none' : 'Price change (₹) — leave empty to work it out'} error={errors.price_effect?.[0]}>
              <Input type="number" step="0.01" value={form.price_effect} onChange={set('price_effect')} />
            </Field>
            {(() => { const v = preview(form); return (
              <div className="rounded-xl border border-leaf/30 bg-leaf-soft/40 p-3 text-sm">
                <div className="mb-1.5 text-xs font-semibold text-leaf">Bill with this change</div>
                <table className="w-full"><tbody>
                  {v.lines.map(([l, x]) => <tr key={l}><td className="py-0.5 text-muted">{l}</td><td className="tnum py-0.5 text-right">{Number(x) < 0 ? `− ${formatCurrency(-x)}` : formatCurrency(x)}</td></tr>)}
                  <tr className="border-t border-line/60"><td className="py-0.5 font-medium">Bill now</td><td className="tnum py-0.5 text-right font-medium">{formatCurrency(v.now)}</td></tr>
                  <tr><td className="py-0.5 text-muted">This change</td><td className={classNames('tnum py-0.5 text-right', v.effect > 0 ? 'text-danger' : v.effect < 0 ? 'text-leaf' : 'text-muted')}>{v.effect === 0 ? 'No price change' : signed(v.effect)}</td></tr>
                  <tr className="border-t border-line/60"><td className="py-0.5 font-semibold">Bill after this change</td><td className="tnum py-0.5 text-right text-base font-semibold">{formatCurrency(v.now + v.effect)}</td></tr>
                </tbody></table>
              </div>
            ); })()}
            <Field label="Reason (optional)"><Textarea rows={2} value={form.reason} onChange={set('reason')} /></Field>
            <ExtraFields rows={form.extra} onChange={(extra) => setForm({ ...form, extra })} />
          </div>
        )}
      </Modal>
    </Card>
  );
}

/** Money the customer paid for this job. All of it is credited straight to the main bank account. */
export function PaymentsCard({ d, put, fail, ctx, date, bare }) {
  const p = d.project;
  const confirm = useConfirm();
  const [form, setForm] = useState(null);
  const addM = useMutation({ mutationFn: (f) => api.post(`/landscape/projects/${p.id}/payments`, f), onSuccess: (res) => { put(res); setForm(null); }, onError: fail });
  const cancelM = useMutation({ mutationFn: (id) => api.delete(`/landscape/payments/${id}`), onSuccess: put, onError: fail });
  const rows = d.payments ?? [];
  const canAdd = d.can.manage && p.status !== 'cancelled';
  return (
    <Card className={bare ? 'overflow-hidden !rounded-none !border-0 !bg-transparent !shadow-none' : 'overflow-hidden'}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper/60 px-4 py-2.5">
        <div><div className="text-sm font-semibold">Payments from the customer</div><div className="text-xs text-muted">Cash or bank, all of it is credited straight to the main bank account. The bank book shows this project&apos;s name.</div></div>
        <div className="flex gap-2">
          {d.report?.contract_value > 0 && <Button size="sm" variant="outline" onClick={() => printLandscapeFinalBill({ ...ctx, report: d.report, changes: d.changes, payments: d.payments })}><PrinterIcon className="size-4" /> Final bill</Button>}
          {canAdd && <Button size="sm" variant="outline" onClick={() => setForm({ amount: '', mode: 'cash', paid_on: date || todayISO(), note: '' })}><PlusIcon className="size-4" /> Add payment</Button>}
        </div>
      </div>
      {rows.length === 0 ? <div className="p-6 text-center text-sm text-muted">No payment recorded here yet.</div> : (
        <ul>
          {rows.map((x) => (
            <li key={x.id} className={classNames('flex items-center justify-between gap-3 border-b border-line/60 px-4 py-2 text-sm last:border-0', x.status === 'cancelled' && 'opacity-50')}>
              <div className="min-w-0"><div className="font-medium">{formatDate(x.paid_on)} · {x.mode}{x.status === 'cancelled' ? ' · cancelled' : ''}</div><div className="text-xs text-muted">{x.note}</div></div>
              <div className="flex items-center gap-2"><span className="tnum font-semibold">{formatCurrency(x.amount)}</span>
                {canAdd && x.status === 'received' && <button type="button" className="text-xs text-muted hover:text-danger" onClick={async () => { if (await confirm({ title: 'Cancel this payment?', message: `${formatCurrency(x.amount)} will be removed from the bank book.`, confirmLabel: 'Cancel payment' })) cancelM.mutate(x.id); }}>Cancel</button>}</div>
            </li>
          ))}
        </ul>
      )}
      <Modal open={Boolean(form)} onClose={() => setForm(null)} title="Payment from the customer"
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={addM.isPending || !Number(form?.amount)} onClick={() => addM.mutate({ ...form, amount: Number(form.amount) })}>Save payment</Button></>}>
        {form && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount (₹)"><Input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
              <Field label="Paid by"><Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>{['cash', 'upi', 'card', 'bank', 'cheque'].map((m) => <option key={m} value={m}>{m}</option>)}</Select></Field>
              <Field label="Date"><Input type="date" value={form.paid_on} onChange={(e) => setForm({ ...form, paid_on: e.target.value })} /></Field>
              <Field label="Note (optional)"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            </div>
            <p className="rounded-lg bg-leaf-soft/60 p-2 text-xs text-muted">{form.mode === 'cash' ? 'The cash is credited straight to the main bank account, and this project notes it.' : 'The amount is credited to the main bank account.'}</p>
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
            <Field label="Plant">
              <Select value={form.product_id} onChange={(e) => setForm({ ...form, product_id: e.target.value })}>
                <option value="">Choose…</option>
                {(form.type === 'return' ? issuedProducts : products).map((x) => <option key={x.id} value={x.id}>{x.name}{form.type === 'issue' && x.stock != null ? ` (${x.stock} in stock)` : ''}</option>)}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Quantity"><Input type="number" min="0" step="1" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} /></Field>
              <Field label={form.type === 'return' ? 'Goes back to branch' : 'Taken from branch'}>
                <Select value={form.location_id} onChange={(e) => setForm({ ...form, location_id: e.target.value })}>
                  {(d.branches ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.id === p.location_id ? ' (project branch)' : ''}</option>)}
                </Select>
              </Field>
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
        <div><div className="text-sm font-semibold">Petty cash for the landscape team</div><div className="text-xs text-muted">Always for one project: the whole project, or one person working on it. Spends are charged to that project. It leaves the landscape cash book. Note what is spent; unspent cash can be handed back.</div></div>
        {canManage && <Button size="sm" variant="outline" onClick={() => { setErrors({}); setForm({ scope: 'project', project_id: projectId ?? '', user_id: '', given_to: '', amount: '', given_on: date || todayISO(), note: '' }); }}><PlusIcon className="size-4" /> Give petty cash</Button>}
      </div>
      {rows.length === 0 ? <div className="p-6 text-center text-sm text-muted">Nothing given yet.</div> : (
        <ul>
          {rows.map((r) => (
            <li key={r.id} className={classNames('border-b border-line/60 px-4 py-2.5 text-sm last:border-0', r.status === 'cancelled' && 'opacity-50')}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0"><div className="font-medium">{r.given_to} <span className="text-xs text-muted">· {r.scope === 'person' ? 'one person' : r.scope === 'team' ? 'whole team (old entry)' : 'whole project'}{!projectId && r.project ? ` · ${r.project}` : ''}</span></div><div className="text-xs text-muted">{formatDate(r.given_on)}{r.note ? ` · ${r.note}` : ''}{r.status === 'cancelled' ? ' · cancelled' : ''}</div></div>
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
            <Field label="Given for">
              <Select value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })}><option value="project">The whole project</option><option value="person">One person in the project</option></Select>
            </Field>
            {form.scope === 'person' && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Staff member"><Select value={form.user_id} onChange={(e) => { const u = staff.find((s) => String(s.id) === e.target.value); setForm({ ...form, user_id: e.target.value, given_to: u?.name ?? form.given_to }); }}><option value="">Choose…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
                <Field label="…or type a name" error={errors.given_to?.[0]}><Input value={form.given_to} onChange={(e) => setForm({ ...form, given_to: e.target.value })} /></Field>
              </div>
            )}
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
            {spend.mode === 'spend' && <Field label="Type"><Select value={spend.category} onChange={(e) => setSpend({ ...spend, category: e.target.value })}><option value="plants">Plants</option><option value="material">Material</option><option value="transport">Transport</option><option value="other">Other</option></Select></Field>}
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
function Acc({ k, title, hint, section, setSection, children }) {
  const Icon = CARD_ICON[k] ?? PlusIcon;
  const t = TONES[CARD_TONE[k] ?? 'green'];
  return (
    <>
      <button type="button" onClick={() => setSection(k)} className={classNames('group flex flex-col items-start gap-3 rounded-2xl border bg-gradient-to-br p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md', t.card)}>
        <span className={classNames('flex size-11 items-center justify-center rounded-xl', t.chip)}><Icon className="size-6" /></span>
        <span><span className="block text-sm font-semibold leading-snug">{title}</span><span className="mt-1 block text-xs text-muted">{hint}</span></span>
        <span className={classNames('mt-auto text-xs font-semibold group-hover:underline', t.text)}>Open →</span>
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
  useEffect(() => {
    const x = dayQ.data;
    if (!x) return;
    const lines = (rows, key) => [...(rows ?? []).map((r) => ({ name: r.name, amount: r[key] || '' })), blankRow()];
    setDay({ work_status: x.work_status ?? '', workers: lines(x.workers, 'wage'), expenses: [...(x.payments ?? []).map((r) => ({ name: r.name, amount: r.amount || '', src: 'payments' })), ...(x.materials ?? []).map((r) => ({ name: r.name, amount: r.amount || '', src: 'materials' }))], extra: x.extra ?? [] });
  }, [dayQ.data]);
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
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Add today&apos;s work</h2>
          <p className="text-sm text-muted">Pick the day, then open the part you need.</p>
        </div>
        <Field label="Day"><Input type="date" className="w-44" value={date} onChange={(e) => { setDay(null); setDate(e.target.value); }} /></Field>
      </div>
      {(q.isLoading || (working && !day && dayQ.isLoading)) && <div className="flex justify-center py-10"><Spinner className="size-5" /></div>}
      {d && !working && <Card className="p-5 text-sm text-muted">This project is {d.project.status.replace('_', ' ')}, so nothing more can be added.</Card>}
      {d && working && needsSign && <Card className="p-5 text-sm text-warning">Tick “Customer signed the work order” (Work order tab) before the work starts.</Card>}
      {d && working && !d.project.approved_estimate_id && <Card className="p-5 text-sm text-muted">Approve an estimate first.</Card>}
      {ready && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Acc section={section} setSection={setSection} k="work" title="Daily work" hint={`Labour wages and other expenses · ${formatCurrency(dayTotal)}`}>{day ? (
            <div className="space-y-6 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><div className="text-base font-semibold">Daily work — {formatDate(date)}</div><div className="mt-0.5 text-sm text-muted">Labour wages and other expenses become this project&apos;s cost.{d.project.status === 'approved' ? ' Saving the first day starts the work.' : ''}</div></div>
                <div className="text-right"><div className="microlabel text-faint">Cost of the day</div><div className="tnum text-2xl font-semibold">{formatCurrency(dayTotal)}</div></div>
              </div>
              <div>
                <RowsEditor title="Labour wages — workers and daily wage" rows={day.workers} onChange={(workers) => set({ workers })} placeholder="Worker name" amountLabel="Wage" listId="pd-workers" onNamePicked={wageOf} />
                <datalist id="pd-workers">{known.map((k) => <option key={k.name} value={k.name} />)}</datalist>
                {previous && !day.workers.some((r) => r.name.trim()) && <button type="button" className="mt-2 text-sm font-medium text-leaf hover:underline" onClick={copyPrevious}>Same workers as {formatDate(previous.date)} ({previous.workers.length})</button>}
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
          ) : <div className="flex justify-center p-6"><Spinner className="size-5" /></div>}</Acc>
          {d.project.approved_estimate_id && (
            <>
              <Acc section={section} setSection={setSection} k="plants" title="Plants sent" hint={`${(d.movements ?? []).filter((x) => x.status !== 'cancelled' && x.status !== 'rejected').length} issue / return line(s)`}><PlantsCard d={d} put={put} fail={fail} ctx={ctx} date={date} bare /></Acc>
              <Acc section={section} setSection={setSection} k="changes" title="Changes" hint={`${(d.changes ?? []).length} recorded`}><ChangeHistoryCard d={d} put={put} fail={fail} date={date} bare /></Acc>
              <Acc section={section} setSection={setSection} k="payments" title="Customer payments" hint={`${formatCurrency((d.payments ?? []).filter((x) => x.status === 'received').reduce((t, x) => t + x.amount, 0))} received`}><PaymentsCard d={d} put={put} fail={fail} ctx={ctx} date={date} bare /></Acc>
              <Acc section={section} setSection={setSection} k="petty" title="Petty cash" hint="Given to staff, spent, handed back"><PettyCashCard projectId={d.project.id} staff={d.staff ?? []} canManage={d.can.manage} date={date} bare /></Acc>
            </>
          )}
        </div>
      )}
    </div>
  );
}
