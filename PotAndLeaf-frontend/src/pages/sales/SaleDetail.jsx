import PackNote from '../../components/PackNote';
import { useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircleIcon, XCircleIcon, PrinterIcon, BanknotesIcon, ChatBubbleLeftRightIcon, ArrowPathIcon, ClockIcon } from '@heroicons/react/24/outline';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Badge, Button, Card, Field, Input, Modal, Select, Spinner, Textarea } from '../../components/ui';
import { DetailHeader, Section, InfoGrid, InfoItem, DetailLoading, DetailError, NextStep } from '../../components/detail';
import { formatCurrency, formatDate } from '../../lib/format';
import { printInvoice } from '../../lib/invoicePrint';
import { downloadPdf } from '../../lib/pdfDownload';
import { useToast } from '../../lib/toast';
import { parseShortageResponse, shortageNavigatePath } from '../../lib/shortageResult';
import { useConfirm } from '../../lib/confirm';
import CrossBranchStockPanel from '../../components/CrossBranchStockPanel';

const statusTone = { draft: 'inactive', proforma: 'info', confirmed: 'active', cancelled: 'blocked' };
const billKindLabel = { tax_invoice: 'Tax invoice', proforma: 'Proforma', complimentary: 'Complimentary' };

export default function SaleDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { companyId, can } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const headerCompanyId = searchParams.get('company_id') || companyId;
  const [cancelModal, setCancelModal] = useState(false);
  const [paidModal, setPaidModal] = useState(null); // 'cancel' | 'approve' when money was already paid
  const [paidAction, setPaidAction] = useState('');
  const [refundMode, setRefundMode] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [rejectModal, setRejectModal] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  const { data, isLoading, isError } = useQuery({
    queryKey: ['sale', headerCompanyId, id],
    queryFn: () => api.get(`/sales/${id}`, withCompany(headerCompanyId)).then((r) => r.data.data),
    enabled: Boolean(headerCompanyId && id),
  });

  const recordCompanyId = data?.company_id ?? headerCompanyId;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['sale', headerCompanyId, id] });
    queryClient.invalidateQueries({ queryKey: ['sales'] });
    queryClient.invalidateQueries({ queryKey: ['inventory'] });
  };
  const confirmM = useMutation({
    mutationFn: () => api.post(`/sales/${id}/confirm`, {}, withCompany(recordCompanyId)),
    onSuccess: async (res) => {
      invalidate();
      const confirmed = res?.data?.data;
      toast.success(res?.data?.message || 'Sale confirmed.');
      // The invoice can be printed straight after confirming, whether or not it is paid.
      if (confirmed && confirmed.status === 'confirmed') {
        try { printInvoice(confirmed); } catch { /* print blocked */ }
      }
    },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not confirm sale.'),
  });
  const confirm = useConfirm();
  const cancelM = useMutation({
    mutationFn: (action) => api.delete(`/sales/${id}`, { ...withCompany(recordCompanyId), params: action ? { paid_action: action, ...(action === 'refund' && refundMode ? { refund_mode: refundMode } : {}) } : {} }),
    onSuccess: (res) => { invalidate(); setPaidModal(null); toast.success(res?.data?.message || 'Sale cancelled.'); },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not cancel sale.'),
  });
  const cancelRequestM = useMutation({
    mutationFn: (reason) => api.post(`/sales/${id}/cancel-request`, { reason }, withCompany(recordCompanyId)),
    onSuccess: (res) => { invalidate(); setCancelModal(false); setCancelReason(''); toast.success(res?.data?.message || 'Request submitted.'); },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not submit request.'),
  });
  const cancelApproveM = useMutation({
    mutationFn: (action) => api.post(`/sales/${id}/cancel-approve`, action ? { paid_action: action, ...(action === 'refund' && refundMode ? { refund_mode: refundMode } : {}) } : {}, withCompany(recordCompanyId)),
    onSuccess: (res) => { invalidate(); setPaidModal(null); toast.success(res?.data?.message || 'Cancellation approved.'); },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not approve cancellation.'),
  });
  const cancelRejectM = useMutation({
    mutationFn: (reason) => api.post(`/sales/${id}/cancel-reject`, { reason: reason || null }, withCompany(recordCompanyId)),
    onSuccess: (res) => { invalidate(); setRejectModal(false); setRejectReason(''); toast.success(res?.data?.message || 'Request rejected.'); },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not reject request.'),
  });
  const convertM = useMutation({
    mutationFn: () => api.post(`/sales/${id}/convert-proforma`, {}, withCompany(recordCompanyId)),
    onSuccess: (res) => { invalidate(); toast.success(res?.data?.message || 'Converted to tax invoice draft.'); },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not convert proforma.'),
  });
  const careM = useMutation({
    mutationFn: () => api.post(`/sales/${id}/care-guide`, {}, withCompany(recordCompanyId)),
    onSuccess: (res) => toast.success(res?.data?.message || 'Care guide sent.'),
    onError: (e) => toast.error(e.response?.data?.message || 'Could not send the care guide.'),
  });
  const whatsappM = useMutation({
    mutationFn: () => api.post(`/sales/${id}/whatsapp`, {}, withCompany(recordCompanyId)),
    onSuccess: (res) => { invalidate(); toast.success(res?.data?.message || 'WhatsApp sent.'); },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not send WhatsApp.'),
  });
  const [shortageOpen, setShortageOpen] = useState(false);
  const backorderM = useMutation({
    mutationFn: () => api.post(`/sales/${id}/backorder`, {}, withCompany(recordCompanyId)),
    onSuccess: (res) => {
      setShortageOpen(false);
      invalidate();
      const parsed = parseShortageResponse(res);
      toast.success(parsed.message || 'Shortage request saved.');
      const path = shortageNavigatePath(parsed, recordCompanyId, can('transfers.view'));
      if (path) navigate(path);
    },
    onError: (err) => toast.error(err.response?.data?.message || 'Could not create backorder.'),
  });

  async function downloadInvoicePdf() {
    try {
      await downloadPdf(`/sales/${id}/invoice.pdf`, `invoice-${data?.sale_no ?? id}.pdf`, recordCompanyId);
      toast.success('Invoice PDF downloaded.');
    } catch (e) {
      toast.error(e?.message || 'Could not download PDF.');
    }
  }

  if (isLoading) return <DetailLoading />;
  if (isError || !data) return <DetailError backTo="/sales" />;
  const s = data;
  // A quotation (proforma) can always be printed; an invoice once it is confirmed.
  const canPrint = s.bill_kind === 'proforma' || s.status === 'confirmed';

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <DetailHeader
        title={`Invoice ${s.sale_no}`}
        subtitle={`${s.customer_name} · ${formatDate(s.sale_date)}`}
        backTo="/sales"
        actions={<>
          {canPrint ? (
            <>
              <Button variant="outline" size="sm" onClick={() => printInvoice(s)}><PrinterIcon className="size-4" /> Print</Button>
              <Button variant="outline" size="sm" onClick={downloadInvoicePdf}><PrinterIcon className="size-4" /> PDF</Button>
            </>
          ) : (
            <span className="self-center text-xs text-muted">The invoice can be printed once the bill is confirmed.</span>
          )}
          {/* Only when an item is short of stock (and there is a customer to wait for it). */}
          {s.can?.request_shortage && (
            <Button variant="outline" size="sm" onClick={() => setShortageOpen(true)} disabled={backorderM.isPending}>
              <ClockIcon className="size-4" /> Request shortage
            </Button>
          )}
          {s.can?.whatsapp && (
            <Button variant="outline" size="sm" onClick={() => whatsappM.mutate()} disabled={whatsappM.isPending}>
              <ChatBubbleLeftRightIcon className="size-4" /> WhatsApp
            </Button>
          )}
          {s.can?.whatsapp && s.status === 'confirmed' && (
            <Button variant="outline" size="sm" onClick={() => careM.mutate()} disabled={careM.isPending}>
              <ChatBubbleLeftRightIcon className="size-4" /> Send care guide
            </Button>
          )}
          {s.status === 'confirmed' && s.customer_id && ['unpaid', 'partial'].includes(s.payment_status) && (
            <Button size="sm" onClick={() => navigate('/receipts', { state: { prefill: { key: s.id, customer_id: s.customer_id, customer_name: s.customer_name, sale_id: s.id, sale_no: s.sale_no, balance: s.balance ?? +(s.grand_total - s.amount_paid).toFixed(2), company_id: s.company_id } } })}>
              <BanknotesIcon className="size-4" /> Record receipt · {formatCurrency(s.balance ?? (s.grand_total - s.amount_paid))} due
            </Button>
          )}
          <Badge tone={statusTone[s.status] ?? 'default'}>{s.status}</Badge>
          {s.bill_kind && s.bill_kind !== 'tax_invoice' && (
            <Badge tone="info">{billKindLabel[s.bill_kind] ?? s.bill_kind}</Badge>
          )}
          {s.can?.convert_proforma && (
            <Button variant="outline" size="sm" onClick={() => convertM.mutate()} disabled={convertM.isPending}>
              <ArrowPathIcon className="size-4" /> Convert to tax invoice
            </Button>
          )}
          {s.can?.cancel && (
            <Button variant="ghost" size="sm" onClick={async () => { if (s.status === 'confirmed' && Number(s.amount_paid) > 0) { setPaidAction(''); setRefundMode(''); setPaidModal('cancel'); return; } if (await confirm({ title: 'Cancel this bill', message: s.status === 'confirmed' ? 'Cancel this confirmed bill? Stock comes back and the customer balance, loyalty points and commission are reversed. This cannot be undone.' : 'Cancel this draft bill? It has not been confirmed, so no stock or money has moved.', confirmLabel: 'Yes, cancel', cancelLabel: 'Keep it' })) cancelM.mutate(); }} disabled={cancelM.isPending}>
              <XCircleIcon className="size-4" /> Cancel
            </Button>
          )}
          {s.can?.cancel_request && (
            <Button variant="ghost" size="sm" onClick={() => setCancelModal(true)}>
              <XCircleIcon className="size-4" /> Request cancellation
            </Button>
          )}
          {s.can?.cancel_approve && (
            <>
              <Button variant="ghost" size="sm" onClick={async () => { if (Number(s.amount_paid) > 0) { setPaidAction(''); setRefundMode(''); setPaidModal('approve'); return; } if (await confirm({ title: 'Approve cancellation', message: 'Cancel this confirmed bill? Stock comes back, the customer balance, loyalty points and commission are reversed. This cannot be undone.', confirmLabel: 'Approve cancel', cancelLabel: 'Keep bill' })) cancelApproveM.mutate(); }} disabled={cancelApproveM.isPending}>
                <CheckCircleIcon className="size-4" /> Approve cancel
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setRejectModal(true)}>
                <XCircleIcon className="size-4" /> Reject
              </Button>
            </>
          )}
          {s.can?.confirm && (
            <Button size="sm" onClick={() => confirmM.mutate()} disabled={confirmM.isPending}>
              <CheckCircleIcon className="size-4" /> Confirm
            </Button>
          )}
        </>}
      />
      <NextStep>{{
        draft: 'This bill is not final yet. Check the items, then click “Confirm” — stock is taken out and the payment is recorded.',
        proforma: 'This is a quotation (proforma). No stock moves. When the customer agrees, click “Convert to tax invoice” to make it a real bill.',
        cancel_requested: 'Cancellation is waiting for head office approval.',
      }[s.status] ?? (s.status === 'confirmed' && s.customer_id && ['unpaid', 'partial'].includes(s.payment_status) ? 'The customer still owes money on this bill. Click “Record receipt” when they pay.' : null)}</NextStep>

      {s.status === 'cancelled' && s.cancel_paid_action && (
        <Card className="p-4 text-sm">
          <p className="font-medium text-ink">Cancelled — money already paid</p>
          <p className="mt-1 text-muted">{formatCurrency(s.cancel_paid_amount)} {s.cancel_paid_action === 'advance' ? 'was kept as the customer\'s advance.' : 'was given back to the customer by hand.'}{(s.cancel_refunds ?? []).length > 0 && ` Refund ${s.cancel_refunds.map((r) => `${r.refund_no} (${r.mode})`).join(', ')}.`}</p>
        </Card>
      )}

      {s.cancel_requested_at && s.status === 'confirmed' && (
        <Card className="border-warning/40 bg-warning-soft/30 p-4 text-sm">
          <p className="font-medium text-ink">Cancellation pending HO approval</p>
          <p className="mt-1 text-muted">Requested by {s.cancel_requested_by ?? '—'} on {formatDate(s.cancel_requested_at)}</p>
          {s.cancel_reason && <p className="mt-2">Reason: {s.cancel_reason}</p>}
        </Card>
      )}

      <Section title="Details">
        <InfoGrid cols={4}>
          <InfoItem label="Customer" value={s.customer_name} />
          <InfoItem label="Salesman" value={s.salesman?.name} />
          {s.entered_by_name && s.entered_by !== s.created_by && <InfoItem label="Entered by" value={s.entered_by_name} />}
          <InfoItem label="Sold from" value={s.location ? `${s.location.name} (${s.location.type === 'godown' ? 'Godown' : 'Branch'})` : null} />
          <InfoItem label="Bill type" value={billKindLabel[s.bill_kind] ?? s.bill_kind} />
          <InfoItem label="Payment mode" value={s.payment_mode} />
          <InfoItem label="Amount paid" value={formatCurrency(s.amount_paid)} mono />
          <InfoItem label="Tax type" value={s.is_interstate ? 'Inter-state (IGST)' : 'Intra-state (CGST + SGST)'} />
          <InfoItem label="Confirmed at" value={s.confirmed_at ? formatDate(s.confirmed_at) : null} />
          <InfoItem label="Entered by" value={s.entered_by} />
          <InfoItem label="Notes" value={s.notes} />
        </InfoGrid>
      </Section>

      <Section title="Items">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead><tr className="border-b border-line text-left text-faint">
              <th className="microlabel py-2 pr-3 font-semibold">Product</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Qty</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Rate</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Disc. ₹</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">Taxable</th>
              <th className="microlabel px-3 py-2 text-right font-semibold">GST</th>
              <th className="microlabel py-2 pl-3 text-right font-semibold">Total</th>
            </tr></thead>
            <tbody>
              {(s.items ?? []).map((it) => (
                <tr key={it.id} className="border-b border-line/60 last:border-0">
                  <td className="py-2 pr-3 font-medium">
                    {it.product_name}{it.hsn_code ? <span className="ml-1 text-xs text-muted">HSN {it.hsn_code}</span> : null}<PackNote item={it} />
                    {it.batch_no && <span className="block text-[11px] font-normal text-muted">Batch {it.batch_no}</span>}
                    {s.short_items?.[it.id] > 0 && <span className="block text-xs font-normal text-danger">Short by {s.short_items[it.id]} — not enough in stock</span>}
                  </td>
                  <td className="tnum px-3 py-2 text-right text-muted">{it.qty}</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{formatCurrency(it.rate)}</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{formatCurrency(it.discount)}</td>
                  <td className="tnum px-3 py-2 text-right">{formatCurrency(it.taxable_value)}</td>
                  <td className="tnum px-3 py-2 text-right text-muted">{formatCurrency((it.cgst_amount ?? 0) + (it.sgst_amount ?? 0) + (it.igst_amount ?? 0))} <span className="text-xs">({it.gst_rate}%)</span></td>
                  <td className="tnum py-2 pl-3 text-right font-medium">{formatCurrency(it.line_total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="flex justify-end">
        <Card className="w-full max-w-xs p-5">
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="tnum">{formatCurrency(s.subtotal)}</dd></div>
            {Number(s.bill_discount) > 0 && (
              <div className="flex justify-between text-leaf"><dt>Bill discount (already taken off the lines)</dt><dd className="tnum">−{formatCurrency(s.bill_discount)}</dd></div>
            )}
            <div className="flex justify-between"><dt className="text-muted">{s.is_interstate ? 'IGST' : 'CGST + SGST'}</dt><dd className="tnum">{formatCurrency(s.tax_total)}</dd></div>
            <div className="flex justify-between text-muted"><dt>Round off</dt><dd className="tnum">{formatCurrency(s.round_off)}</dd></div>
            {Number(s.final_discount) > 0 && (
              <div className="flex justify-between text-leaf"><dt>Discount on final amount</dt><dd className="tnum">−{formatCurrency(s.final_discount)}</dd></div>
            )}
            <div className="mt-2 flex justify-between border-t border-line pt-2 text-base font-semibold"><dt>Total</dt><dd className="tnum">{formatCurrency(s.grand_total)}</dd></div>
          </dl>
        </Card>
      </div>

      <Modal open={Boolean(paidModal)} onClose={() => setPaidModal(null)} title="Money already paid on this bill">
        <div className="space-y-4">
          <p className="text-sm text-muted">The customer has already paid <b>{formatCurrency(s.amount_paid)}</b> on {s.sale_no}. What should happen to this money? Stock comes back and the bill is reversed either way.</p>
          <div className="space-y-2">
            <label className={`flex cursor-pointer gap-3 rounded-xl border p-3 text-sm ${paidAction === 'refund' ? 'border-leaf bg-leaf-soft' : 'border-line'}`}>
              <input type="radio" name="paid_action" className="mt-1" checked={paidAction === 'refund'} onChange={() => setPaidAction('refund')} />
              <span><b>Give it back by hand</b><br /><span className="text-muted">The money is handed back to the customer. It is recorded as a refund in the Cash Book / Bank Book, so the book stays correct.</span></span>
            </label>
            <label className={`flex gap-3 rounded-xl border p-3 text-sm ${!s.customer_id ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'} ${paidAction === 'advance' ? 'border-leaf bg-leaf-soft' : 'border-line'}`}>
              <input type="radio" name="paid_action" className="mt-1" disabled={!s.customer_id} checked={paidAction === 'advance'} onChange={() => setPaidAction('advance')} />
              <span><b>Keep as customer advance</b><br /><span className="text-muted">{s.customer_id ? 'The money stays in your cash / bank book and becomes the customer\'s advance, to use on the next bill.' : 'Not possible for a walk-in bill (no customer).'}</span></span>
            </label>
          </div>
          {paidAction === 'refund' && (
            <Field label="Refund paid by">
              <Select value={refundMode || (['cash', 'upi', 'card'].includes(s.payment_mode) ? s.payment_mode : 'cash')} onChange={(e) => setRefundMode(e.target.value)}>
                <option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank transfer</option><option value="cheque">Cheque</option>
              </Select>
            </Field>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPaidModal(null)}>Keep bill</Button>
            <Button disabled={!paidAction || cancelM.isPending || cancelApproveM.isPending} onClick={() => (paidModal === 'approve' ? cancelApproveM : cancelM).mutate(paidAction)}>Cancel the bill</Button>
          </div>
        </div>
      </Modal>

      <Modal open={cancelModal} onClose={() => setCancelModal(false)} title="Request cancellation">
        <div className="space-y-4">
          <Field label="Cancellation reason" required>
            <Textarea rows={5} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Describe why this bill should be cancelled." />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCancelModal(false)}>Close</Button>
            <Button onClick={() => cancelRequestM.mutate(cancelReason)} disabled={!cancelReason.trim() || cancelRequestM.isPending}>
              {cancelRequestM.isPending ? <Spinner className="border-white/40 border-t-white" /> : 'Submit request'}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={rejectModal} onClose={() => setRejectModal(false)} title="Reject cancellation">
        <div className="space-y-4">
          <Field label="Rejection note (optional)">
            <Input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Optional note to the requester" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setRejectModal(false)}>Close</Button>
            <Button onClick={() => cancelRejectM.mutate(rejectReason)} disabled={cancelRejectM.isPending}>
              {cancelRejectM.isPending ? <Spinner className="border-white/40 border-t-white" /> : 'Reject request'}
            </Button>
          </div>
        </div>
      </Modal>
      <Modal
        open={shortageOpen}
        onClose={() => setShortageOpen(false)}
        title="Request shortage"
        size="xl"
        footer={(
          <>
            <Button variant="outline" onClick={() => setShortageOpen(false)} disabled={backorderM.isPending}>Cancel</Button>
            <Button onClick={() => backorderM.mutate()} disabled={backorderM.isPending}>{backorderM.isPending ? 'Requesting…' : 'Request stock'}</Button>
          </>
        )}
      >
        <p className="text-sm text-muted">
          These items are short at this bill's branch. Stock held at another branch or godown becomes a stock transfer request to this branch; a backorder (waiting order) is created only for what no branch or godown has.
        </p>
        <div className="mt-4 space-y-4">
          {(s.items ?? []).filter((it) => Number(s.short_items?.[it.id]) > 0).map((it) => (
            <div key={it.id}>
              <p className="mb-1.5 text-sm font-medium">{it.product_name} <span className="font-normal text-danger">· short by {s.short_items[it.id]}</span></p>
              <CrossBranchStockPanel productId={it.product_id} companyId={recordCompanyId} locationId={s.location_id} shortage />
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}
