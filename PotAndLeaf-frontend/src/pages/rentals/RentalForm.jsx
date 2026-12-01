import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import BranchField from '../../components/BranchField';
import { ArrowLeftIcon, PlusIcon, PrinterIcon, TrashIcon } from '@heroicons/react/24/outline';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { defaultCreateCompanyId } from '../../lib/recordCompany';
import { Button, Card, Field, Input, Spinner, Select } from '../../components/ui';
import { useToast } from '../../lib/toast';
import { apiMessage } from '../../lib/formErrors';
import { formatCurrency, todayISO as today } from '../../lib/format';
import { printRentalEstimate } from '../../lib/invoicePrint';
const emptyLine = () => ({ product_id: '', qty: '1', rate_per_cycle: '' });
const CYCLE_DAYS = { daily: 1, weekly: 7, monthly: 30 };
const cycleRate = (product, cycle) => {
  const daily = Number(product?.rental_daily_rate);
  if (!daily) return '';
  return String(daily * (CYCLE_DAYS[cycle] ?? 1));
};
const selectCls = 'h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25';
const numInput = 'h-9 w-full rounded-[10px] border border-line bg-surface px-2 text-right text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-leaf/30';

export default function RentalForm() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { activeCompany, isSuperAdmin, companies, companyId } = useAuth();
  const toast = useToast();
  const presetCompanyId = searchParams.get('company_id') ?? '';
  const [formCompanyId, setFormCompanyId] = useState(() => defaultCreateCompanyId({ filterCompanyId: presetCompanyId, companyId }));
  const [header, setHeader] = useState({ customer_id: '', start_date: today(), expected_end_date: '', billing_cycle: 'daily', deposit: '', auto_bill: true, notes: '', location_id: '' });
  const [lines, setLines] = useState([emptyLine()]);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  const targetCompanyId = isSuperAdmin ? formCompanyId : companyId;
  const companyCfg = targetCompanyId ? withCompany(targetCompanyId) : {};
  const companyReady = !isSuperAdmin || Boolean(formCompanyId);

  useEffect(() => {
    if (!isSuperAdmin) return;
    setFormCompanyId(defaultCreateCompanyId({ filterCompanyId: presetCompanyId, companyId }));
  }, [isSuperAdmin, presetCompanyId, companyId]);

  const { data, isLoading } = useQuery({
    queryKey: ['rental-form-data', targetCompanyId],
    queryFn: () => api.get('/rentals/form-data', companyCfg).then((r) => r.data.data),
    enabled: Boolean(activeCompany) && companyReady && Boolean(targetCompanyId),
  });
  const customers = data?.customers ?? [];
  const products = data?.products ?? [];

  // Print an estimate for the customer from what is on the screen (nothing needs to be saved first).
  function printEstimate() {
    const cust = customers.find((c) => String(c.id) === String(header.customer_id));
    const items = lines.filter((l) => l.product_id).map((l) => ({
      product_name: products.find((p) => p.id === l.product_id)?.name,
      qty: Number(l.qty) || 0,
      rate_per_cycle: Number(l.rate_per_cycle) || 0,
      retail_price: products.find((p) => p.id === l.product_id)?.retail_price,
    }));
    if (!items.length) { toast.error('Add at least one plant to print an estimate.'); return; }
    printRentalEstimate({
      company: data?.company,
      customer_name: cust?.name,
      customer_phone: cust?.phone,
      start_date: header.start_date,
      expected_end_date: header.expected_end_date || null,
      billing_cycle: header.billing_cycle,
      deposit: Number(header.deposit) > 0 ? Number(header.deposit) : null,
      items,
      terms: data?.terms,
      valid_days: data?.estimate_valid_days,
    });
  }

  const err = (k) => errors[k]?.[0];
  const setLine = (i, patch) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const stockFor = (productId) => Number(products.find((p) => p.id === productId)?.current_stock) || 0;
  const lowStockLines = () => lines.filter((l) => l.product_id && Number(l.qty) > stockFor(l.product_id));

  async function save() {
    if (!companyReady || !targetCompanyId) {
      setErrors({ company_id: ['Select a company first.'] });
      return;
    }

    setErrors({}); setSaving(true);
    try {
      const short = lowStockLines();
      if (short.length) {
        const p = products.find((x) => x.id === short[0].product_id);
        toast.info(`Not enough ${p?.name ?? 'stock'}: ${stockFor(short[0].product_id)} available, ${short[0].qty} required. Activation will need more stock.`);
      }
      const res = await api.post('/rentals', {
        customer_id: header.customer_id,
        start_date: header.start_date, expected_end_date: header.expected_end_date || null,
        billing_cycle: header.billing_cycle,
        location_id: header.location_id || undefined,
        auto_bill: header.auto_bill,
        deposit: Number(header.deposit) > 0 ? Number(header.deposit) : null, notes: header.notes || null,
        items: lines.filter((l) => l.product_id).map((l) => ({ product_id: l.product_id, qty: Number(l.qty) || 0, rate_per_cycle: Number(l.rate_per_cycle) || 0 })),
      }, companyCfg);
      const cid = res.data.data.company_id ?? targetCompanyId;
      navigate(cid ? `/rentals/${res.data.data.id}?company_id=${cid}` : `/rentals/${res.data.data.id}`);
    } catch (e) {
      const message = apiMessage(e, 'Could not save rental.');
      setErrors(e.response?.data?.errors ?? { _: [message] });
      toast.error(message);
    } finally { setSaving(false); }
  }

  if (isSuperAdmin && !companyReady) {
    return (
      <div className="space-y-5 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h1 className="page-title">New rental</h1><p className="text-sm text-muted">Choose which company this rental belongs to.</p></div>
          <Button variant="outline" size="sm" onClick={() => navigate('/rentals')}><ArrowLeftIcon className="size-4" /> Back</Button>
        </div>
        <Card className="p-5">
          <Field label="Company" required error={err('company_id')}>
            <Select value={formCompanyId} onChange={(e) => setFormCompanyId(e.target.value)} className={selectCls}>
              <option value="">Select company first…</option>
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        </Card>
      </div>
    );
  }

  if (isLoading) return <div className="flex h-full items-center justify-center"><Spinner className="size-6" /></div>;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="page-title">New rental</h1><p className="text-sm text-muted">Daily-rate plants, security deposit, and cycle billing. Damage and loss are assessed on settle.</p></div>
        <Button variant="outline" size="sm" onClick={() => navigate('/rentals')}><ArrowLeftIcon className="size-4" /> Back</Button>
      </div>

      {errors._ && <div className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">{errors._[0]}</div>}

      {isSuperAdmin && (
        <Card className="p-5">
          <Field label="Company" required error={err('company_id')}>
            <Select value={formCompanyId} onChange={(e) => setFormCompanyId(e.target.value)} className={selectCls}>
              <option value="">Select company first…</option>
              {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <p className="mt-1.5 text-xs text-muted">Customers, products and stock load for the selected company.</p>
        </Card>
      )}

      <Card className="p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <BranchField companyId={targetCompanyId} value={header.location_id} onChange={(v) => setHeader((h) => ({ ...h, location_id: v }))} error={err('location_id')} hint="The rented plants go out from this branch's stock." />
          <Field label="Customer" required error={err('customer_id')}>
            <Select value={header.customer_id} onChange={(e) => setHeader((h) => ({ ...h, customer_id: e.target.value }))} className={selectCls}>
              <option value="">Select…</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Billing cycle" error={err('billing_cycle')}>
            <Select value={header.billing_cycle} onChange={(e) => {
              const cycle = e.target.value;
              setHeader((h) => ({ ...h, billing_cycle: cycle }));
              setLines((prev) => prev.map((l) => {
                const p = products.find((x) => x.id === l.product_id);
                const next = cycleRate(p, cycle);
                return next ? { ...l, rate_per_cycle: next } : l;
              }));
            }} className={selectCls}>
              <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
            </Select>
          </Field>
          <Field label="Start date" required error={err('start_date')}><Input type="date" value={header.start_date} onChange={(e) => setHeader((h) => ({ ...h, start_date: e.target.value }))} /></Field>
          <Field label="Expected end (optional)" error={err('expected_end_date')}><Input type="date" value={header.expected_end_date} onChange={(e) => setHeader((h) => ({ ...h, expected_end_date: e.target.value }))} /></Field>
          <Field label="Security deposit (₹, optional)" error={err('deposit')}><Input type="number" step="0.01" value={header.deposit} onChange={(e) => setHeader((h) => ({ ...h, deposit: e.target.value }))} /></Field>
          <Field label="Auto-bill on cycle">
            <label className="flex h-10 items-center gap-2 text-sm">
              <input type="checkbox" checked={header.auto_bill} onChange={(e) => setHeader((h) => ({ ...h, auto_bill: e.target.checked }))} className="size-4 rounded border-line" />
              Generate invoices automatically
            </label>
          </Field>
        </div>
      </Card>

      {data && products.length === 0 && (
        <Card className="border-warn/40 p-4 text-sm">
          No product is set for rent yet. Open the product in <b>Products</b>, tick <b>“This product can be rented”</b>, enter the daily rate and save. Only those products show here.
        </Card>
      )}

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-faint">
              <th className="microlabel px-3 py-2 font-semibold">Plant</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Qty</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Rate / cycle</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Line total</th>
              <th className="px-3 py-2" />
            </tr></thead>
            <tbody>
              {lines.map((line, i) => (
                <tr key={i} className="border-b border-line/60 last:border-0">
                  <td className="px-3 py-2">
                    <Select value={line.product_id} onChange={(e) => {
                      const id = e.target.value;
                      const p = products.find((x) => x.id === id);
                      setLine(i, { product_id: id, rate_per_cycle: cycleRate(p, header.billing_cycle) || '' });
                    }} className={selectCls}>
                      <option value="">Select…</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id} image={p.image}>
                          {p.name}{p.rental_daily_rate != null ? ` · ₹${p.rental_daily_rate}/day` : ''} · {p.current_stock ?? 0} in stock
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-3 py-2">
                    <input type="number" step="0.001" min="0" className={numInput} value={line.qty} onChange={(e) => setLine(i, { qty: e.target.value })} />
                    {line.product_id && Number(line.qty) > stockFor(line.product_id) && (
                      <p className="mt-1 text-[11px] text-danger">Only {stockFor(line.product_id)} in stock</p>
                    )}
                  </td>
                  <td className="px-3 py-2"><input type="number" step="0.01" className={numInput} value={line.rate_per_cycle} onChange={(e) => setLine(i, { rate_per_cycle: e.target.value })} /></td>
                  <td className="tnum px-3 py-2 text-right font-medium">{formatCurrency((Number(line.qty) || 0) * (Number(line.rate_per_cycle) || 0))}</td>
                  <td className="px-3 py-2"><button onClick={() => setLines((p) => (p.length === 1 ? p : p.filter((_, idx) => idx !== i)))} className="rounded-md p-1.5 text-muted hover:bg-paper hover:text-danger"><TrashIcon className="size-4" /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-3 border-t border-line px-3 py-2">
          <div>
            <Button variant="ghost" size="sm" onClick={() => setLines((p) => [...p, emptyLine()])}><PlusIcon className="size-4" /> Add plant</Button>
            {err('items') && <span className="ml-2 text-xs text-danger">{err('items')}</span>}
          </div>
          {(() => {
            // Rent at a glance: per cycle, and for the whole expected period.
            const perCycle = lines.reduce((t, l) => t + (Number(l.qty) || 0) * (Number(l.rate_per_cycle) || 0), 0);
            const cycleDays = { daily: 1, weekly: 7, monthly: 30 }[header.billing_cycle] ?? 30;
            const cycleWord = { daily: 'day', weekly: 'week', monthly: 'month' }[header.billing_cycle] ?? 'cycle';
            let cycles = null;
            if (header.start_date && header.expected_end_date && header.expected_end_date >= header.start_date) {
              const days = Math.round((new Date(header.expected_end_date) - new Date(header.start_date)) / 86400000) + 1;
              cycles = Math.max(1, Math.ceil(days / cycleDays));
            }
            return (
              <dl className="min-w-[240px] space-y-0.5 text-sm">
                <div className="flex justify-between gap-4"><dt className="text-muted">Rent per {cycleWord}</dt><dd className="tnum font-semibold">{formatCurrency(perCycle)}</dd></div>
                {cycles != null && (
                  <div className="flex justify-between gap-4"><dt className="text-muted">Total for {cycles} {cycleWord}{cycles === 1 ? '' : 's'} (till expected end)</dt><dd className="tnum font-semibold">{formatCurrency(perCycle * cycles)}</dd></div>
                )}
                {Number(header.deposit) > 0 && <div className="flex justify-between gap-4"><dt className="text-muted">Security deposit</dt><dd className="tnum">{formatCurrency(header.deposit)}</dd></div>}
              </dl>
            );
          })()}
        </div>
      </Card>

      <div className="flex items-center justify-end gap-3">
        <Input value={header.notes} onChange={(e) => setHeader((h) => ({ ...h, notes: e.target.value }))} placeholder="Notes (optional)" className="max-w-xs" />
        <Button variant="outline" onClick={printEstimate} disabled={!companyReady}><PrinterIcon className="size-4" /> Print estimate</Button>
        <Button onClick={save} disabled={saving || !companyReady}>{saving ? <Spinner className="border-white/40 border-t-white" /> : 'Save draft'}</Button>
      </div>
    </div>
  );
}
