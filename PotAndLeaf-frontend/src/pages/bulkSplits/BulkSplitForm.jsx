import BranchField from '../../components/BranchField';
import { useMemo, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { FormCompanyField, useFormCompany } from '../../components/FormCompanyField';
import useSubmitLock from '../../hooks/useSubmitLock';
import { useToast } from '../../lib/toast';
import { Button, Card, Field, Input, Spinner, Select } from '../../components/ui';
import { formatCurrency, todayISO as today } from '../../lib/format';
import { useConfirm } from '../../lib/confirm';
import { addPackRow as addRow, blankPackRow, defaultPackUnitId, fillRest as fillRestLines, fitsLeft, packBlockReason, packLabel, packTotals } from '../../lib/packSplit';
import { allocateSplit, buildSplitLines, splitByNumSplits, splitByQtyPerSplit } from '../../lib/bulkSplitCalc';

const numInput = 'h-9 w-full rounded-xl border border-line bg-surface px-2 text-right text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-leaf/25';
const selectCls = 'h-9 w-full rounded-xl border border-line bg-surface px-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25';

export default function BulkSplitForm() {
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const confirm = useConfirm();
  const { formCompanyId, setFormCompanyId, targetCompanyId, companyRequest } = useFormCompany();

  const [sourceId, setSourceId] = useState(location.state?.sourceProductId ?? '');
  const [batchId, setBatchId] = useState('');
  const [availableQty, setAvailableQty] = useState(
    location.state?.sourceQty != null ? String(location.state.sourceQty) : '',
  );
  const [splitDate, setSplitDate] = useState(today());
  const [notes, setNotes] = useState('');
  const [locationId, setLocationId] = useState('');
  const [splitMethod, setSplitMethod] = useState('qty_per_split');
  const [splitParam, setSplitParam] = useState('');
  const [lines, setLines] = useState([]);
  const [margins, setMargins] = useState({ mrp: '50', retail: '40', wholesale: '25', dealer: '15' });
  const markup = margins.retail;
  const [extraPack, setExtraPack] = useState({ size: '', unit: '' });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const { submit, release, locked } = useSubmitLock(saving);

  const { data, isLoading, isError, error: loadError } = useQuery({
    queryKey: ['bulk-split-form-data', targetCompanyId],
    enabled: Boolean(targetCompanyId),
    queryFn: () => api.get('/bulk-splits/form-data', companyRequest()).then((r) => r.data.data),
  });

  const products = data?.products ?? [];
  const source = products.find((p) => String(p.id) === String(sourceId));
  const batches = source?.batches ?? [];
  const batch = batches.find((b) => String(b.id) === String(batchId));
  const availableNum = Number(availableQty) || 0;
  const maxStock = batch ? Number(batch.remaining_qty) || 0 : 0;
  const unitCost = batch ? Number(batch.cost_price) || 0 : 0;
  // pack mode: an empty box means 0 packs (not "everything"), so nothing is opened by accident
  const stockCap = source ? Math.min(splitMethod === 'pack' ? availableNum : (availableNum || maxStock), maxStock) : availableNum;
  const availableExceedsStock = source && availableNum > maxStock;

  const packMode = splitMethod === 'pack';
  // this lot's own pack content (set on the purchase line) wins over the product's default
  const lotHasPack = Number(batch?.pack_size) > 0;
  const sourceHasPack = lotHasPack || Number(source?.pack_size) > 0;
  const packSize = lotHasPack ? Number(batch.pack_size) : sourceHasPack ? Number(source.pack_size) : Number(extraPack.size) || 0;
  const packUnit = lotHasPack ? (batch.pack_unit || '') : sourceHasPack ? (source.pack_unit || '') : extraPack.unit;
  const { content: packContent, made: packMade, left: packLeft } = packTotals(lines, stockCap, packSize);

  const totalSplitQty = packMode ? stockCap : lines.reduce((sum, l) => sum + (Number(l.qty) || 0), 0);
  const remainingQty = packMode ? packLeft : round3(stockCap - totalSplitQty);
  const splitQtyExceeded = !packMode && stockCap > 0 && totalSplitQty > stockCap;
  const splitQtyInvalid = lines.some((l) => (Number(l.qty) || 0) <= 0);
  const totalCost = stockCap > 0 && batch ? (packMode ? stockCap : lines.reduce((s, l) => s + (Number(l.qty) || 0), 0)) * unitCost : 0;

  const allocated = useMemo(
    () => allocateSplit(totalCost, lines.map((l) => ({ qty: l.qty, weight: packMode ? l.size : l.weight }))),
    [totalCost, lines, packMode],
  );

  const units = data?.units ?? [];
  const suggestedRetail = (unitCost) => {
    const m = Number(markup) || 0;
    return Math.round(unitCost * (1 + m / 100) * 100) / 100;
  };
  const TIERS = [
    { key: 'mrp', label: 'MRP' },
    { key: 'retail', label: 'Retail', field: 'retail_price' },
    { key: 'wholesale', label: 'Wholesale', field: 'wholesale_price' },
    { key: 'dealer', label: 'Dealer', field: 'dealer_price' },
  ];
  const fieldOf = (t) => t.field ?? 'mrp';
  /** price shown in a row: what was typed, otherwise cost + the margin % set above */
  const tierPrice = (line, t, unitCost) => {
    const typed = line[fieldOf(t)];
    if (typed !== undefined && typed !== '') return typed;
    return Math.round(unitCost * (1 + (Number(margins[t.key]) || 0) / 100) * 100) / 100;
  };
  // A packet row keeps the unit it was created with; changing the pack unit later only affects new rows.
  const newRowUnitId = defaultPackUnitId(units, packUnit, source?.unit_id);
  const rowUnitId = (line) => (line.unit_id !== undefined && line.unit_id !== '' ? line.unit_id : (packMode ? newRowUnitId : source?.unit_id) ?? '');
  const rowLabel = (line) => (packMode ? packLabel(line.size, packUnit) : line.split_label);

  const err = (k) => errors[k]?.[0];
  const setLine = (i, patch) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  function round3(n) {
    return Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
  }

  function applySourceStock() {
    if (batch) setAvailableQty(String(batch.remaining_qty));
  }

  function fmtSize(n) {
    return String(round3(n));
  }

  function addPackRow(size, qty = 1) {
    // never add past the pack content — nothing more can be split once it is all in packets
    if (!fitsLeft(size, packTotals(lines, stockCap, packSize).left, qty)) {
      toast.error('That is more than what is left to split.');
      return;
    }
    setLines((prev) => addRow(prev, size, newRowUnitId, qty));
  }

  /** Put whatever is still unsplit into packets so nothing is left over. */
  function fillRest() {
    setLines((prev) => fillRestLines(prev, packTotals(prev, stockCap, packSize).left, newRowUnitId));
  }

  function generateSplits() {
    const param = Number(splitParam);
    if (!stockCap || param <= 0) {
      toast.error('Enter a valid available quantity and split parameter.');
      return;
    }
    let quantities = [];
    if (splitMethod === 'qty_per_split') {
      quantities = splitByQtyPerSplit(stockCap, param);
    } else if (splitMethod === 'num_splits') {
      quantities = splitByNumSplits(stockCap, Math.floor(param));
    }
    if (!quantities.length) {
      toast.error('Could not generate splits — check your inputs.');
      return;
    }
    setLines(buildSplitLines(quantities));
    setErrors({});
  }

  function validateClient() {
    const clientErrors = {};
    if (!sourceId) clientErrors.source_product_id = ['Select a bulk product.'];
    if (!batchId) clientErrors.source_batch_id = ['Select the batch to split.'];
    if (stockCap <= 0) clientErrors.source_qty = ['Available quantity must be greater than zero.'];
    if (availableExceedsStock) {
      clientErrors.source_qty = [`Available quantity cannot exceed stock on hand (${maxStock}).`];
    }
    if (packMode) {
      if (!packSize) clientErrors.pack_size = ['Enter how much one pack holds (for example 50).'];
      else if (!packUnit) clientErrors.pack_size = ['Choose the unit (kg, litre…).'];
      if (lines.some((l) => (Number(l.size) || 0) <= 0)) clientErrors.items = ['Every packet needs a size.'];
      else if (Math.abs(packLeft) > 0.0015) {
        clientErrors.items = [`Packets add up to ${packMade} ${packUnit} but ${packContent} ${packUnit} is being opened. Split all of it — nothing is left over.`];
      }
    }
    if (lines.length === 0) clientErrors.items = ['Generate or add at least one split row.'];
    if (splitQtyInvalid) clientErrors.items = ['Each split quantity must be greater than zero.'];
    if (splitQtyExceeded) {
      clientErrors.items = ['Total split quantity cannot exceed the available bulk quantity.'];
    }
    return clientErrors;
  }

  function buildPayload(confirmImmediately) {
    return {
      source_product_id: sourceId,
      source_batch_id: batchId,
      source_qty: stockCap,
      split_date: splitDate,
      ...(locationId ? { location_id: locationId } : {}),
      notes: notes || null,
      markup_percent: Number(markup) || 40,
      split_mode: splitMethod,
      ...(packMode && !sourceHasPack ? { pack_size: packSize, pack_unit: packUnit || null } : {}),
      split_param: splitParam !== '' ? Number(splitParam) : null,
      auto_create_products: true,
      confirm_immediately: confirmImmediately,
      items: lines.map((l, i) => {
        const a = allocated[i] ?? {};
        return {
          split_label: rowLabel(l),
          qty: Number(l.qty) || 0,
          weight: Number(l.weight) || 1,
          ...(packMode ? { size: Number(l.size) || 0 } : {}),
          retail_price: Number(tierPrice(l, TIERS[1], a.unit_cost ?? 0)),
          mrp: Number(tierPrice(l, TIERS[0], a.unit_cost ?? 0)),
          wholesale_price: Number(tierPrice(l, TIERS[2], a.unit_cost ?? 0)),
          dealer_price: Number(tierPrice(l, TIERS[3], a.unit_cost ?? 0)),
          unit_id: rowUnitId(l) || null,
        };
      }),
    };
  }

  async function saveDraft() {
    const clientErrors = validateClient();
    if (Object.keys(clientErrors).length) {
      setErrors(clientErrors);
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      const res = await api.post('/bulk-splits', buildPayload(false), companyRequest());
      toast.success('Split saved as draft.');
      navigate(`/bulk-splits/${res.data.data.id}`);
    } catch (e) {
      setErrors(e.response?.data?.errors ?? { _: [e.response?.data?.message ?? 'Could not save split.'] });
      toast.error(e.response?.data?.message ?? 'Could not save split.');
    } finally {
      setSaving(false);
      release();
    }
  }

  async function confirmSplit() {
    const clientErrors = validateClient();
    if (Object.keys(clientErrors).length) {
      setErrors(clientErrors);
      return;
    }
    setErrors({});
    // Issue 25: check the prices before stock moves and products are created.
    const rows = buildPayload(true).items.map((it, i) => ({ ...it, unit_cost: allocated[i]?.unit_cost ?? 0 }));
    const costTotal = rows.reduce((t, r) => t + r.qty * r.unit_cost, 0);
    const ok = await confirm({
      title: 'Check prices before confirming',
      wide: true,
      tone: 'primary',
      confirmLabel: 'Confirm split',
      cancelLabel: 'Go back',
      message: (
        <>
          <table className="mt-2 w-full text-xs">
            <thead><tr className="text-left text-faint"><th className="py-1">Item</th><th className="py-1 text-right">Qty</th><th className="py-1 text-right">Cost each</th><th className="py-1 text-right">Selling price</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className={'border-t border-line/60 ' + (r.retail_price < r.unit_cost ? 'text-danger' : 'text-ink')}>
                  <td className="py-1">{r.split_label || `Row ${i + 1}`}</td>
                  <td className="tnum py-1 text-right">{r.qty}</td>
                  <td className="tnum py-1 text-right">{formatCurrency(r.unit_cost)}</td>
                  <td className="tnum py-1 text-right font-medium">{formatCurrency(r.retail_price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs">Total cost {formatCurrency(costTotal)} (same as the bulk stock used; cost each is rounded on screen). Red rows sell below cost.</p>
        </>
      ),
    });
    if (!ok) { release(); return; }
    setSaving(true);
    try {
      const res = await api.post('/bulk-splits', buildPayload(true), companyRequest());
      toast.success('Split confirmed — products created and stock updated.');
      navigate(`/bulk-splits/${res.data.data.id}`);
    } catch (e) {
      setErrors(e.response?.data?.errors ?? { _: [e.response?.data?.message ?? 'Could not confirm split.'] });
      toast.error(e.response?.data?.message ?? 'Could not confirm split.');
    } finally {
      setSaving(false);
      release();
    }
  }

  if (isLoading) {
    return <div className="flex h-full items-center justify-center"><Spinner className="size-6" /></div>;
  }

  const blockReason = packMode
    ? packBlockReason({ sourceId, batchId, packsOpened: stockCap, packSize, packUnit, lines, left: packLeft })
    : (!sourceId ? 'Choose the bulk product.' : !batchId ? 'Choose the batch.' : stockCap <= 0 ? 'Enter the quantity to split.' : availableExceedsStock ? `Quantity is more than stock on hand (${maxStock}).` : lines.length === 0 ? 'Generate the splits or add a row.' : splitQtyInvalid ? 'Every split needs a quantity above zero.' : splitQtyExceeded ? 'Split quantities are more than the quantity available.' : '');
  const qtyValid = blockReason === '' && (!packMode || Math.abs(packLeft) <= 0.0015) && !splitQtyExceeded && !splitQtyInvalid && !availableExceedsStock && lines.length > 0 && stockCap > 0;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Bulk product split</h1>
          <p className="text-sm text-muted">
            Divide bulk stock into separate products — each split gets its own SKU, barcode, and inventory.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => navigate('/bulk-splits')}>
          <ArrowLeftIcon className="size-4" /> Back
        </Button>
      </div>

      {isError && (
        <div className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
          Could not load the products and batches: {loadError?.response?.data?.message ?? loadError?.message ?? 'server error'}
          <span className="mt-1 block text-xs">If the app was just updated, run <code>php artisan migrate</code> on the server and reload.</span>
        </div>
      )}

      {errors._ && (
        <div className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">{errors._[0]}</div>
      )}

      <Card className="p-5">
        <FormCompanyField value={formCompanyId} onChange={(id) => { setFormCompanyId(id); setSourceId(''); setLines([]); }} className="mb-4" />
        <h2 className="mb-3 text-sm font-semibold text-ink">Source product</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Bulk product" required error={err('source_product_id')}>
            <Select
              value={sourceId}
              onChange={(e) => {
                setSourceId(e.target.value);
                setExtraPack({ size: '', unit: '' });
                if (splitMethod === 'pack') setSplitMethod('qty_per_split');
                setBatchId('');
                setAvailableQty('');
                setLines([]);
              }}
              className={selectCls}
            >
              <option value="">Select bulk product…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · stock {p.current_stock}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Batch" required error={err('source_batch_id')}>
            <Select value={batchId} onChange={(e) => {
              const id = e.target.value;
              setBatchId(id);
              setLines([]); // a different lot can have a different pack content
              const chosen = batches.find((b) => String(b.id) === String(id));
              if (chosen) setAvailableQty(String(chosen.remaining_qty));
            }} className={selectCls}>
              <option value="">Select batch…</option>
              {batches.map((b) => (
                <option key={b.id} value={b.id}>{b.batch_no} · {b.barcode || 'no barcode'} · avail {b.remaining_qty} · cost {b.cost_price}{Number(b.pack_size) > 0 ? ` · ${b.pack_size} ${b.pack_unit || ''}/pack` : ''}</option>
              ))}
            </Select>
          </Field>
          <Field label={packMode ? 'Packs to open' : 'Available quantity'} required error={err('source_qty')}>
            <div className="flex gap-2">
              <Input
                type="number"
                step="0.001"
                min="0"
                max={source ? maxStock : undefined}
                value={availableQty}
                onChange={(e) => setAvailableQty(e.target.value)}
              />
              {source && (
                <Button type="button" variant="outline" size="sm" onClick={applySourceStock}>Max</Button>
              )}
            </div>
          </Field>
          <BranchField companyId={targetCompanyId} value={locationId} onChange={setLocationId} hint="The bulk stock is taken from this branch and the split products are added here." />
          <Field label="Split date" required>
            <Input type="date" value={splitDate} onChange={(e) => setSplitDate(e.target.value)} />
          </Field>
        </div>
        {source && (
          <p className="mt-3 text-xs text-muted">
            Unit cost {formatCurrency(source.cost_price)} · stock on hand {maxStock}
            {packSize > 0 && <strong className="ml-2 text-ink">· each pack holds {fmtSize(packSize)} {packUnit}, so batch stock = {fmtSize(maxStock * packSize)} {packUnit} in total</strong>}
            {availableExceedsStock && (
              <span className="ml-2 text-danger">— exceeds stock on hand</span>
            )}
          </p>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="mb-3 text-sm font-semibold text-ink">Split method</h2>
        <div className="flex flex-wrap gap-4">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="radio" name="splitMethod" checked={splitMethod === 'qty_per_split'} onChange={() => setSplitMethod('qty_per_split')} />
            Quantity per split
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="radio" name="splitMethod" checked={splitMethod === 'num_splits'} onChange={() => setSplitMethod('num_splits')} />
            Number of splits
          </label>
          {sourceId && (
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="radio" name="splitMethod" checked={packMode} onChange={() => { setSplitMethod('pack'); setLines([]); if (batch) setAvailableQty('1'); }} />
              Split by weight / pack contents{sourceHasPack ? ` (${fmtSize(packSize)} ${packUnit} per pack)` : ''}
            </label>
          )}
        </div>
        {packMode && !sourceHasPack && (
          <div className="mt-4 rounded-xl border border-line p-3">
            <p className="text-sm font-medium text-ink">How much does one {source?.unit || 'pack'} hold?</p>
            <p className="text-xs text-muted">For example one bag holds 50 kg. It is saved on the product, so you only enter it once.</p>
            <div className="mt-2 grid max-w-md grid-cols-2 gap-3">
              <Field label="Weight / content per pack" required error={err('pack_size')}>
                <Input type="number" step="0.001" min="0" value={extraPack.size} onChange={(e) => { setExtraPack((x) => ({ ...x, size: e.target.value })); setLines([]); }} placeholder="50" />
              </Field>
              <Field label="Measured in" required>
                <Select value={extraPack.unit} onChange={(e) => setExtraPack((x) => ({ ...x, unit: e.target.value }))} className={selectCls}>
                  <option value="">Select unit…</option>
                  {units.map((u) => <option key={u.id} value={u.short_name || u.name}>{u.name}{u.short_name ? ` (${u.short_name})` : ''}</option>)}
                </Select>
              </Field>
            </div>
          </div>
        )}
        {packMode && packSize > 0 && (
          <div className="mt-4 space-y-3">
            <div className="rounded-xl bg-leaf/5 px-4 py-3 text-sm text-ink">
              Opening <strong>{stockCap || 0}</strong> pack(s) = <strong>{packContent} {packUnit}</strong> to divide into packets.
              Everything must be split — nothing is left over.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted">Quick add:</span>
              {[0.25, 0.5, 1, 2, 5, 10].filter((s) => s <= packContent).map((s) => (
                <Button key={s} type="button" variant="outline" size="sm" disabled={!(packContent > 0) || !fitsLeft(s, packLeft)} onClick={() => addPackRow(s, 1)}>{s} {packUnit}</Button>
              ))}
              <Button type="button" variant="outline" size="sm" disabled={!(packContent > 0) || packLeft <= 0.0005} onClick={() => setLines((prev) => [...prev, blankPackRow(newRowUnitId)])}>+ Custom size</Button>
              <Button type="button" size="sm" onClick={fillRest} disabled={!(packContent > 0) || packLeft <= 0}>Fill the rest ({Math.max(0, packLeft)} {packUnit})</Button>
              {!(packContent > 0) && <span className="text-xs text-amber-600">Enter “Packs to open” above first.</span>}
              {packContent > 0 && packLeft <= 0.0005 && packLeft >= -0.0005 && <span className="text-xs text-leaf">All of it is split — nothing left to add.</span>}
              <span className="text-xs text-muted">Tapping the same size again adds one more packet to that row.</span>
            </div>
          </div>
        )}
        <div className={'mt-4 flex flex-wrap items-end gap-3 ' + (packMode ? 'hidden' : '')}>
          <Field
            label={splitMethod === 'qty_per_split' ? 'Quantity per split' : 'Number of splits'}
            className="min-w-[160px]"
          >
            <Input
              type="number"
              step={splitMethod === 'num_splits' ? '1' : '0.001'}
              min="0"
              value={splitParam}
              onChange={(e) => setSplitParam(e.target.value)}
              placeholder={splitMethod === 'qty_per_split' ? 'e.g. 10' : 'e.g. 4'}
            />
          </Field>
          <Button type="button" variant="outline" size="sm" onClick={generateSplits} disabled={!sourceId || stockCap <= 0}>
            Generate splits
          </Button>
        </div>
        <div className="mt-4 border-t border-line pt-4">
          <p className="text-sm font-medium text-ink">Selling prices <span className="font-normal text-muted">— margin on each packet's cost; you can still change any price in the rows below</span></p>
          <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
            {TIERS.map((t) => (
              <label key={t.key} className="flex items-center gap-2">
                <span className="text-muted">{t.label}</span>
                <input type="number" value={margins[t.key]} onChange={(e) => { const v = e.target.value; setMargins((m) => ({ ...m, [t.key]: v })); }} className="tnum h-8 w-16 rounded-lg border border-line bg-surface px-2 text-right text-sm" />
                <span className="text-muted">%</span>
              </label>
            ))}
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-line bg-paper/60 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span className="font-medium text-ink">Split rows</span>
            <div className="flex flex-wrap gap-4 tabular-nums">
              {packMode ? (
                <span><span className="text-muted">Pack content:</span> <strong>{packContent || '—'} {packUnit}</strong></span>
              ) : (
              <span><span className="text-muted">Available:</span> <strong>{stockCap || '—'}</strong></span>
              )}
              <span className={splitQtyExceeded ? 'text-danger' : ''}>
                <span className="text-muted">Allocated:</span> <strong>{packMode ? `${packMade} ${packUnit}` : totalSplitQty}</strong>
              </span>
              <span className={remainingQty < 0 ? 'text-danger' : remainingQty > 0 ? 'text-amber-600' : 'text-leaf'}>
                <span className="text-muted">Left over:</span> <strong>{remainingQty}{packMode ? ` ${packUnit}` : ''}</strong>
              </span>
            </div>
          </div>
          {err('items') && <p className="mt-1 text-xs text-danger">{err('items')}</p>}
        </div>
        {lines.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted">
            {packMode ? 'Add the packet sizes above (for example 1 kg), then set how many packets of each.' : 'Choose a split method and click Generate splits, or add rows manually.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1000px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-faint">
                  <th className="microlabel px-3 py-2 font-semibold">Split</th>
                  {packMode && <th className="microlabel px-3 py-2 text-right font-semibold">Packet size ({packUnit})</th>}
                  <th className="microlabel px-3 py-2 text-right font-semibold">{packMode ? 'No. of packets' : 'Quantity'}</th>
                  <th className="microlabel px-3 py-2 font-semibold">Unit</th>
                  <th className="microlabel px-3 py-2 text-right font-semibold">Cost share</th>
                  <th className="microlabel px-3 py-2 text-right font-semibold">Unit cost</th>
                  <th className="microlabel px-3 py-2 text-right font-semibold">MRP</th>
                  <th className="microlabel px-3 py-2 text-right font-semibold">Retail</th>
                  <th className="microlabel px-3 py-2 text-right font-semibold">Wholesale</th>
                  <th className="microlabel px-3 py-2 text-right font-semibold">Dealer</th>
                  <th className="microlabel px-3 py-2 text-left font-semibold">Preview name</th>
                  {packMode && <th className="px-3 py-2" />}
                </tr>
              </thead>
              <tbody>
                {lines.map((line, i) => {
                  const a = allocated[i] ?? {};
                  const previewName = source ? `${source.name} - ${rowLabel(line)}` : rowLabel(line);
                  return (
                    <tr key={i} className="border-b border-line/60 last:border-0">
                      <td className="px-3 py-2 font-medium">{rowLabel(line)}</td>
                      {packMode && (
                        <td className="px-3 py-2">
                          <input type="number" step="0.001" min="0" className={numInput} value={line.size ?? ''}
                            onChange={(e) => setLine(i, { size: e.target.value })} />
                        </td>
                      )}
                      <td className="px-3 py-2">
                        <input type="number" step="0.001" min="0" className={numInput} value={line.qty} onChange={(e) => setLine(i, { qty: e.target.value })} />
                      </td>
                      <td className="px-3 py-2">
                        <select className={selectCls + ' min-w-[84px]'} value={rowUnitId(line)} onChange={(e) => setLine(i, { unit_id: e.target.value })}>
                          <option value="">—</option>
                          {units.map((u) => <option key={u.id} value={u.id}>{u.short_name || u.name}</option>)}
                        </select>
                      </td>
                      <td className="tnum px-3 py-2 text-right text-muted">{formatCurrency(a.cost_alloc ?? 0)}</td>
                      <td className="tnum px-3 py-2 text-right font-medium">{formatCurrency(a.unit_cost ?? 0)}</td>
                      {TIERS.map((t) => (
                        <td key={t.key} className="px-3 py-2">
                          <input type="number" step="0.01" className={numInput + ' min-w-[84px]'} value={tierPrice(line, t, a.unit_cost ?? 0)} onChange={(e) => setLine(i, { [fieldOf(t)]: e.target.value })} />
                        </td>
                      ))}
                      <td className="px-3 py-2 text-xs text-muted">{previewName}</td>
                      {packMode && (
                        <td className="px-3 py-2 text-right">
                          <button type="button" className="text-xs text-danger" onClick={() => setLines((prev) => prev.filter((_, idx) => idx !== i))}>Remove</button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" className="max-w-md" />
        <div className="flex flex-col items-end gap-1">
        {blockReason && <p className="text-xs text-amber-600">{blockReason}</p>}
        <div className="flex gap-2">
          <Button variant="outline" disabled={locked || !qtyValid} onClick={() => submit(saveDraft)}>
            {saving ? <Spinner className="size-4" /> : 'Save draft'}
          </Button>
          <Button disabled={locked || !qtyValid} onClick={() => submit(confirmSplit)}>
            {saving ? <Spinner className="border-white/40 border-t-white" /> : 'Confirm split'}
          </Button>
        </div>
        </div>
      </div>
    </div>
  );
}
