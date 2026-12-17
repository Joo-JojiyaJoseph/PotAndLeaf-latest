import BranchField from '../../components/BranchField';
import { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlusIcon } from '@heroicons/react/24/outline';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import { Badge, Button, Card, Field, Input, Modal, Spinner, Select } from '../../components/ui';
import { formatCurrency, formatDate, todayISO as today } from '../../lib/format';
import { FormCompanyField, useFormCompany } from '../../components/FormCompanyField';
import { useToast } from '../../lib/toast';
import { apiMessage } from '../../lib/formErrors';
import { executePaymentSubmit } from '../../lib/paymentValidation';
import { ListToolbar, useListFilters } from '../../components/ListToolbar';
import { exportList } from '../../lib/exportList';
import Pagination from '../../components/Pagination';
import PagedTable from '../../components/PagedTable';

const TABS = [{ value: 'payables', label: 'Payables' }, { value: 'history', label: 'Payment history' }];
const payStatusTone = { paid: 'active', partial: 'warning', unpaid: 'blocked' };
const selectCls = 'h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25';

const PAID_FOR_LABEL = { bill: 'Bill', outstanding: 'Outstanding', advance: 'Advance' };

function writeCompanyId(prefill, party, filterCompanyId) {
  return prefill?.company_id || party?.company_id || (filterCompanyId && filterCompanyId !== 'all' ? filterCompanyId : undefined);
}

function withPrefillParty(list, prefill, idKey, nameKey) {
  const rows = [...(list ?? [])];
  const id = prefill?.[idKey];
  if (id && !rows.some((r) => String(r.id) === String(id))) {
    rows.unshift({
      id,
      name: prefill[nameKey] || 'Selected',
      outstanding: prefill.outstanding ?? 0,
      advance_balance: prefill.advance_balance ?? 0,
      company_id: prefill.company_id,
    });
  }
  return rows;
}

function RecordPaymentModal({ open, onClose, prefill, filterCompanyId, companyParams }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { formCompanyId, setFormCompanyId, targetCompanyId, companyRequest } = useFormCompany(filterCompanyId);
  const [form, setForm] = useState({ supplier_id: '', purchase_id: '', amount: '', discount: '', mode: 'cash', payment_date: today(), reference: '', notes: '', is_advance: false, payment_for: 'outstanding', location_id: '' });
  const [errors, setErrors] = useState({});
  const [applied, setApplied] = useState(null);

  const { data: formData } = useQuery({
    queryKey: ['payment-form-data', targetCompanyId],
    queryFn: () => api.get('/supplier-payments/form-data', { params: {}, ...companyRequest() }).then((r) => r.data.data),
    enabled: open && Boolean(targetCompanyId),
  });
  const { data: payables } = useQuery({
    queryKey: ['payables', 'modal', targetCompanyId, form.supplier_id],
    queryFn: () => api.get('/supplier-payments/payables', { params: { supplier_id: form.supplier_id }, ...companyRequest() }).then((r) => r.data.data.payables),
    enabled: open && Boolean(form.supplier_id) && Boolean(targetCompanyId),
  });

  const { data: owedInfo } = useQuery({
    queryKey: ['payables', 'owed', targetCompanyId, form.supplier_id],
    queryFn: () => api.get('/supplier-payments/owed', { params: { supplier_id: form.supplier_id }, ...companyRequest() }).then((r) => r.data.data),
    enabled: open && Boolean(form.supplier_id) && Boolean(targetCompanyId),
  });

  if (open && prefill && applied !== prefill.key) {
    setForm((f) => ({ ...f, supplier_id: String(prefill.supplier_id), purchase_id: prefill.purchase_id ?? '', payment_for: prefill.purchase_id ? 'bill' : 'outstanding', is_advance: false, amount: prefill.balance != null ? String(prefill.balance) : '' }));
    setApplied(prefill.key);
  }

  const saveM = useMutation({
    mutationFn: () => {
      const party = (formData?.suppliers ?? []).find((s) => String(s.id) === String(form.supplier_id));
      if (form.payment_for === 'bill' && !form.purchase_id) {
        return Promise.reject({ response: { data: { message: 'Choose the purchase bill this payment is for.', errors: { purchase_id: ['Choose the purchase bill this payment is for.'] } } } });
      }
      return api.post('/supplier-payments', {
        supplier_id: form.supplier_id,
        location_id: form.location_id || undefined,
        purchase_id: form.payment_for === 'bill' ? (form.purchase_id || null) : null,
        payment_for: form.payment_for,
        amount: Number(form.amount) || 0,
        mode: form.mode, payment_date: form.payment_date,
        reference: form.reference || null, notes: form.notes || null,
        is_advance: form.is_advance,
        // A discount on the final amount: clears dues like money, but no cash moves.
        discount_amount: !form.is_advance && Number(form.discount) > 0 ? Number(form.discount) : undefined,
      }, withCompany(targetCompanyId || writeCompanyId(prefill, party, filterCompanyId)));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      queryClient.invalidateQueries({ queryKey: ['payables'] });
      queryClient.invalidateQueries({ queryKey: ['purchases'] });
      queryClient.invalidateQueries({ queryKey: ['accounting-book'] });
      toast.success('Payment recorded.');
      handleClose();
    },
    onError: (err) => {
      setErrors(err.response?.data?.errors ?? {});
      toast.error(apiMessage(err, 'Could not record payment.'));
    },
  });

  function handleClose() {
    setForm({ supplier_id: '', purchase_id: '', amount: '', discount: '', mode: 'cash', payment_date: today(), reference: '', notes: '', is_advance: false, payment_for: 'outstanding' });
    setErrors({}); setApplied(null); onClose();
  }
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const err = (k) => errors[k]?.[0];
  const suppliers = withPrefillParty(formData?.suppliers, prefill, 'supplier_id', 'supplier_name');
  const supplier = suppliers.find((s) => String(s.id) === String(form.supplier_id));
  const grns = (() => {
    const list = [...(payables ?? [])].filter((p) => p.balance > 0);
    if (form.purchase_id && !list.some((p) => String(p.id) === String(form.purchase_id))) {
      list.unshift({ id: form.purchase_id, purchase_no: prefill?.purchase_no || 'Selected bill', balance: Number(prefill?.balance ?? form.amount) || 0 });
    }
    return list;
  })();

  function handleSubmit(e) {
    e?.preventDefault?.();
    try {
      const ok = executePaymentSubmit({
        supplierId: form.supplier_id,
        amount: form.amount,
        supplierOutstanding: supplier?.outstanding ?? prefill?.outstanding,
        purchaseId: form.is_advance ? null : (form.purchase_id || null),
        payables: grns,
        isAdvance: form.is_advance,
        mutate: () => saveM.mutate(),
        setErrors,
      });
      if (!ok) {
        toast.error('Please fix the highlighted fields.');
      }
    } catch (err) {
      toast.error(err?.message || 'Could not record payment.');
      saveM.mutate();
    }
  }

  return (
    <Modal open={open} onClose={handleClose} title="Record supplier payment"
      footer={<>
        <Button variant="ghost" size="sm" type="button" onClick={handleClose}>Cancel</Button>
        <Button size="sm" type="button" disabled={saveM.isPending || !form.supplier_id} onClick={handleSubmit}>{saveM.isPending ? <Spinner className="border-white/40 border-t-white" /> : 'Record payment'}</Button>
      </>}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormCompanyField value={formCompanyId} onChange={(id) => { setFormCompanyId(id); setForm((f) => ({ ...f, supplier_id: '', purchase_id: '' })); }} className="sm:col-span-2" />
        <BranchField companyId={targetCompanyId} value={form.location_id} onChange={(v) => setForm((x) => ({ ...x, location_id: v }))} className="sm:col-span-2" hint="The payment comes out of this branch's book." />
        <Field label="Supplier" required error={err('supplier_id')}>
          <Select value={form.supplier_id} onChange={(e) => setForm((f) => ({ ...f, supplier_id: e.target.value, purchase_id: '' }))} className={selectCls}>
            <option value="">Select supplier…</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          {supplier && <span className="mt-1 block text-xs text-muted">You owe: <b className="text-ink">{formatCurrency(owedInfo?.you_owe ?? supplier.outstanding)}</b> · Advance: {formatCurrency(supplier.advance_balance ?? 0)}</span>}
        </Field>
        <Field label="This payment is for" required error={err('payment_for')}>
          <Select
            value={form.payment_for}
            onChange={(e) => { const v = e.target.value; setForm((f) => ({ ...f, payment_for: v, is_advance: v === 'advance', purchase_id: v === 'bill' ? f.purchase_id : '' })); }}
            className={selectCls}
          >
            <option value="bill">A purchase bill</option>
            <option value="outstanding">Outstanding (old balance / on account)</option>
            <option value="advance">Advance (paid before the bill)</option>
          </Select>
        </Field>
        <Field label={form.payment_for === 'bill' ? 'Purchase bill being paid' : 'Purchase bill'} required={form.payment_for === 'bill'} error={err('purchase_id')}>
          <Select value={form.purchase_id} onChange={set('purchase_id')} className={selectCls} disabled={!form.supplier_id || form.payment_for !== 'bill'}>
            <option value="">{form.payment_for === 'bill' ? 'Select a bill' : '— not for one bill —'}</option>
            {grns.map((p) => <option key={p.id} value={p.id}>{p.purchase_no} · bal {formatCurrency(p.balance)}</option>)}
          </Select>
          {(() => {
            const bill = (payables ?? []).find((p) => String(p.id) === String(form.purchase_id));
            return bill ? (
              <span className="mt-1 block text-xs text-muted">
                Bill {formatCurrency(bill.invoice_total)} − paid {formatCurrency(bill.paid)} = <b className="text-ink">{formatCurrency(bill.balance)}</b> left
              </span>
            ) : null;
          })()}
        </Field>
        {owedInfo && (
          <div className="rounded-xl border border-line bg-paper/60 px-3 py-2 text-xs sm:col-span-2">
            <div className="mb-1 font-semibold text-ink">How “You owe” is worked out</div>
            <dl className="space-y-0.5">
              {[
                ['Outstanding from before (supplier page)', owedInfo.opening_balance, '+'],
                [`Purchase bills (${owedInfo.bills_count})`, owedInfo.bills_total, '+'],
                ['Paid to the supplier', owedInfo.paid, '−'],
                ['Advance used on bills', owedInfo.advance_used, '−'],
                ['Goods returned', owedInfo.returned, '−'],
                ['Other corrections', owedInfo.adjustment, owedInfo.adjustment < 0 ? '−' : '+'],
              ].filter(([, v], i) => i < 3 || Math.abs(Number(v)) > 0.005).map(([label, v, sign]) => (
                <div key={label} className="flex justify-between gap-3 text-muted">
                  <dt>{sign} {label}</dt><dd className="tnum">{formatCurrency(Math.abs(Number(v)))}</dd>
                </div>
              ))}
              <div className="mt-1 flex justify-between gap-3 border-t border-line pt-1 font-semibold text-ink">
                <dt>= You owe</dt><dd className="tnum">{formatCurrency(owedInfo.you_owe)}</dd>
              </div>
            </dl>
            {Number(owedInfo.opening_balance) > 0.005 && (
              <div className="mt-1.5 border-t border-dashed border-line pt-1.5 text-muted">
                Outstanding from before: {formatCurrency(owedInfo.opening_balance)} − paid {formatCurrency(Math.max(0, owedInfo.opening_balance - (owedInfo.opening_left ?? owedInfo.opening_balance)))} = <b className="text-ink">{formatCurrency(owedInfo.opening_left ?? owedInfo.opening_balance)}</b> still to pay
                <span className="block">Money paid with “On account / outstanding from before” clears this first, then the oldest bills.</span>
              </div>
            )}
          </div>
        )}
        <Field label="Amount paid" required error={err('amount')}><Input type="number" step="0.01" value={form.amount} onChange={set('amount')} /></Field>
        {!form.is_advance && (
          <Field label="Discount on the final amount (₹)" error={err('discount_amount')}>
            <Input
              type="number" step="0.01" min="0" value={form.discount} placeholder="0.00"
              onChange={(e) => {
                const d = e.target.value;
                // With a bill chosen: the amount to pay becomes the bill balance less the discount.
                const bill = (payables ?? []).find((p) => String(p.id) === String(form.purchase_id));
                setForm((f) => ({ ...f, discount: d, ...(form.payment_for === 'bill' && bill ? { amount: String(Math.max(0, Math.round((Number(bill.balance) - (Number(d) || 0)) * 100) / 100)) } : {}) }));
              }}
            />
            {Number(form.discount) > 0 && (
              <span className="mt-1 block text-xs text-muted">
                Clears <b className="text-ink">{formatCurrency((Number(form.amount) || 0) + Number(form.discount))}</b> of what you owe: {formatCurrency(Number(form.amount) || 0)} paid + {formatCurrency(Number(form.discount))} discount. No cash moves for the discount; it is entered in the accounts.
              </span>
            )}
          </Field>
        )}
        <Field label="Mode" error={err('mode')}>
          <Select value={form.mode} onChange={set('mode')} className={selectCls}>
            <option value="cash">Cash</option><option value="bank">Bank</option><option value="upi">UPI</option><option value="cheque">Cheque</option>
          </Select>
        </Field>
        <Field label="Payment date" required error={err('payment_date')}><Input type="date" value={form.payment_date} onChange={set('payment_date')} /></Field>
        <Field label="Reference (UTR / cheque)" error={err('reference')}><Input value={form.reference} onChange={set('reference')} /></Field>
        <div className="sm:col-span-2"><Field label="Notes" error={err('notes')}><Input value={form.notes} onChange={set('notes')} /></Field></div>
        {form.payment_for === 'advance' && (
          <p className="sm:col-span-2 text-sm text-muted">An <b>advance</b> is kept as the supplier's advance balance and does not reduce what you owe until you use <b>Apply advance</b> on a bill.</p>
        )}
        {form.payment_for === 'outstanding' && (
          <p className="sm:col-span-2 text-sm text-muted">Paid against what you owe. It clears the old balance first, then the oldest bills.</p>
        )}
      </div>
    </Modal>
  );
}

function ApplyAdvanceModal({ open, onClose, prefill, filterCompanyId, companyParams }) {
  const queryClient = useQueryClient();
  const { formCompanyId, setFormCompanyId, targetCompanyId, companyRequest } = useFormCompany(prefill?.company_id || filterCompanyId);
  const [form, setForm] = useState({ supplier_id: '', purchase_id: '', amount: '' });
  const [errors, setErrors] = useState({});
  const [applied, setApplied] = useState(null);

  const { data: formData } = useQuery({
    queryKey: ['payment-form-data', targetCompanyId],
    queryFn: () => api.get('/supplier-payments/form-data', { params: {}, ...companyRequest() }).then((r) => r.data.data),
    enabled: open && Boolean(targetCompanyId),
  });
  const { data: payables } = useQuery({
    queryKey: ['payables', 'advance', targetCompanyId, form.supplier_id],
    queryFn: () => api.get('/supplier-payments/payables', { params: { supplier_id: form.supplier_id }, ...companyRequest() }).then((r) => r.data.data.payables),
    enabled: open && Boolean(form.supplier_id) && Boolean(targetCompanyId),
  });

  if (open && prefill && applied !== prefill.key) {
    const available = Number(prefill.advance_balance ?? 0);
    const due = Number(prefill.balance ?? 0);
    const applyAmt = available > 0 && due > 0 ? Math.min(available, due) : (available || due);
    if (prefill.company_id) setFormCompanyId(String(prefill.company_id));
    setForm({
      supplier_id: String(prefill.supplier_id || ''),
      purchase_id: prefill.purchase_id ?? '',
      amount: applyAmt ? String(applyAmt) : '',
    });
    setApplied(prefill.key);
  }

  const saveM = useMutation({
    mutationFn: () => {
      const party = (formData?.suppliers ?? []).find((s) => String(s.id) === String(form.supplier_id));
      return api.post('/supplier-payments/apply-advance', {
        supplier_id: form.supplier_id,
        purchase_id: form.purchase_id,
        amount: Number(form.amount) || 0,
      }, withCompany(targetCompanyId || writeCompanyId(prefill, party, filterCompanyId)));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['supplier-payments'] });
      queryClient.invalidateQueries({ queryKey: ['payables'] });
      queryClient.invalidateQueries({ queryKey: ['payment-form-data'] });
      setForm({ supplier_id: '', purchase_id: '', amount: '' });
      setErrors({});
      setApplied(null);
      onClose();
    },
    onError: (err) => setErrors(err.response?.data?.errors ?? {}),
  });

  const err = (k) => errors[k]?.[0];
  const suppliers = withPrefillParty(formData?.suppliers, prefill, 'supplier_id', 'supplier_name');
  const supplier = suppliers.find((s) => String(s.id) === String(form.supplier_id));
  const grns = (() => {
    const list = [...(payables ?? [])].filter((p) => p.balance > 0);
    if (form.purchase_id && !list.some((p) => String(p.id) === String(form.purchase_id))) {
      list.unshift({ id: form.purchase_id, purchase_no: prefill?.purchase_no || 'Selected bill', balance: Number(prefill?.balance ?? 0) });
    }
    return list;
  })();
  const availableAdvance = Number(supplier?.advance_balance ?? prefill?.advance_balance ?? 0);
  const maxApply = Math.min(availableAdvance, Number(grns.find((p) => String(p.id) === String(form.purchase_id))?.balance ?? availableAdvance));

  return (
    <Modal open={open} onClose={onClose} title="Apply supplier advance"
      footer={<>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" disabled={saveM.isPending || !form.supplier_id || !form.purchase_id || availableAdvance <= 0} onClick={() => saveM.mutate()}>{saveM.isPending ? <Spinner className="border-white/40 border-t-white" /> : 'Apply advance'}</Button>
      </>}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormCompanyField value={formCompanyId} onChange={(id) => { setFormCompanyId(id); setForm((f) => ({ ...f, supplier_id: '', purchase_id: '' })); }} className="sm:col-span-2" />
        <Field label="Supplier" required error={err('supplier_id')}>
          <Select value={form.supplier_id} onChange={(e) => setForm((f) => ({ ...f, supplier_id: e.target.value, purchase_id: '' }))} className={selectCls}>
            <option value="">Select supplier…</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          {supplier && <span className="mt-1 block text-xs text-muted">Available advance: {formatCurrency(availableAdvance)}</span>}
        </Field>
        <Field label="Purchase bill" required error={err('purchase_id')}>
          <Select value={form.purchase_id} onChange={(e) => setForm((f) => ({ ...f, purchase_id: e.target.value }))} className={selectCls} disabled={!form.supplier_id}>
            <option value="">Select bill…</option>
            {grns.map((p) => <option key={p.id} value={p.id}>{p.purchase_no} · bal {formatCurrency(p.balance)}</option>)}
          </Select>
        </Field>
        <Field label="Amount" required error={err('amount')}>
          <Input type="number" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />
          {maxApply > 0 && <span className="mt-1 block text-xs text-muted">Up to {formatCurrency(maxApply)}</span>}
        </Field>
      </div>
    </Modal>
  );
}

export default function PaymentsList() {
  const { activeCompany, can } = useAuth();
  const { filterCompanyId, companyParams, companyHint, Filter } = useCompanyFilter();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState('payables');
  const [modal, setModal] = useState(false);
  const [advanceModal, setAdvanceModal] = useState(false);
  const [prefill, setPrefill] = useState(null);
  const location = useLocation();
  const navigate = useNavigate();

  // Opened from a purchase's "Pay" link — prefill supplier/GRN/amount.
  useEffect(() => {
    if (location.state?.prefill) {
      setPrefill(location.state.prefill);
      setModal(true);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.state, location.pathname, navigate]);

  const payablesQ = useQuery({
    queryKey: ['payables', activeCompany?.id, filterCompanyId, 'all'],
    queryFn: () => api.get('/supplier-payments/payables', { params: companyParams }).then((r) => r.data.data.payables),
    enabled: Boolean(activeCompany) && tab === 'payables',
  });
  const lf = useListFilters();
  const historyQ = useQuery({
    queryKey: ['supplier-payments', activeCompany?.id, filterCompanyId, lf.key],
    queryFn: () => api.get('/supplier-payments', { params: { ...companyParams, ...lf.params } }).then((r) => r.data),
    enabled: Boolean(activeCompany) && tab === 'history',
  });
  // Payment history is read-only (no delete / void button).

  const rowPrefill = (row) => ({
    key: row.id,
    supplier_id: row.supplier_id,
    supplier_name: row.supplier_name,
    purchase_id: row.id,
    purchase_no: row.purchase_no,
    balance: row.balance,
    company_id: row.company_id,
    advance_balance: row.advance_balance,
    outstanding: row.outstanding,
  });
  const openRecord = (row) => { setPrefill(row ? rowPrefill(row) : null); setModal(true); };
  const payables = payablesQ.data ?? [];
  const history = historyQ.data?.data ?? [];

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Supplier payments</h1>
          <p className="text-sm text-muted">What you owe each supplier, bill by bill{companyHint}.</p>
          <p className="mt-1 text-xs text-muted">
            <b>Record payment</b> = money paid now (for a bill, or as an advance). <b>Apply advance</b> = use money already paid in advance to settle a bill — no new money goes out.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
            <Filter />
          {can('payments.create') && <Button variant="outline" size="sm" onClick={() => { setPrefill(null); setAdvanceModal(true); }}>Apply advance</Button>}
          {can('payments.create') && <Button size="sm" onClick={() => openRecord(null)}><PlusIcon className="size-4" /> Record payment</Button>}
        </div>
      </div>

      <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-line">
        {TABS.map((t) => (
          <button key={t.value} onClick={() => setTab(t.value)}
            className={'border-b-2 px-3 py-2 text-sm transition-colors ' + (tab === t.value ? 'border-leaf font-medium text-leaf' : 'border-transparent text-muted hover:text-ink')}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'payables' && (
        <Card className="overflow-hidden">
          {payablesQ.isLoading ? <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
            : payables.length === 0 ? <div className="px-4 py-16 text-center text-sm text-muted">No confirmed purchases to pay.</div>
            : (
              <div className="overflow-x-auto">
                <PagedTable rows={payables}>{(pageRows) => (
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-line text-left text-faint">
                    <th className="microlabel px-4 py-2.5 font-semibold">Purchase bill</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Supplier</th>
                    <th className="microlabel px-4 py-2.5 text-right font-semibold">Invoice</th>
                    <th className="microlabel px-4 py-2.5 text-right font-semibold">Paid</th>
                    <th className="microlabel px-4 py-2.5 text-right font-semibold">Balance</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Due</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Status</th>
                    <th className="microlabel px-4 py-2.5" />
                  </tr></thead>
                  <tbody>
                    {pageRows.map((p) => (
                      <tr key={p.id} className="border-b border-line/60 last:border-0 hover:bg-sidebar/60">
                        <td className="tnum px-4 py-2.5 text-xs">
                          <Link to={`/purchases/${p.id}${p.company_id ? `?company_id=${p.company_id}` : ''}`} className="font-medium text-leaf hover:underline" title="Open this purchase bill">{p.purchase_no}</Link>
                        </td>
                        <td className="px-4 py-2.5 font-medium">{p.supplier_name}</td>
                        <td className="tnum px-4 py-2.5 text-right">{formatCurrency(p.invoice_total)}</td>
                        <td className="tnum px-4 py-2.5 text-right text-muted">{formatCurrency(p.paid)}</td>
                        <td className="tnum px-4 py-2.5 text-right font-medium">{formatCurrency(p.balance)}</td>
                        <td className="px-4 py-2.5 text-muted">{p.due_date ? formatDate(p.due_date) : '—'}</td>
                        <td className="px-4 py-2.5"><Badge tone={payStatusTone[p.status] ?? 'default'}>{p.status}</Badge></td>
                        <td className="px-4 py-2.5 text-right">
                          {p.balance > 0 && can('payments.create') && (
                            <div className="flex justify-end gap-1">
                              {Number(p.advance_balance ?? 0) > 0 && (
                                <Button variant="outline" size="sm" onClick={() => { setPrefill(rowPrefill(p)); setAdvanceModal(true); }}>Apply advance</Button>
                              )}
                              <Button variant="outline" size="sm" onClick={() => openRecord(p)}>Pay</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                )}</PagedTable>
              </div>
            )}
        </Card>
      )}

      {tab === 'history' && (
        <ListToolbar lf={lf} withLocation companyParams={companyParams} placeholder={'Search payment no., reference or supplier…'}
          onExport={() => exportList({ url: '/supplier-payments', params: { ...companyParams, ...lf.filters }, filename: 'supplier-payments', columns: [['Payment no', (r) => r.payment_no], ['Date', (r) => r.payment_date], ['Supplier', (r) => r.supplier_name], ['Paid for', (r) => PAID_FOR_LABEL[r.payment_for] ?? ''], ['Purchase no', (r) => r.purchase_no], ['Amount', (r) => r.amount], ['Mode', (r) => r.mode], ['Reference', (r) => r.reference], ['Advance', (r) => r.is_advance ? "yes" : "no"]] })} />
      )}
      {tab === 'history' && (
        <Card className="overflow-hidden">
          {historyQ.isLoading ? <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
            : history.length === 0 ? <div className="px-4 py-16 text-center text-sm text-muted">{lf.active ? 'Nothing matches these filters.' : 'No payments recorded yet.'}</div>
            : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-line text-left text-faint">
                    <th className="microlabel px-4 py-2.5 font-semibold">No.</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Date</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Supplier</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Paid for</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Purchase bill</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Mode</th>
                    <th className="microlabel px-4 py-2.5 font-semibold">Reference</th>
                    <th className="microlabel px-4 py-2.5 text-right font-semibold">Amount</th>
                  </tr></thead>
                  <tbody>
                    {history.map((p) => (
                      <tr key={p.id} className="border-b border-line/60 last:border-0 hover:bg-sidebar/60">
                        <td className="tnum px-4 py-2.5 text-xs">{p.payment_no}</td>
                        <td className="px-4 py-2.5 text-muted">{formatDate(p.payment_date)}</td>
                        <td className="px-4 py-2.5 font-medium">{p.supplier_name}</td>
                        <td className="px-4 py-2.5"><Badge tone={p.payment_for === 'advance' ? 'warning' : p.payment_for === 'bill' ? 'active' : 'inactive'}>{PAID_FOR_LABEL[p.payment_for] ?? '—'}</Badge></td>
                        <td className="tnum px-4 py-2.5 text-xs text-muted">
                          {p.purchase_id && p.purchase_no
                            ? <Link to={`/purchases/${p.purchase_id}${p.company_id ? `?company_id=${p.company_id}` : ''}`} className="font-medium text-leaf hover:underline" title="Open this purchase bill">{p.purchase_no}</Link>
                            : (p.purchase_no ?? '—')}
                        </td>
                        <td className="px-4 py-2.5"><Badge tone={p.is_advance ? 'warning' : p.applied_from_advance ? 'info' : 'info'}>{p.is_advance ? 'advance' : p.applied_from_advance ? 'applied' : p.mode}</Badge></td>
                        <td className="px-4 py-2.5 text-muted">{p.reference || '—'}</td>
                        <td className="tnum px-4 py-2.5 text-right font-medium">{formatCurrency(p.amount)}</td>

                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        {!historyQ.isLoading && <div className="border-t border-line px-3"><Pagination meta={historyQ.data?.meta} onPage={lf.setPage} onPerPage={lf.setPerPage} /></div>}
        </Card>
      )}

      <RecordPaymentModal open={modal} onClose={() => { setModal(false); setPrefill(null); }} prefill={prefill} filterCompanyId={filterCompanyId} companyParams={companyParams} />
      <ApplyAdvanceModal open={advanceModal} onClose={() => { setAdvanceModal(false); setPrefill(null); }} prefill={advanceModal ? prefill : null} filterCompanyId={filterCompanyId} companyParams={companyParams} />
    </div>
  );
}
