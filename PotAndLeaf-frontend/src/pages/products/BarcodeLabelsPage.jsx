import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftIcon, PrinterIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Button, Card, Spinner, Select } from '../../components/ui';
import { formatCurrency } from '../../lib/format';
import { printBarcodeSheet, expandLabels } from '../../lib/barcodeSheet';
import PagedTable from '../../components/PagedTable';
import useCompanyFilter from '../../hooks/useCompanyFilter';

const numInput = 'h-8 w-20 rounded-[8px] border border-line bg-surface px-2 text-right text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-leaf/30';

export default function BarcodeLabelsPage() {
  const navigate = useNavigate();
  const { activeCompany } = useAuth();
  // Super admins pick the company here (same choice as on Products, kept for the session).
  const { companyParams, viewingCompany, isSuperAdmin, Filter } = useCompanyFilter();
  const [copies, setCopies] = useState({});
  const [columns, setColumns] = useState(4);
  const [showAll, setShowAll] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['products-for-labels', activeCompany?.id, companyParams],
    // The server returns at most 100 products a page, so read every page.
    queryFn: async () => {
      const params = { per_page: 100, company_id: activeCompany?.id, ...companyParams };
      const first = (await api.get('/products', { params })).data;
      const all = [...(first?.data ?? [])];
      const last = Number(first?.meta?.last_page ?? 1);
      for (let page = 2; page <= last; page += 1) {
        all.push(...((await api.get('/products', { params: { ...params, page } })).data?.data ?? []));
      }
      return { data: all };
    },
    enabled: Boolean(activeCompany),
  });
  const { data: batchData } = useQuery({
    queryKey: ['inventory-batches', activeCompany?.id, 'labels', companyParams],
    queryFn: () => api.get('/inventory/batches', { params: { status: 'all', company_id: activeCompany?.id, ...companyParams } }).then((r) => r.data.data),
    enabled: Boolean(activeCompany),
  });
  const products = data?.data ?? [];

  // Issue 21: purchases, splits and opening stock put the barcode on the
  // batch, so list one row per batch barcode still in stock. A product's own
  // barcode (set on the product form) gets its own row too.
  const rows = useMemo(() => {
    const batchesByProduct = {};
    (batchData?.batches ?? []).forEach((b) => {
      if (!b.product_id || !b.barcode || Number(b.remaining_qty || 0) <= 0) return;
      (batchesByProduct[b.product_id] ??= []).push(b);
    });
    const out = [];
    products.forEach((p) => {
      const base = {
        name: p.name, sku: p.sku, price: p.retail_price || p.mrp || 0,
        poolRole: p.pool_role, linkedSkus: p.linked_skus ?? [],
      };
      const batches = batchesByProduct[p.id] ?? [];
      batches.forEach((b) => out.push({
        ...base, id: `b:${b.id}`, barcode: b.barcode, batchNo: b.batch_no, stock: Number(b.remaining_qty || 0),
      }));
      if (p.barcode || batches.length === 0) {
        out.push({ ...base, id: `p:${p.id}`, barcode: p.barcode, batchNo: null, stock: Number(p.current_stock || 0) });
      }
    });
    // Printable rows first; hide products with nothing to print and nothing in stock.
    return out
      .filter((r) => showAll || r.barcode || r.stock > 0)
      .sort((a, b) => Number(Boolean(b.barcode)) - Number(Boolean(a.barcode)))
      .map((r) => ({ ...r, copies: copies[r.id] ?? '' }));
  }, [products, batchData, copies, showAll]);

  const totalLabels = rows.reduce((n, r) => n + (Math.max(0, Math.floor(Number(r.copies) || 0))), 0);
  const setCopy = (id, v) => setCopies((c) => ({ ...c, [id]: v }));
  const withCode = rows.filter((r) => r.barcode);
  const fillFromStock = () => setCopies(Object.fromEntries(withCode.map((r) => [r.id, String(Math.max(0, Math.floor(r.stock)))])));
  const setAllOne = () => setCopies(Object.fromEntries(withCode.map((r) => [r.id, '1'])));
  const clearAll = () => setCopies({});

  function print() {
    const labels = expandLabels(rows.filter((r) => r.barcode && Number(r.copies) > 0));
    printBarcodeSheet(labels, { columns });
  }

  if (isLoading) return <div className="flex h-full items-center justify-center"><Spinner className="size-6" /></div>;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Barcode labels</h1>
          <p className="text-sm text-muted">One row per barcode (each purchase batch has its own). Set how many labels to print, then print the sheet.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Filter />
          <Button variant="outline" size="sm" onClick={() => navigate('/products')}><ArrowLeftIcon className="size-4" /> Back</Button>
          <Button size="sm" onClick={print} disabled={totalLabels === 0}><PrinterIcon className="size-4" /> Print {totalLabels || ''} labels</Button>
        </div>
      </div>

      <Card className="flex flex-wrap items-center gap-3 p-3">
        <span className="text-sm text-muted">Quick set:</span>
        <Button variant="ghost" size="sm" onClick={setAllOne}>1 each</Button>
        <Button variant="ghost" size="sm" onClick={fillFromStock}>Match stock</Button>
        <Button variant="ghost" size="sm" onClick={clearAll}>Clear</Button>
        <label className="ml-auto flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" className="size-4 rounded border-line text-leaf" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
          Show products with no barcode / stock
        </label>
        <span className="text-sm text-muted">Columns</span>
        <Select value={columns} onChange={(e) => setColumns(Number(e.target.value))} className="h-8 rounded-lg border border-line bg-surface px-2 text-sm">
          {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto"><PagedTable rows={rows}>{(pg) => (
<table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-faint">
            <th className="microlabel px-4 py-2.5 font-semibold">Product</th>
            <th className="microlabel px-4 py-2.5 font-semibold">Barcode</th>
            <th className="microlabel px-4 py-2.5 text-right font-semibold">Price</th>
            <th className="microlabel px-4 py-2.5 text-right font-semibold">Stock</th>
            <th className="microlabel px-4 py-2.5 text-right font-semibold">Labels</th>
          </tr></thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-10 text-center text-sm text-muted">
                {products.length === 0
                  ? 'No products found for this company.'
                  : (
                    <>
                      No labels to print yet. A barcode is created when stock comes in (purchase, opening stock, split or transfer). Products with no barcode and no stock are not listed.
                      <div className="mt-2 text-xs text-faint">
                        Company: {isSuperAdmin ? viewingCompany : (activeCompany?.name ?? '—')} · {products.length} products · {(batchData?.batches ?? []).filter((b) => Number(b.remaining_qty || 0) > 0).length} batches in stock · {products.filter((p) => Number(p.current_stock || 0) > 0).length} products with stock.
                        If stock shows on another company, choose it in the company filter above.
                      </div>
                    </>
                  )}
              </td></tr>
            )}
            {pg.map((r) => (
              <tr key={r.id} className="border-b border-line/60 last:border-0 hover:bg-sidebar/60">
                <td className="px-4 py-2 font-medium">
                  {r.name}
                  <div className="text-xs text-muted">{r.sku}{r.batchNo ? ` · batch ${r.batchNo}` : ''}</div>
                  {r.poolRole && (
                    <div className="mt-0.5 text-[11px] text-leaf-hover">
                      {r.poolRole === 'set' ? 'Set' : 'Unit'} SKU
                      {r.linkedSkus.length > 0 && ` · linked: ${r.linkedSkus.map((s) => s.sku).join(', ')}`}
                    </div>
                  )}
                </td>
                <td className="tnum px-4 py-2 text-xs text-muted">{r.barcode || <span className="text-danger">no barcode yet — buy stock or use “Generate opening barcodes”</span>}</td>
                <td className="tnum px-4 py-2 text-right text-muted">{formatCurrency(r.price)}</td>
                <td className="tnum px-4 py-2 text-right text-muted">{r.stock}</td>
                <td className="px-4 py-2 text-right">
                  <input type="number" min="0" className={numInput} value={r.copies} onChange={(e) => setCopy(r.id, e.target.value)} disabled={!r.barcode} placeholder="0" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
)}</PagedTable></div>
      </Card>
    </div>
  );
}
