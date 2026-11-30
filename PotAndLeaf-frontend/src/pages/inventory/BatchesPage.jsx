import PackNote from '../../components/PackNote';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExclamationTriangleIcon, MagnifyingGlassIcon, PrinterIcon, QrCodeIcon } from '@heroicons/react/24/outline';
import { useToast } from '../../lib/toast';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../lib/format';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import LocationFilter, { useLocationFilter } from '../../components/LocationFilter';
import { Badge, Button, Card, Spinner, PageHeader } from '../../components/ui';
import { Barcode, printBarcodeLabel } from '../../components/Barcode';
import { printBarcodeSheet } from '../../lib/barcodeSheet';
import Pagination from '../../components/Pagination';
import usePaged from '../../hooks/usePaged';

function SafeBarcode({ value, height = 40 }) {
  if (!value) {
    return <span className="text-xs text-muted">No barcode</span>;
  }
  try {
    return <Barcode value={String(value)} height={height} />;
  } catch {
    return <span className="font-mono text-xs text-muted">{String(value)}</span>;
  }
}

export default function BatchesPage() {
  const { activeCompany, can, isSuperAdmin } = useAuth();
  // Each batch keeps what one piece cost when it came in; shown to people allowed to see cost.
  const showCost = isSuperAdmin || can('products.view_cost') || can('*');
  const { companyParams, Filter } = useCompanyFilter();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [filter, setFilter] = useState(searchParams.get('q') ?? '');
  const loc = useLocationFilter();
  const [batchNo, setBatchNo] = useState('');
  const [barcode, setBarcode] = useState('');
  const [status, setStatus] = useState('in_stock');

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['inventory-batches', activeCompany?.id, companyParams, loc.locationId, batchNo, barcode, status],
    queryFn: () => api.get('/inventory/batches', { params: { ...companyParams, ...loc.params, batch_no: batchNo || undefined, barcode: barcode || undefined, status } }).then((r) => r.data.data),
    enabled: Boolean(activeCompany),
  });

  const genM = useMutation({
    mutationFn: () => api.post('/batches/generate-opening'),
    onSuccess: (res) => {
      toast.success(res.data?.message || 'Opening barcodes generated.');
      queryClient.invalidateQueries({ queryKey: ['inventory-batches'] });
    },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not generate barcodes.'),
  });

  const batches = (data?.batches ?? []).filter((b) => {
    const q = filter.trim().toLowerCase();
    if (!q) return true;
    return [b.product, b.sku, b.barcode, b.batch_no, b.source].some((v) => String(v ?? '').toLowerCase().includes(q));
  });
  const untracked = data?.untracked ?? [];
  const { pageRows, meta, setPage } = usePaged(batches, 25, `${filter}|${batchNo}|${barcode}|${status}|${loc.locationId}|${JSON.stringify(companyParams)}`);

  function printAll() {
    const labels = [];
    batches.forEach((b) => {
      if (!b.barcode) return;
      const copies = Math.min(Math.max(Math.round(Number(b.remaining_qty) || 1), 1), 200);
      for (let i = 0; i < copies; i++) labels.push({ name: b.product, barcode: b.barcode });
    });
    if (labels.length) printBarcodeSheet(labels);
  }

  if (!activeCompany) {
    return (
      <div className="p-4 sm:p-6">
        <Card className="p-10 text-center text-sm text-muted">Select a company to view batches.</Card>
      </div>
    );
  }

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <PageHeader
        icon={QrCodeIcon}
        title="Batches & barcodes"
        subtitle="Each purchase lot in stock with its own barcode, so you can see what is left from each."
        actions={
          <Button variant="outline" size="sm" onClick={printAll} disabled={batches.length === 0}>
            <PrinterIcon className="size-4" /> Print all
          </Button>
        }
      />

      {isError && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-danger/30 bg-danger-soft p-4">
          <div className="flex items-start gap-2 text-sm text-danger">
            <ExclamationTriangleIcon className="mt-0.5 size-5 shrink-0" />
            <span>{error?.response?.data?.message ?? 'Could not load batches. Please try again.'}</span>
          </div>
          <Button variant="outline" size="sm" onClick={() => refetch()}>Retry</Button>
        </Card>
      )}

      {!isError && untracked.length > 0 && (
        <Card className="flex flex-wrap items-center justify-between gap-3 border-amber-300/50 bg-amber-50 p-4">
          <div className="text-sm text-amber-800">
            {untracked.length} product{untracked.length === 1 ? '' : 's'} hold stock with no batch barcode yet
            (pre-existing stock). Generate a one-time opening barcode so it can be scanned.
          </div>
          <Button size="sm" onClick={() => genM.mutate()} disabled={genM.isPending}>
            {genM.isPending ? <Spinner className="border-white/40 border-t-white" /> : <><QrCodeIcon className="size-4" /> Generate opening barcodes</>}
          </Button>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Filter />
        <LocationFilter value={loc.locationId} onChange={loc.setLocationId} companyParams={companyParams} />
        <input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} placeholder="Batch no." className="h-10 w-36 rounded-xl border border-line bg-surface px-3 text-sm" />
        <input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="Barcode" className="h-10 w-36 rounded-xl border border-line bg-surface px-3 text-sm" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="h-10 rounded-xl border border-line bg-surface px-3 text-sm">
          <option value="in_stock">In stock</option>
          <option value="depleted">Depleted</option>
          <option value="all">All statuses</option>
        </select>
      </div>

      <div className="relative">
        <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter by product, SKU, barcode, batch, source…"
          className="h-10 w-full rounded-xl border border-line bg-surface pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25"
        />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
      ) : isError ? null : batches.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted">No batches in stock.</Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-faint">
                  <th className="microlabel px-4 py-2 font-semibold">Company</th>
                  <th className="microlabel px-4 py-2 font-semibold">Product</th>
                  <th className="microlabel px-4 py-2 font-semibold">Batch</th>
                  <th className="microlabel px-4 py-2 font-semibold">Source</th>
                  <th className="microlabel px-4 py-2 text-right font-semibold" title="How many from this batch are still in stock">Left in batch</th>
                  {showCost && <th className="microlabel px-4 py-2 text-right font-semibold" title="What one piece of this batch cost (purchase price + freight share)">Cost / pc</th>}
                  <th className="microlabel px-4 py-2 font-semibold">Barcode</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {pageRows.map((b) => (
                  <tr key={b.id ?? `${b.batch_no}-${b.barcode}`} className="border-b border-line/60 last:border-0">
                    <td className="px-4 py-2.5 text-muted">{b.company_name || '—'}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-ink">{b.product ?? 'Unknown product'}</div>
                      <div className="microlabel text-faint">{b.sku ?? '—'}</div>
                      {b.source_product && (
                        <div className="mt-0.5 text-xs text-muted">From bulk: {b.source_product}</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-muted">{b.batch_no ?? '—'}</td>
                    <td className="px-4 py-2.5"><Badge tone="default">{b.source ?? '—'}</Badge></td>
                    <td className="tnum px-4 py-2.5 text-right font-medium">
                      {b.remaining_qty ?? 0}
                      <PackNote qty={Number(b.remaining_qty) || 0} item={b} className="text-right" />
                      {Number(b.qty) > Number(b.remaining_qty ?? 0) + 0.001 && (
                        <div className="text-xs font-normal text-muted">
                          of {b.qty} received · {Math.round((Number(b.qty) - Number(b.remaining_qty ?? 0)) * 1000) / 1000} gone out
                        </div>
                      )}
                    </td>
                    {showCost && <td className="tnum px-4 py-2.5 text-right text-muted">{Number(b.cost_price) > 0 ? formatCurrency(b.cost_price) : '—'}</td>}
                    <td className="px-4 py-2.5"><div className="w-40"><SafeBarcode value={b.barcode} height={40} /></div></td>
                    <td className="px-4 py-2.5 text-right">
                      {b.barcode && (
                        <Button variant="ghost" size="sm" onClick={() => printBarcodeLabel({ barcode: b.barcode, name: b.product })}>
                          <PrinterIcon className="size-4" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-line px-3"><Pagination meta={meta} onPage={setPage} /></div>
        </Card>
      )}
    </div>
  );
}
