import PackNote from '../../components/PackNote';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PaperAirplaneIcon, XCircleIcon, ArrowRightCircleIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { recordDetailPath } from '../../lib/recordCompany';
import { Badge, Button } from '../../components/ui';
import { MediaImg } from '../../components/media';
import { DetailHeader, Section, InfoGrid, InfoItem, DetailLoading, DetailError, NextStep } from '../../components/detail';
import { formatCurrency, formatDate } from '../../lib/format';
import { downloadPdf } from '../../lib/pdfDownload';
import { useToast } from '../../lib/toast';
import { useConfirm } from '../../lib/confirm';

const tone = { draft: 'inactive', sent: 'submitted', received: 'active', cancelled: 'blocked' };

export default function PurchaseOrderDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { companyId } = useAuth();
  const queryClient = useQueryClient();
  const headerCompanyId = searchParams.get('company_id') || companyId;
  const toast = useToast();

  const { data, isLoading, isError } = useQuery({
    queryKey: ['purchase-order', headerCompanyId, id],
    queryFn: () => api.get(`/purchase-orders/${id}`, withCompany(headerCompanyId)).then((r) => r.data.data),
    enabled: Boolean(headerCompanyId && id),
  });

  const recordCompanyId = data?.company_id ?? headerCompanyId;
  const recordCtx = { filterCompanyId: headerCompanyId, companyId };

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['purchase-order', headerCompanyId, id] });
    queryClient.invalidateQueries({ queryKey: ['purchase-orders'] });
  };
  const sendM = useMutation({ mutationFn: () => api.post(`/purchase-orders/${id}/send`, {}, withCompany(recordCompanyId)), onSuccess: invalidate });
  const confirm = useConfirm();
  const cancelM = useMutation({ mutationFn: () => api.delete(`/purchase-orders/${id}`, withCompany(recordCompanyId)), onSuccess: invalidate });
  const convertM = useMutation({
    mutationFn: () => api.post(`/purchase-orders/${id}/convert`, {}, withCompany(recordCompanyId)),
    onSuccess: (res) => {
      invalidate();
      const pid = res.data.data?.purchase_id;
      if (pid) {
        const cid = recordCompanyId;
        navigate(cid ? `/purchases/${pid}/edit?company_id=${cid}` : `/purchases/${pid}/edit`);
      }
    },
  });

  if (isLoading) return <DetailLoading />;
  if (isError || !data) return <DetailError backTo="/purchase-orders" />;
  const po = data;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <DetailHeader
        title={`PO ${po.po_no}`}
        subtitle={`${po.supplier_name} · ${formatDate(po.po_date)}`}
        backTo="/purchase-orders"
        actions={<>
          <Badge tone={tone[po.status] ?? 'default'}>{po.status}</Badge>
          {po.can?.cancel && <Button variant="ghost" size="sm" onClick={async () => { if (await confirm({ title: 'Cancel this purchase order', message: 'Cancel this purchase order? The supplier will not be expecting it any more.', confirmLabel: 'Yes, cancel', cancelLabel: 'Keep it' })) cancelM.mutate(); }} disabled={cancelM.isPending}><XCircleIcon className="size-4" /> Cancel</Button>}
          {po.can?.send && <Button variant="outline" size="sm" onClick={() => sendM.mutate()} disabled={sendM.isPending}><PaperAirplaneIcon className="size-4" /> Mark sent</Button>}
          {po.can?.convert && <Button size="sm" onClick={() => convertM.mutate()} disabled={convertM.isPending}><ArrowRightCircleIcon className="size-4" /> Convert to purchase</Button>}
          {po.purchase_id && <Button variant="outline" size="sm" onClick={() => navigate(recordDetailPath('/purchases', { id: po.purchase_id, company_id: recordCompanyId }, recordCtx))}>View bill</Button>}
          <Button variant="outline" size="sm" onClick={async () => {
            try {
              await downloadPdf(`/purchase-orders/${id}/pdf`, `po-${po.po_no}.pdf`, recordCompanyId);
              toast.success('PO PDF downloaded.');
            } catch (e) {
              toast.error(e?.message || 'Could not download PDF.');
            }
          }}>
            <ArrowDownTrayIcon className="size-4" /> Export PDF
          </Button>
        </>}
      />
      <NextStep>{{
        draft: 'Not sent yet. Send the PDF to the supplier, then click “Mark sent”.',
        sent: 'Waiting for the goods. When they arrive, click “Convert to purchase” to record the bill and add the stock.',
      }[po.status] ?? null}</NextStep>

      <Section title="Details">
        <InfoGrid cols={4}>
          <InfoItem label="Supplier" value={po.supplier_name} />
          <InfoItem label="Contact" value={po.supplier?.phone || po.supplier?.email} />
          <InfoItem label="Address" value={[po.supplier?.address_line1, po.supplier?.city, po.supplier?.state].filter(Boolean).join(', ') || po.supplier?.address} />
          <InfoItem label="PO date" value={formatDate(po.po_date)} />
          <InfoItem label="Expected" value={po.expected_date ? formatDate(po.expected_date) : null} />
          <InfoItem label="Est. total" value={formatCurrency(po.grand_total)} mono />
          <InfoItem label="Prepared by" value={po.created_by_name} />
          <InfoItem label="Notes" value={po.notes} />
        </InfoGrid>
      </Section>

      <Section title="Items">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-faint">
              <th className="microlabel py-2 pr-3 font-semibold">Product</th>
              <th className="microlabel px-3 py-2 font-semibold">SKU</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Qty</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Rate</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">GST %</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Taxable</th>
              <th className="microlabel py-2 pl-3 text-right font-semibold">Total</th>
            </tr></thead>
            <tbody>
              {(po.items ?? []).map((it) => (
                <tr key={it.id} className="border-b border-line/60 last:border-0">
                  <td className="py-2 pr-3 font-medium">
                    <div className="flex items-center gap-3">
                      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-leaf-soft">
                        <MediaImg value={it.image} className="size-full object-cover" iconClassName="size-5 text-leaf/50" />
                      </div>
                      <span>{it.product_name}<PackNote item={it} /></span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-muted">{it.sku || '—'}</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{it.qty}</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{formatCurrency(it.rate)}</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{it.gst_rate}%</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{formatCurrency(it.taxable_value)}</td>
                  <td className="tnum py-2 pl-3 text-right font-medium">{formatCurrency(it.line_total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line"><td colSpan="5" /><td className="px-3 py-1.5 text-right text-muted">Subtotal</td><td className="tnum py-1.5 pl-3 text-right">{formatCurrency(po.subtotal)}</td></tr>
              <tr><td colSpan="5" /><td className="px-3 py-1.5 text-right text-muted">Tax</td><td className="tnum py-1.5 pl-3 text-right">{formatCurrency(po.tax_total)}</td></tr>
              <tr><td colSpan="5" /><td className="px-3 py-1.5 text-right font-semibold">Grand total</td><td className="tnum py-1.5 pl-3 text-right font-semibold">{formatCurrency(po.grand_total)}</td></tr>
            </tfoot>
          </table>
        </div>
      </Section>
    </div>
  );
}
