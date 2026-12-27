import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowsRightLeftIcon, PrinterIcon, TrashIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { apiMessage } from '../../lib/formErrors';
import { useToast } from '../../lib/toast';
import { Badge, Button, Card, Field, Input, Modal, Select, TableWrap } from '../../components/ui';
import { printCashHandoverSlip } from '../../lib/landscapePrint';
import { formatCurrency, formatDate, todayISO } from '../../lib/format';

/**
 * Cash sent from one branch / godown to another (for example the main office giving petty cash to a
 * branch, or a branch sending its sales cash to the main office). It shows in BOTH cash books.
 */
export default function CashTransferPanel({ companyParams = {}, canPick = true }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { can, activeCompany } = useAuth();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ from_location_id: '', to_location_id: '', amount: '', transfer_date: todayISO(), narration: '', purpose: 'general', needs_acceptance: true });
  const [err, setErr] = useState({});

  const locs = useQuery({
    queryKey: ['location-options', 'all-names', activeCompany?.id, companyParams.company_id ?? ''],
    queryFn: () => api.get('/locations/options', { params: { ...companyParams, all: 1 } }).then((r) => (r.data.data ?? r.data).filter((l) => l.is_active !== false)),
    enabled: Boolean(activeCompany),
    staleTime: 60_000,
  });
  const list = useQuery({
    queryKey: ['cash-transfers', activeCompany?.id, companyParams.company_id ?? ''],
    queryFn: () => api.get('/accounting/cash-transfers', { params: companyParams }).then((r) => r.data.data ?? []),
    enabled: Boolean(activeCompany),
  });
  const rows = Array.isArray(locs.data) ? locs.data : [];
  const transfers = Array.isArray(list.data) ? list.data : [];

  const send = useMutation({
    mutationFn: () => api.post('/accounting/cash-transfers', { ...form, amount: Number(form.amount) }, { params: companyParams }),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Cash transfer recorded.');
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['cash-transfers'] });
      qc.invalidateQueries({ queryKey: ['accounting-book'] });
    },
    onError: (e) => { setErr(e?.response?.data?.errors ?? {}); toast.error(apiMessage(e, 'Could not record the transfer.')); },
  });
  const decide = useMutation({
    mutationFn: ({ id, kind, reason }) => api.post(`/accounting/cash-transfers/${id}/${kind}`, kind === 'reject' ? { reason } : {}, { params: companyParams }),
    onSuccess: (res) => {
      toast.success(res?.data?.message || 'Done.');
      qc.invalidateQueries({ queryKey: ['cash-transfers'] });
      qc.invalidateQueries({ queryKey: ['accounting-book'] });
    },
    onError: (e) => toast.error(apiMessage(e, 'Could not save your answer.')),
  });
  const cancel = useMutation({
    mutationFn: (id) => api.delete(`/accounting/cash-transfers/${id}`, { params: companyParams }),
    onSuccess: () => {
      toast.success('Cash transfer cancelled in both cash books.');
      qc.invalidateQueries({ queryKey: ['cash-transfers'] });
      qc.invalidateQueries({ queryKey: ['accounting-book'] });
    },
    onError: (e) => toast.error(apiMessage(e, 'Could not cancel the transfer.')),
  });

  if (!can('accounts.view') || rows.length < 2) return null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const e1 = (k) => err?.[k]?.[0];
  const openForm = () => {
    const own = rows.length ? rows.find((l) => l.is_default) ?? rows[0] : null;
    setErr({});
    setForm({ from_location_id: String(own?.id ?? ''), to_location_id: '', amount: '', transfer_date: todayISO(), narration: '', purpose: 'general', needs_acceptance: true });
    setOpen(true);
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold"><ArrowsRightLeftIcon className="size-4" /> Cash sent between branches</h3>
          <p className="text-xs text-muted">Money moved from one branch or godown to another. It leaves the sender&apos;s cash book now and enters the receiver&apos;s cash book when the receiving branch accepts it.</p>
        </div>
        {can('accounts.create') && canPick ? <Button size="sm" onClick={openForm}>Send cash to another branch</Button> : null}
      </div>

      {transfers.length > 0 && (
        <div className="mt-3">
          <TableWrap>
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="py-1.5 pr-3">Date</th><th className="pr-3">From</th><th className="pr-3">To</th><th className="pr-3 text-right">Amount</th><th className="pr-3">Note</th><th /></tr></thead>
              <tbody>
                {transfers.slice(0, 15).map((t) => (
                  <tr key={t.id} className={`border-t border-line ${t.status === 'cancelled' || t.status === 'rejected' ? 'text-muted' : ''} ${t.status === 'cancelled' ? 'line-through' : ''}`}>
                    <td className="py-1.5 pr-3">{formatDate(t.date)}</td>
                    <td className="pr-3">{t.from}</td>
                    <td className="pr-3">{t.to}</td>
                    <td className="pr-3 text-right tabular-nums">{formatCurrency(t.amount)}</td>
                    <td className="pr-3">
                      {t.status === 'cancelled' ? <Badge tone="danger">Cancelled</Badge> : t.status === 'rejected' ? <Badge tone="danger">Refused{t.decision_note ? ` — ${t.decision_note}` : ''}</Badge> : t.status === 'pending' ? <Badge tone="warning">Waiting for {t.to} to accept</Badge> : null}
                      {t.status !== 'cancelled' && <span className="ml-1">{(t.narration ?? '').replace(/^Cash transfer:[^·]*·?\s*/, '')}</span>}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {t.can_accept && (
                        <>
                          <Button size="sm" disabled={decide.isPending} onClick={() => { if (window.confirm(`Accept ₹${t.amount} from ${t.from}? It will be added to your cash book.`)) decide.mutate({ id: t.id, kind: 'accept' }); }}>Accept</Button>
                          <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => { const reason = window.prompt('Why are you refusing this cash? (optional)') ; if (reason !== null) decide.mutate({ id: t.id, kind: 'reject', reason: reason || undefined }); }}>Refuse</Button>
                        </>
                      )}
                      <Button variant="ghost" size="icon" aria-label="Print handover slip" title="Print handover slip" onClick={() => printCashHandoverSlip({ company: activeCompany ?? {}, transfer: t })}>
                        <PrinterIcon className="size-4" />
                      </Button>
                      {t.status !== 'cancelled' && t.status !== 'rejected' && can('accounts.delete') ? (
                        <Button variant="ghost" size="icon" aria-label="Cancel transfer" disabled={cancel.isPending} onClick={() => { if (window.confirm('Cancel this cash transfer in both cash books?')) cancel.mutate(t.id); }}>
                          <TrashIcon className="size-4" />
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}

      <Modal
        open={open}
        onClose={() => { if (!send.isPending) setOpen(false); }}
        title="Send cash to another branch"
        dismissible={!send.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={send.isPending}>Close</Button>
            <Button onClick={() => { setErr({}); send.mutate(); }} disabled={send.isPending || !form.from_location_id || !form.to_location_id || !(Number(form.amount) > 0)}>
              {send.isPending ? 'Saving…' : 'Send cash'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From" required error={e1('from_location_id')}>
            <Select value={form.from_location_id} onChange={set('from_location_id')} className="h-10 w-full">
              <option value="">Choose…</option>
              {rows.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.type === 'godown' ? 'Godown' : 'Branch'})</option>)}
            </Select>
          </Field>
          <Field label="To" required error={e1('to_location_id')}>
            <Select value={form.to_location_id} onChange={set('to_location_id')} className="h-10 w-full">
              <option value="">Choose…</option>
              {rows.filter((l) => String(l.id) !== String(form.from_location_id)).map((l) => <option key={l.id} value={l.id}>{l.name} ({l.type === 'godown' ? 'Godown' : 'Branch'})</option>)}
            </Select>
          </Field>
          <Field label="Amount (₹)" required error={e1('amount')}><Input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} /></Field>
          <Field label="Date" required error={e1('transfer_date')}><Input type="date" value={form.transfer_date} onChange={set('transfer_date')} /></Field>
          <Field label="What is it for" className="sm:col-span-2">
            <div className="flex flex-wrap gap-2">
              {[['general', 'General'], ['petty_cash', 'Petty cash for expenses']].map(([v, l]) => (
                <button key={v} type="button" onClick={() => setForm((f) => ({ ...f, purpose: v }))} className={`rounded-full border px-3 py-1.5 text-sm font-medium ${form.purpose === v ? 'border-[#647A24] bg-[#647A24] text-white' : 'border-line bg-white text-muted hover:text-ink'}`}>{l}</button>
              ))}
            </div>
          </Field>
          <Field label="Note" className="sm:col-span-2"><Input value={form.narration} onChange={set('narration')} placeholder="For example: petty cash for the week" /></Field>
          <label className="flex items-start gap-2 text-sm sm:col-span-2">
            <input type="checkbox" className="mt-1" checked={form.needs_acceptance} onChange={(e) => setForm((f) => ({ ...f, needs_acceptance: e.target.checked }))} />
            <span><b>The receiving branch must accept it.</b> <span className="text-muted">The cash stays out of both books until it is accepted. Untick to put it in both cash books at once.</span></span>
          </label>
        </div>
      </Modal>
    </Card>
  );
}
