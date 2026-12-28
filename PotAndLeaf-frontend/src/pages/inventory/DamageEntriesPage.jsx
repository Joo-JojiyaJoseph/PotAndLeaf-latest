import { useEffect, useState } from 'react';
import useDashboardBranch from '../../hooks/useDashboardBranch';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlusIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { FormCompanyField, useFormCompany } from '../../components/FormCompanyField';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import LocationFilter, { useLocationFilter } from '../../components/LocationFilter';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, Field, Input, Modal, Spinner, Select } from '../../components/ui';
import { ImageUpload } from '../../components/media';
import { formatDate, todayISO as today } from '../../lib/format';
import Pagination from '../../components/Pagination';

const selectCls = 'h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25';

function DamageFormModal({ open, onClose }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { formCompanyId, setFormCompanyId, targetCompanyId, companyRequest } = useFormCompany();
  const [form, setForm] = useState({
    location_id: '', product_id: '', product_batch_id: '', barcode: '', batch_no: '', qty: '', reason: '', notes: '', photo: null, entry_date: today(),
  });
  const [scanValue, setScanValue] = useState('');
  const [scanError, setScanError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [errors, setErrors] = useState({});

  const { data: formData } = useQuery({
    queryKey: ['damage-form-data', targetCompanyId],
    queryFn: () => api.get('/damage-entries/form-data', companyRequest()).then((r) => r.data.data),
    enabled: open && Boolean(targetCompanyId),
  });
  const dashboardLoc = useDashboardBranch(formData?.locations);

  async function resolveBarcode(code) {
    const trimmed = code.trim();
    if (!trimmed) return;
    setScanning(true);
    setScanError('');
    try {
      const b = (await api.get('/batches/scan', { params: { barcode: trimmed }, ...companyRequest() })).data.data;
      setForm((f) => ({
        ...f,
        product_id: b.product.id,
        product_batch_id: b.batch_id || '',
        barcode: b.barcode,
        batch_no: b.batch_no || '',
        qty: f.qty || '1',
      }));
      setScanValue('');
    } catch (err) {
      const match = (formData?.products ?? []).find(
        (p) => p.barcode && String(p.barcode).trim() === trimmed,
      );
      if (match) {
        setForm((f) => ({
          ...f,
          product_id: match.id,
          product_batch_id: '',
          barcode: match.barcode,
          batch_no: '',
          qty: f.qty || '1',
        }));
        setScanValue('');
        setScanError('');
      } else {
        setScanError(err.response?.data?.message || 'Barcode not found or out of stock.');
      }
    } finally {
      setScanning(false);
    }
  }

  useEffect(() => {
    if (!open) return undefined;
    const code = scanValue.trim();
    if (code.length < 3) return undefined;
    const t = setTimeout(() => resolveBarcode(code), 450);
    return () => clearTimeout(t);
  }, [scanValue, open, formData?.products]);

  const saveM = useMutation({
    mutationFn: () => api.post('/damage-entries', {
      product_id: form.product_id || null,
      location_id: form.location_id || dashboardLoc || undefined,
      product_batch_id: form.product_batch_id || null,
      qty: Number(form.qty) || 0,
      reason: form.reason === 'Other' ? (form.notes || 'Other') : form.reason,
      notes: form.notes || null,
      photo: form.photo || null,
      entry_date: form.entry_date,
    }, companyRequest()),
    onSuccess: () => {
      toast.success('Damage entry recorded — stock deducted.');
      queryClient.invalidateQueries({ queryKey: ['damage-entries'] });
      queryClient.invalidateQueries({ queryKey: ['inventory'] });
      handleClose();
    },
    onError: (err) => {
      setErrors(err.response?.data?.errors ?? {});
      toast.error(err.response?.data?.message ?? 'Could not save damage entry.');
    },
  });

  function handleClose() {
    setForm({ product_id: '', product_batch_id: '', barcode: '', batch_no: '', qty: '', reason: '', notes: '', photo: null, entry_date: today() });
    setScanValue('');
    setScanError('');
    setErrors({});
    onClose();
  }

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function handleScan(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    await resolveBarcode(scanValue);
  }
  const err = (k) => errors[k]?.[0];
  const product = (formData?.products ?? []).find((p) => String(p.id) === String(form.product_id));

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Record damage"
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={handleClose}>Cancel</Button>
          <Button size="sm" disabled={saveM.isPending} onClick={() => saveM.mutate()}>
            {saveM.isPending ? <Spinner className="border-white/40 border-t-white" /> : 'Save & deduct stock'}
          </Button>
        </>
      )}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormCompanyField value={formCompanyId} onChange={(id) => { setFormCompanyId(id); setForm((f) => ({ ...f, product_id: '', product_batch_id: '', barcode: '', batch_no: '' })); }} className="sm:col-span-2" />
        <div className="sm:col-span-2">
          <Field label="Scan batch or product barcode">
            <Input
              value={scanValue}
              onChange={(e) => { setScanValue(e.target.value); setScanError(''); }}
              onKeyDown={handleScan}
              onBlur={() => scanValue.trim() && resolveBarcode(scanValue)}
              placeholder="Scan or type barcode — product is selected automatically"
            />
            {scanning && <span className="mt-1 block text-xs text-muted">Looking up barcode…</span>}
            {form.barcode && !scanning && (
              <span className="mt-1 block text-xs text-muted">
                {form.batch_no ? `Batch ${form.batch_no} · ${form.barcode}` : `Product barcode · ${form.barcode}`}
              </span>
            )}
            {scanError && <span className="mt-1 block text-xs text-danger">{scanError}</span>}
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Product" required error={err('product_id')}>
            <Select value={form.product_id} onChange={set('product_id')} className={selectCls}>
              <option value="">Select product…</option>
              {(formData?.products ?? []).map((p) => (
                <option key={p.id} value={p.id}>{p.sku} — {p.name} (stock {p.current_stock})</option>
              ))}
            </Select>
            {product && <span className="mt-1 block text-xs text-muted">On hand: {product.current_stock}</span>}
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Batch" required error={err('product_batch_id')}>
            <Select value={form.product_batch_id} onChange={set('product_batch_id')} className={selectCls}>
              <option value="">Select batch…</option>
              {(formData?.batches ?? []).filter((b) => String(b.product_id) === String(form.product_id)).map((b) => (
                <option key={b.id} value={b.id}>{b.batch_no} · {b.barcode || 'no barcode'} · avail {b.remaining_qty} · cost {b.cost_price}</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Quantity" required error={err('qty')}>
          <Input type="number" step="0.001" min="0" value={form.qty} onChange={set('qty')} />
        </Field>
        {(formData?.locations?.length ?? 0) > 1 && !(dashboardLoc && (form.location_id || dashboardLoc) === dashboardLoc && !err('location_id')) && (
          <Field label="Stock was at" error={err('location_id')}>
            <Select value={form.location_id || dashboardLoc || String(formData?.my_location_id ?? formData?.locations?.find((l) => l.is_default)?.id ?? '')} onChange={set('location_id')} className={selectCls}>
              {formData.locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.type === 'godown' ? 'Godown' : 'Branch'})</option>)}
            </Select>
          </Field>
        )}
        <Field label="Reason" required error={err('reason')}>
          <Select value={form.reason} onChange={set('reason')} className={selectCls}>
            <option value="">Select reason…</option>
            {(formData?.reasons ?? []).map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </Field>
        <Field label="Date" required error={err('entry_date')}>
          <Input type="date" value={form.entry_date} onChange={set('entry_date')} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Notes" error={err('notes')}>
            <Input value={form.notes} onChange={set('notes')} placeholder="Optional details…" />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Photo (optional)" error={err('photo')}>
            <ImageUpload value={form.photo} onChange={(url) => setForm((f) => ({ ...f, photo: url }))} shape="square" hint="Optional evidence photo" />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

export default function DamageEntriesPage() {
  const { activeCompany, can } = useAuth();
  const { filterCompanyId, companyParams, companyHint, Filter } = useCompanyFilter();
  const loc = useLocationFilter();
  const [modal, setModal] = useState(false);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(25); // rows per page, chosen under the list
  const [movementFilter, setMovementFilter] = useState('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');

  useEffect(() => {
    setPage(1);
  }, [filterCompanyId, loc.locationId]);

  useEffect(() => {
    const t = setTimeout(() => { setPage(1); setDebounced(search.trim()); }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const listQ = useQuery({
    queryKey: ['damage-entries', activeCompany?.id, filterCompanyId, loc.locationId, page, debounced, perPage],
    queryFn: () => api.get('/damage-entries', { params: { ...companyParams, ...loc.params, per_page: perPage, page, search: debounced } }).then((r) => r.data),
    enabled: Boolean(activeCompany),
    keepPreviousData: true,
  });

  const ledgerQ = useQuery({
    queryKey: ['inventory', 'ledger', 'damage', activeCompany?.id, filterCompanyId, movementFilter],
    queryFn: () => api.get('/inventory/ledger', {
      params: { ...companyParams, reference_type: movementFilter || 'damage', per_page: 25 },
    }).then((r) => r.data),
    enabled: Boolean(activeCompany) && movementFilter === 'damage',
  });

  const rows = listQ.data?.data ?? [];
  const ledgerRows = ledgerQ.data?.data ?? [];

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Damage Entry</h1>
          <p className="text-sm text-muted">
            Record broken or dead items{companyHint}. They are taken out of stock and can be returned to the supplier.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Filter />
          {can('damage.create') && (
            <Button size="sm" onClick={() => setModal(true)}>
              <PlusIcon className="size-4" /> Record damage
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative max-w-md flex-1">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search product, entry no, reason…" className="pl-9" />
        </div>
        <LocationFilter value={loc.locationId} onChange={loc.setLocationId} companyParams={companyParams} />
        <Button
          size="sm"
          variant={movementFilter === '' ? 'primary' : 'outline'}
          onClick={() => setMovementFilter('')}
        >
          Entries
        </Button>
        <Button
          size="sm"
          variant={movementFilter === 'damage' ? 'primary' : 'outline'}
          onClick={() => setMovementFilter('damage')}
        >
          Ledger (Damage)
        </Button>
      </div>

      {movementFilter === 'damage' ? (
        <Card className="overflow-hidden">
          {ledgerQ.isLoading ? (
            <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
          ) : ledgerRows.length === 0 ? (
            <div className="px-4 py-16 text-center text-sm text-muted">No damage ledger movements yet.</div>
          ) : (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-faint">
                  <th className="microlabel px-4 py-2.5 font-semibold">Date</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Product</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Type</th>
                  <th className="microlabel px-4 py-2.5 text-right font-semibold">Qty out</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Note</th>
                </tr>
              </thead>
              <tbody>
                {ledgerRows.map((e) => (
                  <tr key={e.id} className="border-b border-line/60 last:border-0">
                    <td className="px-4 py-2.5 font-mono text-xs text-muted">{formatDate(e.occurred_at)}</td>
                    <td className="px-4 py-2.5">{e.product?.name ?? '—'}</td>
                    <td className="px-4 py-2.5"><Badge tone="blocked">{e.reference_type}</Badge></td>
                    <td className="tnum px-4 py-2.5 text-right text-danger">{e.qty}</td>
                    <td className="px-4 py-2.5 text-xs text-muted">{e.note}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          {listQ.isLoading ? (
            <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
          ) : rows.length === 0 ? (
            <div className="px-4 py-16 text-center text-sm text-muted">No damage entries yet.</div>
          ) : (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-faint">
                  <th className="microlabel px-4 py-2.5 font-semibold">Entry</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Date</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Product</th>
                  <th className="microlabel px-4 py-2.5 text-right font-semibold">Qty</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Reason</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-b border-line/60 last:border-0">
                    <td className="tnum px-4 py-2.5 text-xs">{e.entry_no}</td>
                    <td className="px-4 py-2.5">{formatDate(e.entry_date)}</td>
                    <td className="px-4 py-2.5 font-medium">{e.product?.name}</td>
                    <td className="tnum px-4 py-2.5 text-right text-danger">{e.qty}</td>
                    <td className="px-4 py-2.5 text-sm">{e.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          {!listQ.isLoading && rows.length > 0 && (
            <div className="border-t border-line px-3">
              <Pagination meta={listQ.data?.meta} onPage={setPage} onPerPage={(n) => { setPerPage(n); setPage(1); }} />
            </div>
          )}
        </Card>
      )}

      <DamageFormModal open={modal} onClose={() => setModal(false)} />
    </div>
  );
}
