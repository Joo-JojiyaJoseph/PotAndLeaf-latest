import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon, Squares2X2Icon, FolderOpenIcon, WrenchScrewdriverIcon, ClipboardDocumentCheckIcon, DocumentTextIcon, ReceiptPercentIcon, UsersIcon, CalendarDaysIcon, BanknotesIcon, ChartBarIcon, CheckCircleIcon, ClockIcon, CurrencyRupeeIcon, WalletIcon, PencilSquareIcon, PlayIcon, PlusIcon, PrinterIcon, TrashIcon, ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useToast } from '../../lib/toast';
import { useConfirm } from '../../lib/confirm';
import { apiMessage } from '../../lib/formErrors';
import SearchSelect from '../../components/SearchSelect';
import { Badge, Button, Card, Field, Input, Modal, Select, Spinner, StatCard, Textarea } from '../../components/ui';
import { classNames, formatCurrency, formatDate, todayISO } from '../../lib/format';
import { estimateFigures } from '../../lib/landscapeCalc';
import { printLandscapeEstimate, printLandscapeFinalBill, printLandscapeReport, printLandscapeWorkOrder } from '../../lib/landscapePrint';
import { formatArea } from '../../lib/area';
import { shrinkImage } from '../../lib/shrinkImage';
import { AmountRows, AreaField, FinalBillFields, PaymentsCard, ProjectDayPanel, SignCard, billLinesOf } from './LandscapeExtras';
import { BarTitle, Empty, Panel, SumRow, TONES } from './LandscapeUi';

const STATUS_LABEL = { enquiry: 'Enquiry', quoted: 'Quoted', approved: 'Approved', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };
const STATUS_TONE = { enquiry: 'info', quoted: 'warning', approved: 'info', in_progress: 'warning', completed: 'active', cancelled: 'blocked' };
const EST_TONE = { draft: 'default', sent: 'warning', approved: 'active', superseded: 'inactive', rejected: 'blocked' };
const ROLE = { brought: 'Brought the work', worked: 'Worked on it', supervised: 'Supervised' };
const BASIS = { profit: '% of profit', value: '% of work value (ex-GST)', fixed: 'Fixed amount' };
const TABS = [['overview', 'Overview'], ['estimate', 'Quotations'], ['work', 'Work'], ['payments', 'Payments'], ['order', 'Documents'], ['report', 'Profit & commission']];
/** Icon, page title and one line of help for each tab. */
const TAB_INFO = {
  overview: [Squares2X2Icon, 'Project overview', 'Where the job stands and what to do next'],
  estimate: [DocumentTextIcon, 'Quotations', 'Price the job, send it and note the customer’s answer'],
  work: [WrenchScrewdriverIcon, 'Work', 'Add each day’s work, plants, changes and petty cash'],
  payments: [BanknotesIcon, 'Payments', 'Money received from the customer'],
  order: [FolderOpenIcon, 'Documents', 'Print the quotation, work order and final bill'],
  report: [ChartBarIcon, 'Profit & commission', 'Cost, profit and staff commission'],
};
const blankLine = (kind = 'plant') => ({ kind, product_id: '', name: '', qty: '', unit: 'nos', rate: '' });
const blankEstimate = (p) => ({ area_sqft: p?.current_area_sqft ?? p?.site_area_sqft ?? '', rate_per_sqft: '', planting_cost: '', service_charge: '', other_charge: '', extra_charges: [], gst_percent: '', discount: '', valid_until: '', notes: '', terms: p?.default_quotation_terms ?? '', items: [blankLine()] });

export default function LandscapeProjectDetail() {
  const { id } = useParams();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [tab, setTab] = useState(null);
  const [newSignal, setNewSignal] = useState(0);
  const [finishOpen, setFinishOpen] = useState(false);
  const q = useQuery({ queryKey: ['landscape-project', id], queryFn: () => api.get(`/landscape/projects/${id}`).then((r) => r.data.data) });
  const d = q.data;
  const put = (res) => { qc.setQueryData(['landscape-project', id], res.data.data); qc.invalidateQueries({ queryKey: ['landscape'] }); if (res.data.message) toast.success(res.data.message); };
  const fail = (e) => toast.error(apiMessage(e, 'Something went wrong.'));
  const act = (fn) => useMutation({ mutationFn: fn, onSuccess: put, onError: fail });

  const sendM = act((eid) => api.post(`/landscape/estimates/${eid}/send`));
  const approveM = act((eid) => api.post(`/landscape/estimates/${eid}/approve`));
  const delEstM = act((eid) => api.delete(`/landscape/estimates/${eid}`));
  const startM = act(() => api.post(`/landscape/projects/${id}/start`));
  const completeM = act(({ note, bill, details }) => api.post(`/landscape/projects/${id}/complete`, {
    completion_note: note || null,
    completion_details: details ?? undefined,
    bill_lines: (bill?.bill_lines ?? []).filter((l) => Number(l.amount) > 0).map((l) => ({ kind: l.kind, label: l.label, amount: Number(l.amount) })),
  }));
  const delEntryM = act((eid) => api.delete(`/landscape/entries/${eid}`));
  const delComM = act((cid) => api.delete(`/landscape/commissions/${cid}`));
  const payComM = act((cid) => api.post(`/landscape/commissions/${cid}/pay`));

  const approved = useMemo(() => d?.estimates?.find((e) => e.id === d.project.approved_estimate_id), [d]);
  useEffect(() => { if (d && tab === null) setTab('overview'); }, [d, tab]);
  if (q.isLoading) return <div className="flex justify-center py-24"><Spinner className="size-6" /></div>;
  if (!d) {
    const code = q.error?.response?.status;
    const why = code === 404 ? 'This project is not in the company you have selected, or it was deleted. Switch company at the top, or open it from the Landscape Projects list.'
      : code === 403 ? 'You do not have permission to open landscape projects.'
      : apiMessage(q.error, 'The project could not be loaded.');
    return (
      <div className="space-y-3 p-6 text-sm">
        <div className="font-medium text-ink">{code === 404 ? 'Project not found.' : 'Could not open this project.'}</div>
        <p className="text-muted">{why}{code ? ` (error ${code})` : ''}</p>
        <div className="flex gap-2"><Button size="sm" onClick={() => q.refetch()}>Try again</Button><Link to="/landscape"><Button size="sm" variant="ghost">Back to projects</Button></Link></div>
      </div>
    );
  }
  const p = d.project;
  const live = (d.estimates ?? []).find((e) => e.status !== 'superseded');
  const approveAsk = async (e) => { if (await confirm({ title: `Approve ${e.estimate_no}?`, message: `Client agreed to ${formatCurrency(e.total)}. A work order is made.`, confirmLabel: 'Approve' })) approveM.mutate(e.id); };
  const go = (t) => { setTab(t); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const closed = ['completed', 'cancelled'].includes(p.status);
  const ctx = { company: d.company, project: p, estimate: approved ?? d.estimates?.[0] };
  // The client said no and no newer quotation replaced it: show only that.
  const rejected = !p.approved_estimate_id && live?.status === 'rejected';

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <div className="overflow-hidden rounded-3xl border border-line bg-white shadow-sm">
        <div className="green-pattern h-2.5" />
        <div className="flex flex-wrap items-center justify-between gap-4 p-4 sm:px-5">
          <div className="flex min-w-0 items-center gap-4">
            <Link to="/landscape" aria-label="Back to projects" className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line text-muted hover:bg-[#F4F8E8] hover:text-ink"><ArrowLeftIcon className="size-4" /></Link>
            <div className="size-16 shrink-0 overflow-hidden rounded-2xl bg-leaf-soft">{p.cover ? <img src={p.cover} alt="" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center text-2xl">🌿</span>}</div>
            <div className="min-w-0">
              <h1 className="truncate text-xl font-semibold tracking-tight">{p.title}</h1>
              <p className="truncate text-sm text-muted">{p.customer_name || 'No customer'} • {p.location}</p>
              <p className="truncate text-xs text-faint">{p.project_no} · {p.service}{p.customer_phone ? ` · ${p.customer_phone}` : ''}</p>
            </div>
          </div>
          <Badge tone={rejected ? 'blocked' : STATUS_TONE[p.status] ?? 'default'}>{rejected ? 'Rejected' : STATUS_LABEL[p.status] ?? p.status}</Badge>
        </div>
        {!rejected && <Kpis d={d} live={live} />}
      </div>

      {rejected ? <RejectedCard d={d} estimate={live} put={put} fail={fail} /> : <>
      <Card className="p-1.5">
        <div className="flex gap-1 overflow-x-auto">
          {TABS.map(([k, l]) => {
            const Icon = TAB_INFO[k][0];
            const count = k === 'estimate' ? (d.estimates ?? []).filter((e) => e.status !== 'superseded').length : k === 'payments' ? (d.payments ?? []).filter((x) => x.status !== 'cancelled').length : k === 'work' ? new Set((d.entries ?? []).map((e) => e.work_date)).size : 0;
            return (
              <button key={k} type="button" onClick={() => setTab(k)} className={classNames('flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors', tab === k ? 'bg-[#647A24] text-white shadow-sm' : 'text-muted hover:bg-[#F4F8E8] hover:text-[#54681D]')}>
                <Icon className="size-4" />{l}
                {count > 0 && <span className={classNames('rounded-full px-1.5 text-[11px] font-medium', tab === k ? 'bg-white/25 text-white' : 'bg-[#EAF2D3] text-[#647A24]')}>{count}</span>}
              </button>
            );
          })}
          {tab && TAB_INFO[tab] && <span className="ml-auto hidden self-center pr-4 text-xs text-muted xl:block">{TAB_INFO[tab][2]}</span>}
        </div>
      </Card>


      {tab === 'overview' && (
        <div className="grid gap-5 lg:grid-cols-3">
          <div className="space-y-5 lg:col-span-2">
            {p.status === 'completed' && <FinalBill d={d} ctx={ctx} />}
            <Journey d={d} live={live} ctx={ctx} busy={sendM.isPending || approveM.isPending}
              onMake={() => { go('estimate'); setNewSignal((n) => n + 1); }} onSend={() => sendM.mutate(live.id)} onApprove={() => approveAsk(live)} onGo={go} onDay={() => go('work')} onFinish={() => { go('work'); setFinishOpen(true); }} />
            <Card className="p-4">
              <div className="mb-3 text-sm font-semibold">Project summary</div>
              <dl className="divide-y divide-line/60 text-sm">
                <div className="flex justify-between py-2"><dt className="text-muted">Site area</dt><dd className="font-medium">{(p.current_area_sqft ?? p.site_area_sqft) ? formatArea(p.current_area_sqft ?? p.site_area_sqft) : '—'}</dd></div>
                <div className="flex justify-between py-2"><dt className="text-muted">Customer</dt><dd className="text-right font-medium">{p.customer_name || '—'}{p.customer_phone ? <span className="block text-xs font-normal text-muted">{p.customer_phone}</span> : null}</dd></div>
                <div className="flex justify-between py-2"><dt className="text-muted">Service</dt><dd className="font-medium">{p.service}</dd></div>
                <div className="flex justify-between py-2"><dt className="text-muted">Branch</dt><dd className="font-medium">{p.location}</dd></div>
                <div className="flex justify-between py-2"><dt className="text-muted">Work dates</dt><dd className="font-medium">{p.start_date ? `${formatDate(p.start_date)}${p.end_date ? ` – ${formatDate(p.end_date)}` : ''}` : (p.visit_date ? `Site visit ${formatDate(p.visit_date)}` : '—')}</dd></div>
                <div className="flex justify-between py-2"><dt className="text-muted">Lead source</dt><dd className="font-medium">{p.lead_source || '—'}</dd></div>
                <div className="flex justify-between py-2"><dt className="text-muted">Work order</dt><dd className="font-medium">{p.work_order_no || '—'}</dd></div>
              </dl>
            </Card>
            <Card className="p-4">
              <div className="mb-2 text-sm font-semibold">Site details</div>
              <div className="text-sm">{p.site_address || 'No site address yet.'}</div>
              {p.site_address && <a className="mt-1 inline-block text-xs font-medium text-leaf hover:underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.site_address)}`}>Open in Google Maps</a>}
              {p.visit_date && <div className="mt-1 text-xs text-muted">Site visit: {formatDate(p.visit_date)}</div>}
            </Card>
            <EnquiryCard d={d} id={id} put={put} fail={fail} closed={closed} />
          </div>
          <div className="space-y-5">
            <QuickActions d={d} live={live} approved={approved} ctx={ctx} onGo={go} onStart={() => go('work')} />
            <ActivityCard d={d} live={live} />
          </div>
        </div>
      )}

      {tab === 'estimate' && (
        <EstimateTab newSignal={newSignal} d={d} id={id} closed={closed} locked={Boolean(p.approved_estimate_id)} put={put} fail={fail} ctx={ctx}
          onSend={(e) => sendM.mutate(e.id)} onApprove={approveAsk}
          onDelete={async (e) => { if (await confirm({ title: 'Delete this draft?', message: e.estimate_no, confirmLabel: 'Delete' })) delEstM.mutate(e.id); }} busy={sendM.isPending || approveM.isPending} />
      )}
      {tab === 'order' && <DocumentsTab d={d} live={live} approved={approved} ctx={ctx} />}
      {tab === 'order' && <OrderTab d={d} id={id} approved={approved} put={put} fail={fail} ctx={ctx} onStart={() => startM.mutate()} />}
      {tab === 'work' && (
        <div className="space-y-4">
          <SignCard d={d} put={put} fail={fail} />
          {p.status === 'completed' && <FinalBill d={d} ctx={ctx} />}
          {['approved', 'in_progress'].includes(p.status) && <ProjectDayPanel projectId={p.id} />}
          <PlantCheck rows={d.plant_check ?? []} />
          <DailyTab finishOpen={finishOpen} setFinishOpen={setFinishOpen} d={d} onDelete={(e) => delEntryM.mutate(e.id)} onComplete={(note, bill, details) => completeM.mutate({ note, bill, details })} put={put} fail={fail} ctx={ctx} />
        </div>
      )}
      {tab === 'payments' && <div className="grid items-start gap-4 xl:grid-cols-3"><div className="xl:col-span-2"><PaymentsCard d={d} put={put} fail={fail} ctx={ctx} /></div><PaySummary d={d} live={live} /></div>}
      {tab === 'report' && <ReportTab d={d} id={id} put={put} fail={fail} ctx={ctx} onDeleteCom={(c) => delComM.mutate(c.id)} onPay={(c) => payComM.mutate(c.id)} />}
      </>}
    </div>
  );
}

/** All that a rejected project shows. A new revision reopens it. */
function RejectedCard({ d, estimate, put, fail }) {
  const reviseM = useMutation({ mutationFn: () => api.post(`/landscape/estimates/${estimate.id}/revise`), onSuccess: put, onError: fail });
  return (
    <Card className="border-danger/40 p-6">
      <div className="text-lg font-semibold text-danger">Rejected by the client</div>
      <p className="mt-1 text-sm text-muted">Quotation {estimate.estimate_no}{estimate.revision > 1 ? ` · revision ${estimate.revision}` : ''} · {formatCurrency(estimate.total)}{estimate.rejected_at ? ` · rejected on ${formatDate(estimate.rejected_at)}` : ''}</p>
      <p className="mt-3 text-sm"><span className="text-muted">Reason: </span>{estimate.reject_reason || 'Not given'}</p>
      {d.can.manage && d.project.status !== 'cancelled' && <Button size="sm" variant="outline" className="mt-4" disabled={reviseM.isPending} onClick={() => reviseM.mutate()}>Make a new revision</Button>}
    </Card>
  );
}

/** Quoted quantity against the plants really taken, plant by plant. */
function PlantCheck({ rows }) {
  if (!rows.length) return null;
  const n = (v) => Number(v).toLocaleString('en-IN');
  const status = (r) => {
    if (r.difference > 0) return ['warning', `${n(r.difference)} more than quoted`];
    if (r.difference < 0) return ['info', `${n(-r.difference)} less than quoted`];
    return ['active', 'Matches'];
  };
  return (
    <Card className="overflow-hidden">
      <div className="px-4 py-3">
        <div className="text-sm font-semibold">Plant check: quoted and actually taken</div>
        <p className="text-xs text-muted">Taken = issued − returned. Extra plants are not added to the bill by themselves; record a change for that.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-y border-line bg-[#FAFCF4] text-left text-xs text-muted">{['Plant', 'Quoted', 'Issued', 'Returned', 'Taken', 'Check'].map((h) => <th key={h} className="px-4 py-2">{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name} className="border-b border-line/60 last:border-0">
                <td className="px-4 py-2 font-medium">{r.name}</td>
                <td className="tnum px-4 py-2">{n(r.quoted)}</td>
                <td className="tnum px-4 py-2">{n(r.issued)}</td>
                <td className="tnum px-4 py-2">{n(r.returned)}{r.pending > 0 ? <span className="block text-xs text-muted">{n(r.pending)} waiting</span> : null}</td>
                <td className="tnum px-4 py-2 font-semibold">{n(r.net)}</td>
                <td className="px-4 py-2"><Badge tone={status(r)[0]}>{status(r)[1]}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** What the customer asked for at the enquiry, with the 2D / 3D plan pictures. */

function EnquiryCard({ d, id, put, fail, closed }) {
  const p = d.project;
  const uploadM = useMutation({
    mutationFn: async (file) => { const fd = new FormData(); fd.append('file', await shrinkImage(file)); return api.post(`/landscape/projects/${id}/plan-files`, fd, { headers: { 'Content-Type': 'multipart/form-data' } }); },
    onSuccess: put,
    onError: (e) => {
      const st = e?.response?.status;
      const known = e?.response?.data?.errors || e?.response?.data?.message;
      if (known) fail(e);
      else if (st === 413) fail({ response: { data: { message: 'The file is too big for the server. Try a smaller picture.' } } });
      else if (!e?.response) fail({ response: { data: { message: 'Could not reach the server. Check the connection and try again.' } } });
      else fail({ response: { data: { message: `The picture could not be saved (server error ${st}). Try a smaller picture or a PDF.` } } });
    },
  });
  const removeM = useMutation({ mutationFn: (path) => api.delete(`/landscape/projects/${id}/plan-files`, { data: { path } }), onSuccess: put, onError: fail });
  const files = p.plan_files ?? [];
  const nothing = !p.lead_source && (!p.plan_type || p.plan_type === 'none') && !p.requirements && !p.items_needed && !files.length;
  const [show, setShow] = useState(!['in_progress', 'completed'].includes(p.status));
  if (nothing && (closed || !d.can.manage)) return null;
  if (!show) return <button type="button" onClick={() => setShow(true)} className="flex w-full items-center justify-between rounded-2xl border border-line bg-white px-4 py-2.5 text-left text-sm font-semibold text-muted hover:text-ink"><span>Enquiry details</span><span className="text-xs font-normal">Show</span></button>;
  return (
    <Card className="p-4">
      <div className="mb-2 flex items-center justify-between text-sm font-semibold"><span>Enquiry details</span>{['in_progress', 'completed'].includes(p.status) && <button type="button" className="text-xs font-normal text-muted hover:text-ink" onClick={() => setShow(false)}>Hide</button>}</div>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <div><div className="microlabel text-faint">Lead source</div>{p.lead_source || '—'}</div>
        <div><div className="microlabel text-faint">Plan wanted</div>{p.plan_type_label || 'No plan'}</div>
        <div className="sm:col-span-2"><div className="microlabel text-faint">Customer requirement</div><div className="whitespace-pre-line">{p.requirements || '—'}</div></div>
        <div className="sm:col-span-2"><div className="microlabel text-faint">Plants / items asked for</div><div className="whitespace-pre-line">{p.items_needed || '—'}</div></div>
      </div>
      <div className="mt-3">
        <div className="microlabel mb-1 text-faint">Plan pictures (2D / 3D) and files</div>
        <div className="flex flex-wrap gap-3">
          {files.map((f) => {
            const isImg = /\.(jpe?g|png|webp|gif)$/i.test(f.name || f.path || '');
            return (
              <div key={f.path} className="group relative w-32 overflow-hidden rounded-xl border border-line bg-paper text-xs">
                <a href={f.url} target="_blank" rel="noreferrer" title={f.name} className="block">
                  {isImg ? <img src={f.url} alt={f.name} className="h-24 w-full object-cover" loading="lazy" /> : <span className="flex h-24 items-center justify-center text-2xl text-muted">PDF</span>}
                  <span className="block truncate px-2 py-1 text-leaf">{f.name}</span>
                </a>
                {d.can.manage && !closed && <button type="button" aria-label="Remove file" className="absolute right-1 top-1 rounded-full bg-white/90 px-1.5 text-muted shadow hover:text-danger" disabled={removeM.isPending} onClick={() => removeM.mutate(f.path)}>×</button>}
              </div>
            );
          })}
          {!files.length && <span className="text-xs text-muted">None added yet.</span>}
        </div>
        {d.can.manage && !closed && (
          <label className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded-xl border border-line px-3 py-1.5 text-xs font-medium hover:bg-paper">
            <PlusIcon className="size-4" /> {uploadM.isPending ? 'Uploading…' : 'Add picture or PDF'}
            <input type="file" accept="image/*,application/pdf" className="hidden" disabled={uploadM.isPending} onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadM.mutate(f); e.target.value = ''; }} />
          </label>
        )}
      </div>
    </Card>
  );
}

function Kpis({ d, live }) {
  const p = d.project;
  const value = d.report?.contract_value || live?.total || p.quoted_amount || 0;
  const received = d.report?.advance_received ?? p.advance_received ?? 0;
  const show = d.can.finance && p.approved_estimate_id;
  const approvedJob = Boolean(p.approved_estimate_id);
  const cells = [
    ['blue', CurrencyRupeeIcon, approvedJob ? 'Job value' : 'Quoted amount', value],
    ...(approvedJob ? [['green', BanknotesIcon, 'Received', received], ['amber', ClockIcon, 'To collect', value - received]] : []),
    ...(show ? [['rose', WalletIcon, 'Cost so far', d.report?.actual_cost], ['violet', ChartBarIcon, 'Profit so far', d.report?.profit]] : []),
  ];
  return (
    <div className={classNames('grid grid-cols-2 divide-line border-t border-line bg-[#FAFCF4] sm:divide-x', show ? 'lg:grid-cols-5' : approvedJob ? 'lg:grid-cols-3' : 'lg:grid-cols-1')}>
      {cells.map(([tone, Icon, label, v]) => (
        <div key={label} className="flex items-center gap-3 px-5 py-3">
          <span className={classNames('flex size-9 shrink-0 items-center justify-center rounded-full', TONES[tone].chip)}><Icon className="size-4" /></span>
          <div className="min-w-0"><div className="truncate text-xs text-muted">{label}</div><div className="tnum truncate text-base font-semibold">{formatCurrency(v)}</div></div>
        </div>
      ))}
    </div>
  );
}

/** The whole job in six plain steps: what is done, what to do now, what comes next. */
function Journey({ d, live, ctx, busy, onMake, onSend, onApprove, onGo, onFinish, onDay }) {
  const p = d.project;
  const can = d.can.manage;
  const st = p.status;
  if (st === 'cancelled') return <Card className="p-4 text-sm text-danger">This project was cancelled.</Card>;
  const afterQuote = ['approved', 'in_progress', 'completed'].includes(st);
  const sent = afterQuote || (live && ['sent', 'rejected'].includes(live.status));
  const signed = afterQuote && (p.signed_at || ['in_progress', 'completed'].includes(st));
  const done = [true, Boolean(sent), afterQuote, Boolean(signed), st === 'completed', false];
  const now = done.findIndex((x) => !x);
  const Btn = ({ children, ...r }) => <Button size="sm" {...r}>{children}</Button>;
  const reject = live?.status === 'rejected';
  const steps = [
    { t: 'Enquiry received', w: 'The customer asked for a quote. The site details are saved.', date: p.created_at, act: null },
    { t: 'Prepare and send the quotation', w: 'Price the job (area, plants, charges), then print it or send it on WhatsApp.', date: live?.sent_at?.slice(0, 10), view: 'estimate',
      act: can && (!live ? <Btn onClick={onMake}><PlusIcon className="size-4" /> Make quotation</Btn> : <><Btn variant="outline" onClick={() => printLandscapeEstimate({ ...ctx, estimate: live })}><PrinterIcon className="size-4" /> Print</Btn><Btn disabled={busy} onClick={onSend}><ChatBubbleLeftRightIcon className="size-4" /> Send on WhatsApp</Btn></>) },
    { t: reject ? 'Customer asked for changes' : 'Customer decision', w: reject ? (live.reject_reason ? `Reason: ${live.reject_reason}. Revise the price and send it again.` : 'Revise the price and send it again.') : 'Wait for the answer. Press “Customer approved” when they agree. To change the price, edit the quotation.', date: p.approved_on, view: 'estimate',
      act: <>{can && !reject && <Btn disabled={busy} onClick={onApprove}><CheckCircleIcon className="size-4" /> Customer approved</Btn>}<Btn variant="outline" onClick={() => onGo('estimate')}>{reject ? 'Revise quotation' : 'Open quotation'}</Btn></> },
    { t: 'Work order and signature', w: 'Print the work order, get the customer’s signature on paper, then tick “Customer signed”. Work cannot start before this.', date: p.signed_at?.slice(0, 10), view: 'order',
      act: <><Btn onClick={() => onGo('order')}><PrinterIcon className="size-4" /> Open work order</Btn>{can && <Btn variant="outline" onClick={() => onGo('payments')}><BanknotesIcon className="size-4" /> Add advance</Btn>}</> },
    { t: 'Do the work', w: 'Each day add what was done: workers, plants sent, changes, payments and petty cash. Press “Work finished” on the last day.', date: p.completed_at, view: 'work',
      act: can && <>{<Btn onClick={onDay}><PlayIcon className="size-4" /> {st === 'approved' ? 'Start work — day 1' : 'Add today’s work'}</Btn>}{st === 'in_progress' && <Btn variant="outline" onClick={onFinish}>Work finished</Btn>}</> },
    { t: 'Final bill and profit', w: 'Print the final bill, collect the balance, and see profit and staff commission.', date: null, view: 'report',
      act: <><Btn variant="outline" onClick={() => printLandscapeFinalBill({ ...ctx, report: d.report, changes: d.changes, payments: d.payments })}><PrinterIcon className="size-4" /> Print final bill</Btn><Btn onClick={() => onGo('report')}>Open profit &amp; commission</Btn></> },
  ];
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-line px-5 py-3"><div className="text-sm font-semibold">Project journey</div><div className="text-xs text-muted">{done.filter(Boolean).length} of 5 steps done</div></div>
      <ol className="px-5 py-4">
        {steps.map((x, i) => {
          const isDone = done[i];
          const current = i === now;
          return (
            <li key={x.t} className="relative flex gap-4 pb-5 last:pb-0">
              {i < steps.length - 1 && <span className={classNames('absolute left-[17px] top-9 h-[calc(100%-2.25rem)] w-0.5', isDone ? 'bg-[#8EA53F]' : 'bg-line')} />}
              <span className={classNames('z-10 flex size-9 shrink-0 items-center justify-center rounded-full text-sm font-semibold', isDone ? 'bg-[#8EA53F] text-white' : current ? 'bg-[#647A24] text-white ring-4 ring-[#8EA53F]/25' : 'border border-line bg-white text-faint')}>{isDone ? '✓' : i + 1}</span>
              <div className={classNames('min-w-0 flex-1 rounded-xl', current && 'border border-[#8EA53F]/40 bg-[#F4F8E8] p-4')}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className={classNames('text-sm font-semibold', !isDone && !current && 'text-muted')}>{x.t}{current && <span className="ml-2 rounded-full bg-[#647A24] px-2 py-0.5 text-[11px] font-medium text-white">Do this now</span>}</div>
                  <div className="flex items-center gap-3 text-xs text-muted">{isDone && x.date ? formatDate(x.date) : null}{isDone && x.view && <button type="button" className="font-medium text-[#647A24] hover:underline" onClick={() => onGo(x.view)}>View</button>}</div>
                </div>
                {(current || !isDone) && <p className="mt-0.5 text-sm text-muted">{x.w}</p>}
                {current && x.act && <div className="mt-3 flex flex-wrap gap-2">{x.act}</div>}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/** The four things people do most, in one box. */
function QuickActions({ d, live, approved, ctx, onGo, onStart }) {
  const p = d.project;
  const can = d.can.manage;
  const Row = ({ icon: Icon, tone = 'green', children, ...r }) => <button type="button" className={classNames('flex w-full items-center gap-3 rounded-xl border bg-gradient-to-r px-4 py-2.5 text-left text-sm font-medium transition hover:shadow-md disabled:opacity-50', TONES[tone].card)} {...r}><span className={classNames('flex size-8 items-center justify-center rounded-lg', TONES[tone].chip)}><Icon className="size-5" /></span>{children}</button>;
  return (
    <Card className="space-y-2 p-4">
      <div className="mb-1 text-sm font-semibold">Quick actions</div>
      {can && ['approved', 'in_progress'].includes(p.status) && <Row icon={PlayIcon} onClick={onStart} disabled={p.status === 'approved' && !p.signed_at}>{p.status === 'approved' ? 'Start work' : "Add today's work"}</Row>}
      {can && p.status !== 'cancelled' && d.project.approved_estimate_id && <Row icon={PlusIcon} tone="violet" onClick={() => onGo('payments')}>Add advance / payment</Row>}
      {approved && <Row icon={PrinterIcon} tone="blue" onClick={() => printLandscapeWorkOrder({ ...ctx, estimate: approved })}>Print work order</Row>}
      {!approved && live && <Row icon={PrinterIcon} tone="blue" onClick={() => printLandscapeEstimate({ ...ctx, estimate: live })}>Print quotation</Row>}
      {d.report?.contract_value > 0 && <Row icon={PrinterIcon} tone="amber" onClick={() => printLandscapeFinalBill({ ...ctx, report: d.report, changes: d.changes, payments: d.payments })}>Print final bill</Row>}
      {p.status === 'approved' && !p.signed_at && <p className="text-xs text-warning">Tick &quot;customer signed&quot; in Documents before starting the work.</p>}
    </Card>
  );
}

/** Latest things that happened on this project, newest first. */
function ActivityCard({ d, live }) {
  const p = d.project;
  const items = [];
  const add = (date, text) => { if (date) items.push([String(date).slice(0, 10), text]); };
  add(p.created_at, 'Enquiry recorded');
  (d.estimates ?? []).forEach((e) => { add(e.sent_at ?? e.created_at, `Quotation ${e.estimate_no} ${e.sent_at ? 'sent' : 'made'}`); add(e.rejected_at, `Quotation ${e.estimate_no} rejected`); });
  add(p.approved_on, `Estimate approved · work order ${p.work_order_no ?? ''}`);
  add(p.signed_at, 'Customer signed the work order');
  add(p.start_date && ['in_progress', 'completed'].includes(p.status) ? p.start_date : null, 'Work started for this project');
  (d.payments ?? []).filter((x) => x.status === 'received').forEach((x) => add(x.paid_on, `Payment received ${formatCurrency(x.amount)} (${x.mode})`));
  (d.movements ?? []).filter((x) => x.status === 'done').forEach((x) => add(x.moved_on, `${x.type === 'return' ? 'Plants returned' : 'Plants sent'}: ${x.product_name}`));
  (d.changes ?? []).forEach((c) => add(c.on, `Change: ${c.item_name || c.kind}${c.new_value ? ` → ${c.new_value}` : ''}`));
  add(p.completed_at, 'Work completed');
  items.sort((a, b) => (a[0] < b[0] ? 1 : -1));
  void live;
  return (
    <Card className="p-4">
      <div className="mb-2 text-sm font-semibold">Recent activity</div>
      {items.length === 0 ? <div className="text-sm text-muted">Nothing yet.</div> : (
        <ul className="space-y-2 text-sm">
          {items.slice(0, 8).map(([dt, t], i) => <li key={i} className="flex gap-2"><span className="mt-1.5 size-2 shrink-0 rounded-full bg-leaf" /><span><span className="text-muted">{formatDate(dt)}</span> — {t}</span></li>)}
        </ul>
      )}
    </Card>
  );
}

/** Everything that can be printed, in one place. */
/** Money at a glance beside the payment list: job value, received, balance and a progress bar. */
function PaySummary({ d, live }) {
  const p = d.project;
  const value = d.report?.contract_value || live?.total || p.quoted_amount || 0;
  const got = d.report?.advance_received ?? p.advance_received ?? 0;
  const left = Math.max(0, value - got);
  const pct = value > 0 ? Math.min(100, Math.round((got / value) * 100)) : 0;
  return (
    <Panel icon={CurrencyRupeeIcon} tone="blue" title="Payment summary" sub="Job value against money received">
      <div className="space-y-3 text-sm">
        <div className="flex items-center justify-between"><span className="text-muted">Job value</span><b className="tnum">{formatCurrency(value)}</b></div>
        <div className="flex items-center justify-between"><span className="text-muted">Received</span><b className="tnum text-[#647A24]">{formatCurrency(got)}</b></div>
        <div className="h-2.5 overflow-hidden rounded-full bg-[#EAF2D3]"><div className="h-full rounded-full bg-[#8EA53F]" style={{ width: `${pct}%` }} /></div>
        <div className="text-right text-xs text-muted">{pct}% received</div>
        <div className="flex items-center justify-between rounded-xl bg-[#F4F8E8] px-3 py-2"><span className="font-medium">Balance to collect</span><b className="tnum">{formatCurrency(left)}</b></div>
      </div>
    </Panel>
  );
}

/** The bill once the work is finished: from the quotation to what is left to collect. */
function FinalBill({ d, ctx }) {
  const r = d.report ?? {};
  const p = d.project;
  const received = Number(r.advance_received) || 0;
  return (
    <Panel icon={ReceiptPercentIcon} tone="amber" title="Final bill" sub={`${p.project_no} · work finished${p.completed_at ? ` on ${formatDate(p.completed_at.slice(0, 10))}` : ''}`}
      right={<Button size="sm" onClick={() => printLandscapeFinalBill({ ...ctx, report: d.report, changes: d.changes, payments: d.payments })}><PrinterIcon className="size-4" /> Print final bill</Button>}>
      <table className="w-full overflow-hidden rounded-xl text-sm"><tbody>
        <SumRow l="Quotation total" v={r.original_value ?? r.contract_value} />
        {r.changes_total ? <SumRow l="Changes during the work" v={r.changes_total} /> : null}
        {r.extra_amount > 0 && <SumRow l={`Extra amount${p.extra_note ? ` — ${p.extra_note}` : ''}`} v={r.extra_amount} />}
        {r.returns_value > 0 && <SumRow l="Plants returned" v={-r.returns_value} />}
        {r.final_discount > 0 && <SumRow l="Final discount" v={-r.final_discount} />}
        <SumRow l="Final bill total" v={r.contract_value} hi />
        <SumRow l="Received so far" v={-received} />
        <SumRow l="Balance to collect" v={r.balance_due ?? Math.max(0, (r.contract_value || 0) - received)} bold />
      </tbody></table>
    </Panel>
  );
}

function DocumentsTab({ d, live, approved, ctx }) {
  const docs = [
    [DocumentTextIcon, 'green', 'Quotation', live ? `${live.estimate_no} · ${formatCurrency(live.total)}` : 'Make a quotation first', live && (() => printLandscapeEstimate({ ...ctx, estimate: live }))],
    [ClipboardDocumentCheckIcon, 'blue', 'Work order', approved ? `${d.project.work_order_no} · ${formatCurrency(approved.total)}` : 'Made when the customer approves', approved && (() => printLandscapeWorkOrder({ ...ctx, estimate: approved }))],
    [ReceiptPercentIcon, 'amber', 'Final bill', d.report?.contract_value > 0 ? `Contract value ${formatCurrency(d.report.contract_value)}` : 'Available after the quotation is approved', d.report?.contract_value > 0 && (() => printLandscapeFinalBill({ ...ctx, report: d.report, changes: d.changes, payments: d.payments }))],
  ];
  return (
    <Panel icon={PrinterIcon} title="Print documents" sub="Ready-to-print copies for the customer" flush>
      <ul className="grid grid-cols-1 gap-3 p-5 md:grid-cols-3">
        {docs.map(([Icon, tone, t, hint, fn]) => (
          <li key={t} className={classNames('flex flex-col gap-3 rounded-2xl border border-line p-4', !fn && 'opacity-60')}>
            <div className="flex items-center gap-3">
              <span className={classNames('flex size-11 shrink-0 items-center justify-center rounded-full', TONES[tone].chip)}><Icon className="size-5" /></span>
              <div className="min-w-0"><div className="font-semibold">{t}</div><div className="truncate text-xs text-muted">{hint}</div></div>
            </div>
            <Button size="sm" variant="outline" disabled={!fn} onClick={fn || undefined}><PrinterIcon className="size-4" /> Print</Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ───────────────────────── Estimate ─────────────────────────
function EstimateTab({ newSignal, d, id, closed, locked, put, fail, ctx, onSend, onApprove, onDelete, busy }) {
  const [form, setForm] = useState(null);
  const [editing, setEditing] = useState(null);   // estimate id when editing a draft
  const [errors, setErrors] = useState({});
  const ests = (d.estimates ?? []).filter((e) => e.status !== 'superseded'); // one estimate per project
  const canEdit = d.can.manage && !closed;
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  const reviseM = useMutation({ mutationFn: (eid) => api.post(`/landscape/estimates/${eid}/revise`), onSuccess: put, onError: fail });
  const rejectM = useMutation({ mutationFn: (eid) => api.post(`/landscape/estimates/${eid}/reject`, { reason: reason || null }), onSuccess: (res) => { put(res); setRejecting(null); }, onError: fail });
  const older = (d.estimates ?? []).filter((e) => e.status === 'superseded');

  const openNew = () => { setErrors({}); setEditing(ests[0]?.id ?? null); setForm(ests[0] ? fromEstimate(ests[0], d.project) : blankEstimate(d.project)); };
  const fromEstimate = (e, p) => ({ ...blankEstimate(p), ...Object.fromEntries(['area_sqft', 'rate_per_sqft', 'planting_cost', 'service_charge', 'other_charge', 'gst_percent', 'discount', 'valid_until', 'notes', 'terms'].map((k) => [k, e[k] ?? ''])), terms: e.terms || p?.default_quotation_terms || '', extra_charges: (e.extra_charges ?? []).length ? e.extra_charges.map((x) => ({ label: x.label, amount: x.amount })) : (Number(e.other_charge) > 0 ? [{ label: 'Other charges', amount: e.other_charge }] : []), items: e.items.length ? e.items.map((i) => ({ kind: i.kind, product_id: i.product_id ?? '', name: i.name, qty: i.qty, unit: i.unit ?? '', rate: i.rate })) : [blankLine()] });
  const openEdit = (e) => { setErrors({}); setEditing(e.id); setForm(fromEstimate(e, d.project)); };

  // Open the form only when "Make quotation" is pressed while this tab is showing, never just because the tab was opened.
  const seenSignal = useRef(newSignal);
  useEffect(() => { if (newSignal !== seenSignal.current) { seenSignal.current = newSignal; if (!locked) openNew(); } }, [newSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveM = useMutation({
    mutationFn: (f) => {
      const body = { ...f, extra_charges: (f.extra_charges ?? []).filter((x) => Number(x.amount) > 0).map((x) => ({ label: x.label, amount: Number(x.amount) })), items: f.items.filter((i) => i.name.trim()).map((i) => ({ ...i, product_id: i.product_id || null, unit: i.unit || null })), valid_until: f.valid_until || null };
      return editing ? api.put(`/landscape/estimates/${editing}`, body) : api.post(`/landscape/projects/${id}/estimates`, body);
    },
    onSuccess: (res) => { put(res); setForm(null); },
    onError: (e) => { setErrors(e.response?.data?.errors ?? {}); fail(e); },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted">One estimate per job. You can change it any time until the client approves.</p>
        {canEdit && !locked && !ests.length && <Button size="sm" onClick={openNew}><PlusIcon className="size-4" /> Make estimate</Button>}
      </div>
      {ests.length === 0 && <Empty icon={DocumentTextIcon} title="No quotation yet">Click <b>Make estimate</b> to price this job.</Empty>}
      {ests.map((e) => {
        const live = e.status !== 'superseded' && e.status !== 'rejected';
        return (
          <Panel key={e.id} icon={DocumentTextIcon} className={classNames(!live && 'opacity-70')} flush
            title={<span className="flex flex-wrap items-center gap-2">{e.estimate_no}<Badge tone={EST_TONE[e.status]}>{e.status === 'superseded' ? 'Replaced' : e.status[0].toUpperCase() + e.status.slice(1)}</Badge>{e.revision > 1 && <span className="text-xs font-normal text-muted">Revision {e.revision}</span>}</span>}
            sub={`Made ${formatDate(e.created_at)}${e.sent_at ? ` · sent ${formatDate(e.sent_at)}` : ''}${e.valid_until ? ` · valid until ${formatDate(e.valid_until)}` : ''}${e.status === 'rejected' ? ` · rejected ${formatDate(e.rejected_at)}${e.reject_reason ? ` — ${e.reject_reason}` : ''}` : ''}`}
            right={<div className="tnum text-2xl font-semibold text-[#647A24]">{formatCurrency(e.total)}</div>}
            foot={<>
              <Button size="sm" variant="outline" onClick={() => printLandscapeEstimate({ ...ctx, estimate: e })}><PrinterIcon className="size-4" /> Print</Button>
              {canEdit && live && e.status !== 'approved' && <Button size="sm" variant="outline" disabled={busy} onClick={() => onSend(e)}><ChatBubbleLeftRightIcon className="size-4" /> {e.status === 'sent' ? 'Send again' : 'Send on WhatsApp'}</Button>}
              {canEdit && !locked && (e.status === 'draft' || e.status === 'sent') && <Button size="sm" variant="outline" onClick={() => openEdit(e)}><PencilSquareIcon className="size-4" /> Edit</Button>}
                            {canEdit && !locked && live && <Button size="sm" disabled={busy} onClick={() => onApprove(e)}><CheckCircleIcon className="size-4" /> Client approved</Button>}
              {canEdit && !locked && (e.status === 'draft' || e.status === 'sent') && <Button size="sm" variant="outline" onClick={() => { setReason(''); setRejecting(e); }}>Client rejected</Button>}
              {canEdit && !locked && (e.status === 'sent' || e.status === 'rejected') && <Button size="sm" variant="outline" disabled={reviseM.isPending} onClick={() => reviseM.mutate(e.id)}>Revise price (new revision)</Button>}
              {canEdit && e.status === 'draft' && <Button size="sm" variant="ghost" onClick={() => onDelete(e)}><TrashIcon className="size-4" /> Delete</Button>}
            </>}>
            <div className="p-5"><EstimateBreakdown e={e} /></div>
          </Panel>
        );
      })}

      {older.length > 0 && (
        <Panel icon={ClockIcon} tone="amber" title="Earlier revisions">
          <div className="space-y-1 text-sm">
            {older.map((e) => (
              <div key={e.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line/50 py-1 last:border-0">
                <span>{e.estimate_no} · Revision {e.revision} · {formatDate(e.created_at)}{e.rejected_at ? ' · was rejected' : ''}</span>
                <span className="tnum">{formatCurrency(e.total)}</span>
              </div>
            ))}
          </div>
        </Panel>
      )}

      <Modal open={Boolean(rejecting)} onClose={() => setRejecting(null)} title="Client rejected this quotation"
        footer={<><Button variant="ghost" size="sm" onClick={() => setRejecting(null)}>Close</Button><Button size="sm" disabled={rejectM.isPending} onClick={() => rejectM.mutate(rejecting.id)}>Mark rejected</Button></>}>
        <Field label="Reason (optional)"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: price too high" /></Field>
      </Modal>

      <EstimateModal form={form} setForm={setForm} errors={errors} saving={saveM.isPending} title={editing ? 'Edit estimate' : 'New estimate'} onSave={() => {
        const missing = {};
        form.items.forEach((l, i) => {
          if (!l.name.trim()) return;
          if (!(Number(l.qty) > 0)) missing[`items.${i}.qty`] = [`Enter the quantity for ${l.name}.`];
          if (l.rate === '' || l.rate === null) missing[`items.${i}.rate`] = [`Enter the rate for ${l.name} (0 if free).`];
        });
        setErrors(missing);
        const first = Object.values(missing)[0]?.[0];
        if (first) { fail({ response: { data: { message: first, errors: { items: [first] } } } }); return; }
        saveM.mutate(form);
      }} />
    </div>
  );
}

function EstimateBreakdown({ e, stack }) {
  const f = estimateFigures(e);
  const line = (key, name, sub, qty, rate, amount, chip) => (
    <tr key={key} className="border-b border-line/60 last:border-0 hover:bg-[#F4F8E8]">
      <td className="px-4 py-2.5"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{name}</span>{chip && <span className="rounded-full bg-[#EAF2D3] px-2 py-0.5 text-[11px] font-medium capitalize text-[#647A24]">{chip}</span>}</div>{sub && <div className="text-xs text-muted">{sub}</div>}</td>
      <td className="px-4 py-2.5 text-right text-muted">{qty ?? '—'}</td>
      <td className="tnum px-4 py-2.5 text-right text-muted">{rate != null ? formatCurrency(rate) : '—'}</td>
      <td className="tnum px-4 py-2.5 text-right font-semibold">{formatCurrency(amount)}</td>
    </tr>
  );
  const sum = (l, v, neg) => <div className="flex items-center justify-between"><span className="text-muted">{l}</span><span className={classNames('tnum font-medium', neg && 'text-danger')}>{neg ? '−' : ''}{formatCurrency(Math.abs(v))}</span></div>;
  return (
    <div className="text-sm">
      <div className={classNames('grid gap-4', !stack && 'lg:grid-cols-3')}>
        <div className={classNames('overflow-x-auto rounded-xl border border-line', !stack && 'lg:col-span-2')}>
          <table className="w-full min-w-[460px]">
            <thead><tr className="text-left"><th className="microlabel px-4 py-2 font-semibold">Item</th><th className="microlabel px-4 py-2 text-right font-semibold">Qty</th><th className="microlabel px-4 py-2 text-right font-semibold">Rate</th><th className="microlabel px-4 py-2 text-right font-semibold">Amount</th></tr></thead>
            <tbody>
              {f.work > 0 && line('work', 'Work charge', 'Area-based landscaping work', formatArea(e.area_sqft), e.rate_per_sqft, f.work, 'per sq ft')}
              {e.items.map((i, k) => line(k, i.name, null, `${i.qty}${i.unit ? ` ${i.unit}` : ''}`, i.rate, i.amount, i.kind))}
              {e.planting_cost > 0 && line('plant', 'Planting cost', null, null, null, e.planting_cost)}
              {e.service_charge > 0 && line('service', 'Service charge', null, null, null, e.service_charge)}
              {(e.extra_charges ?? []).length > 0 ? e.extra_charges.map((x, k) => line(`extra${k}`, x.label, null, null, null, x.amount)) : e.other_charge > 0 && line('other', 'Other charges', null, null, null, e.other_charge)}
            </tbody>
          </table>
        </div>
        <div className="space-y-2 rounded-xl border border-[#8EA53F]/40 bg-[#F4F8E8] p-4">
          <div className="microlabel font-semibold text-[#647A24]">Summary</div>
          {sum('Subtotal', e.subtotal)}
          {e.gst_amount > 0 && sum(`GST ${e.gst_percent}%`, e.gst_amount)}
          {e.discount > 0 && sum('Discount', e.discount, true)}
          <div className="mt-2 flex items-center justify-between rounded-xl bg-[#647A24] px-4 py-3 text-white"><span className="font-semibold">Total</span><span className="tnum text-lg font-semibold">{formatCurrency(e.total)}</span></div>
          {f.plantCount > 0 && <p className="pt-1 text-xs text-muted">{f.plantCount} plants · plant cost {formatCurrency(f.plantCost)}</p>}
        </div>
      </div>
      {e.notes && <p className="mt-3 whitespace-pre-line text-xs text-muted">{e.notes}</p>}
      {e.terms && <div className="mt-3 rounded-xl border border-line bg-paper/60 p-3 text-xs text-muted"><b className="text-ink">Terms &amp; conditions</b><p className="mt-1 whitespace-pre-line">{e.terms}</p></div>}
    </div>
  );
}
const Row = SumRow;

function EstimateModal({ form, setForm, errors, saving, title, onSave }) {
  const f = estimateFigures(form ?? {});
  const prodQ = useQuery({ queryKey: ['landscape-products'], queryFn: () => api.get('/landscape/products').then((r) => r.data.data), enabled: Boolean(form), staleTime: 60000 });
  const products = prodQ.data ?? [];
  const options = useMemo(() => [{ value: '__custom', label: 'Not in the product list — type a name', hasImage: false }, ...products.map((p) => ({ value: p.id, label: p.name, sublabel: [p.sku, `₹${p.retail_price}`].filter(Boolean).join(' · '), image: p.image, hasImage: true }))], [products]);
  const pickProduct = (i, v) => {
    if (v === '__custom' || v === '') { setLine(i, { product_id: '', custom: true }); return; }
    const p = products.find((x) => x.id === v);
    if (p) setLine(i, { product_id: p.id, custom: false, name: p.name, unit: p.unit || 'nos', rate: p.retail_price || '', qty: form.items[i].qty || 1 });
  };
  const set = (k) => (e) => setForm((x) => ({ ...x, [k]: e.target.value }));
  const setLine = (i, patch) => setForm((x) => ({ ...x, items: x.items.map((l, k) => (k === i ? { ...l, ...patch } : l)) }));
  const err = (k) => errors[k]?.[0];
  return (
    <Modal open={Boolean(form)} onClose={() => setForm(null)} title={title} size="2xl"
      footer={<><span className="text-sm sm:mr-auto sm:self-center">Total <b className="tnum text-base">{formatCurrency(f.total)}</b></span><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={saving || f.overDiscount} onClick={onSave}>Save estimate</Button></>}>
      {form && (
        <div className="space-y-7">
          <div className="grid grid-cols-1 gap-x-4 gap-y-4 sm:grid-cols-2">
            <AreaField label="Total area" sqft={form.area_sqft} onChange={(v) => setForm((x) => ({ ...x, area_sqft: v }))} />
            <Field label="Rate per sq ft (₹)"><Input type="number" min="0" step="0.01" value={form.rate_per_sqft} onChange={set('rate_per_sqft')} /></Field>
            <Field label="Work charge (₹)"><Input readOnly value={f.work.toFixed(2)} /></Field>
            <Field label="Valid until"><Input type="date" value={form.valid_until} onChange={set('valid_until')} /></Field>
          </div>

          <div>
            <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-semibold">Plants &amp; material</h3>
              <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => setForm((x) => ({ ...x, items: [...x.items, blankLine('plant')] }))}><PlusIcon className="size-4" /> Plant</Button>
                <Button size="sm" variant="outline" onClick={() => setForm((x) => ({ ...x, items: [...x.items, blankLine('material')] }))}><PlusIcon className="size-4" /> Material</Button></div></div>
            <div className="space-y-3">
              {form.items.map((l, i) => (
                <div key={i} className="grid grid-cols-6 items-start gap-x-3 gap-y-3 rounded-xl border border-line/70 p-4 sm:grid-cols-12">
                  <Field label={l.kind === 'plant' ? 'Which plant' : l.kind === 'material' ? 'Which material' : 'Item'} className="col-span-full">
                    {l.custom ? (
                      <div className="flex gap-1.5"><Input value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} placeholder="Type the name" /><button type="button" className="shrink-0 text-xs text-leaf" onClick={() => setLine(i, { custom: false })}>List</button></div>
                    ) : (
                      <SearchSelect value={l.product_id || ''} onChange={(v) => pickProduct(i, v)} options={options} placeholder={prodQ.isLoading ? 'Loading products…' : 'Select product…'} searchable emptyLabel="No products" />
                    )}
                  </Field>
                  <Field label="Qty" error={err(`items.${i}.qty`)} className="col-span-3 sm:col-span-3"><Input type="number" min="0" step="0.001" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} /></Field>
                  <Field label={`Rate (₹)${l.unit ? ` / ${l.unit}` : ''}`} error={err(`items.${i}.rate`)} className="col-span-3 sm:col-span-4"><Input type="number" min="0" step="0.01" value={l.rate} onChange={(e) => setLine(i, { rate: e.target.value })} /></Field>
                  <div className="col-span-full flex items-center justify-between gap-2 sm:col-span-5 sm:pt-7">
                    <span className="tnum text-sm font-medium">{formatCurrency((Number(l.qty) || 0) * (Number(l.rate) || 0))}</span>
                    <button type="button" aria-label="Remove line" onClick={() => setForm((x) => ({ ...x, items: x.items.length === 1 ? [blankLine()] : x.items.filter((_, k) => k !== i) }))} className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-danger"><TrashIcon className="size-4" /></button>
                  </div>
                  {err(`items.${i}.name`) && <p className="col-span-full text-xs text-danger">{err(`items.${i}.name`)}</p>}
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">{f.plantCount} plants · plant cost {formatCurrency(f.plantCost)}</p>
          </div>

          <details open={Boolean(Number(form.planting_cost) || Number(form.service_charge) || (form.extra_charges ?? []).length || Number(form.gst_percent))} className="rounded-xl border border-line/70 p-3">
            <summary className="cursor-pointer text-sm font-semibold">Planting, service &amp; other charges, GST <span className="font-normal text-muted">(optional)</span></summary>
            <div className="mt-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field label="Planting cost (₹)" error={err('planting_cost')}><Input type="number" min="0" step="0.01" value={form.planting_cost} onChange={set('planting_cost')} /></Field>
            <Field label="Service charge (₹)" error={err('service_charge')}><Input type="number" min="0" step="0.01" value={form.service_charge} onChange={set('service_charge')} /></Field>
            <Field label="GST %" error={err('gst_percent')}><Input type="number" min="0" max="50" step="0.01" value={form.gst_percent} onChange={set('gst_percent')} /></Field>
          </div>
          <div className="mt-3 rounded-xl border border-line/70 bg-paper/40 p-3">
            <div className="mb-1 text-sm font-semibold">Additional expenses <span className="font-normal text-muted">(site visit, transport, permit, anything else the customer pays)</span></div>
            <AmountRows rows={form.extra_charges ?? []} onChange={(extra_charges) => setForm({ ...form, extra_charges })} placeholder="Expense name" addLabel="+ Add an expense" empty="None added." />
            {(form.extra_charges ?? []).length > 0 && <div className="mt-1 text-right text-xs text-muted">Additional expenses total <b className="tnum">{formatCurrency((form.extra_charges ?? []).reduce((t, x) => t + (Number(x.amount) || 0), 0))}</b></div>}
          </div>

            </div>
          </details>
          <details open={Boolean(Number(form.discount) || form.notes || form.terms)} className="rounded-xl border border-line/70 p-3">
            <summary className="cursor-pointer text-sm font-semibold">Discount &amp; notes <span className="font-normal text-muted">(optional)</span></summary>
            <div className="mt-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Discount (₹) — taken off the total after GST" error={err('discount') || (f.overDiscount ? 'The discount is more than the total.' : '')}><Input type="number" min="0" step="0.01" value={form.discount} onChange={set('discount')} /></Field>
            <Field label="Notes for the client" className="sm:col-span-2"><Textarea rows={3} value={form.notes} onChange={set('notes')} placeholder="Scope, plant guarantee, payment terms…" /></Field>
            <Field label="Terms & conditions (printed and sent with the quotation)" className="sm:col-span-2"><Textarea rows={7} value={form.terms} onChange={set('terms')} placeholder="50% advance, balance on completion. Plants guaranteed with proper care…" /></Field>
          </div>

            </div>
          </details>

          <div className="rounded-xl bg-leaf-soft/60 p-3 text-sm">
            <table className="ml-auto w-full max-w-xs"><tbody>
              <tr><td>Subtotal</td><td className="tnum text-right">{formatCurrency(f.subtotal)}</td></tr>
              {f.gst > 0 && <tr><td>GST {form.gst_percent}%</td><td className="tnum text-right">{formatCurrency(f.gst)}</td></tr>}
              {f.discount > 0 && <tr><td>Discount</td><td className="tnum text-right">−{formatCurrency(f.discount)}</td></tr>}
              <tr className="font-semibold"><td>Total</td><td className="tnum text-right text-base">{formatCurrency(f.total)}</td></tr>
            </tbody></table>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───────────────────────── Work order ─────────────────────────
function OrderTab({ d, id, approved, put, fail, ctx, onStart }) {
  const p = d.project;
  const [f, setF] = useState(null);
  const form = f ?? { work_order_terms: p.work_order_terms ?? '', advance_received: p.advance_received ?? '', start_date: p.start_date ?? '', end_date: p.end_date ?? '' };
  const set = (k) => (e) => setF({ ...form, [k]: e.target.value });
  const saveM = useMutation({
    mutationFn: () => api.put(`/landscape/projects/${id}/work-order`, { ...form, advance_received: form.advance_received === '' ? 0 : Number(form.advance_received), start_date: form.start_date || null, end_date: form.end_date || null }),
    onSuccess: (res) => { put(res); setF(null); }, onError: fail,
  });
  if (!approved) return <Empty icon={ClipboardDocumentCheckIcon} title="No work order yet">It is made when the customer approves the quotation. Go to the <b>Quotations</b> tab and click <b>Client approved</b>.</Empty>;
  const editable = d.can.manage && p.status !== 'completed' && p.status !== 'cancelled';
  return (
    <div className="grid items-start gap-4 xl:grid-cols-3">
      <div className="xl:col-span-2">
      <Panel icon={ClipboardDocumentCheckIcon} tone="blue" title={`Work order ${p.work_order_no}`} sub={`Dated ${formatDate(p.work_order_date)} · from estimate ${approved.estimate_no}`}
        right={<div className="tnum text-2xl font-semibold text-sky-800">{formatCurrency(approved.total)}</div>}>
        <EstimateBreakdown e={approved} stack />
      </Panel>
      </div>
      <div className="space-y-4">
      <Panel icon={CalendarDaysIcon} tone="amber" title="Advance, dates and terms" sub="Printed on the work order">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Advance received (₹)"><Input type="number" min="0" step="0.01" disabled={!editable} value={form.advance_received} onChange={set('advance_received')} /></Field>
          <Field label="Work starts"><Input type="date" disabled={!editable} value={form.start_date} onChange={set('start_date')} /></Field>
          <Field label="Expected end"><Input type="date" disabled={!editable} value={form.end_date} onChange={set('end_date')} /></Field>
          <Field label="Terms & conditions (printed on the work order)" className="sm:col-span-2"><Textarea rows={7} disabled={!editable} value={form.work_order_terms} onChange={set('work_order_terms')} /></Field>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {editable && <Button size="sm" variant="outline" disabled={saveM.isPending || !f} onClick={() => saveM.mutate()}>Save changes</Button>}
          <Button size="sm" variant="outline" onClick={() => printLandscapeWorkOrder({ ...ctx, estimate: approved, project: { ...p, ...form, advance_received: Number(form.advance_received) || 0 } })}><PrinterIcon className="size-4" /> Print for client to sign</Button>
          {d.can.manage && p.status === 'approved' && !p.signed_at && <span className="self-center text-xs text-warning">Tick &quot;customer signed&quot; above to start the work.</span>}
        </div>
        {f && <p className="mt-2 text-xs text-warning">Save your changes first.</p>}
      </Panel>
      </div>
    </div>
  );
}

// ───────────────────────── Daily work ─────────────────────────
// Entered once, on the Daily work sheet (all sites of the day). This tab shows what it brought to this job.
function DailyTab({ finishOpen, setFinishOpen, d, onDelete, onComplete, put, fail, ctx }) {
  const p = d.project;
  const [bill, setBill] = useState({ bill_lines: billLinesOf(p) });
  const [details, setDetails] = useState({ done_on: todayISO(), handed_to: p.customer_name || '', remarks: '', final_area_sqft: '' });
  const confirm = useConfirm();
  const [doneNote, setDoneNote] = useState(null);
  const done = finishOpen ? (doneNote ?? '') : null;
  const setDone = (v) => { if (v === null) { setFinishOpen(false); setDoneNote(null); } else { setDoneNote(v); setFinishOpen(true); } };
  // Day by day: the day's work entries, plants issued, plants returned and changes recorded.
  const pettyQ = useQuery({ queryKey: ['landscape-petty-cash', p.id], queryFn: () => api.get('/landscape/petty-cash', { params: { project_id: p.id } }).then((r) => r.data.data) });
  const byDay = useMemo(() => {
    const m = {};
    const day = (k) => (m[k] ??= { rows: [], issued: [], returned: [], changes: [], paid: [], petty: [], note: null });
    (d.entries ?? []).forEach((e) => day(e.work_date).rows.push(e));
    (d.movements ?? []).forEach((x) => (x.type === 'issue' ? day(x.moved_on).issued : day(x.moved_on).returned).push(x));
    (d.changes ?? []).forEach((c) => { const on = c.on || c.at?.slice(0, 10); if (on) day(on).changes.push(c); });
    (d.day_notes ?? []).forEach((n) => { day(n.date).note = n; });
    (d.payments ?? []).filter((x) => x.status !== 'cancelled').forEach((x) => day(x.paid_on).paid.push(x));
    (pettyQ.data?.rows ?? []).filter((r) => r.status !== 'cancelled').forEach((r) => {
      day(r.given_on).petty.push({ id: `g${r.id}`, label: `Petty cash given${r.note ? ` · ${r.note}` : ''}`, amount: r.amount, sign: '+' });
      (r.lines ?? []).filter((l) => l.status !== 'cancelled').forEach((l) => day(l.spent_on).petty.push({ id: `l${l.id}`, label: l.kind === 'return' ? 'Handed back' : l.what, amount: l.amount, sign: l.kind === 'return' ? '+' : '−' }));
    });
    // Oldest day first, so the work reads from the start of the job to today.
    return Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1));
  }, [d.entries, d.movements, d.changes, d.day_notes, d.payments, pettyQ.data]);
  const working = ['approved', 'in_progress'].includes(p.status);
  // Day totals: spent = work & expenses + petty cash spent; received = customer payments.
  const dayTotals = (g) => ({ spent: g.rows.reduce((t, r) => t + (Number(r.amount) || 0), 0) + g.petty.filter((x) => x.sign === '−').reduce((t, x) => t + (Number(x.amount) || 0), 0), received: g.paid.reduce((t, x) => t + (Number(x.amount) || 0), 0) });
  const allTotals = byDay.reduce((a, [, g]) => { const t = dayTotals(g); return { spent: a.spent + t.spent, received: a.received + t.received }; }, { spent: 0, received: 0 });

  return (
    <div className="space-y-6">
      <BarTitle count={byDay.length ? `${byDay.length} day${byDay.length > 1 ? 's' : ''}` : null}>What was done, day by day</BarTitle>
      {!working && p.status !== 'completed' && <Card className="p-4 text-sm text-muted">Approve an estimate first. The work starts when you save the first day&apos;s sheet.</Card>}
      {byDay.length === 0 && <Empty icon={CalendarDaysIcon} title="Nothing entered yet">Use the cards above to add the first day.</Empty>}
      <div className="space-y-6">
      {byDay.map(([day, g], dayIdx) => {
        const rows = g.rows;
        const mv = (x) => (
          <li key={x.id} className={`flex items-center justify-between gap-3 border-b border-line/60 px-5 py-3 text-sm last:border-0 ${['cancelled', 'rejected'].includes(x.status) ? 'line-through opacity-50' : ''}`}>
            <span>{x.qty} × {x.product_name} <span className="text-xs text-muted">· {x.movement_no}{x.branch ? ` · ${x.branch}` : ''}{x.status === 'pending' ? ' · waiting for approval' : x.status === 'rejected' ? ' · rejected' : x.status === 'cancelled' ? ' · cancelled' : ''}</span></span>
            <span className="tnum text-xs text-muted">{formatCurrency(x.amount)}</span>
          </li>
        );
        const head = (t) => <li className="bg-paper/60 px-5 py-2 text-[11px] font-semibold uppercase tracking-wide text-[#647A24]">{t}</li>;
        return (
          <Card key={day} className="overflow-hidden">
            <div className="flex items-center justify-between bg-gradient-to-r from-[#54681D] to-[#8EA53F] px-5 py-3.5 text-sm text-white"><span className="flex items-center gap-2 font-semibold text-white"><CalendarDaysIcon className="size-4" />{formatDate(day)}<span className="rounded-full bg-white/25 px-2 py-0.5 text-[11px] font-medium text-white">Day {dayIdx + 1}</span></span><span className="flex items-center gap-2">{g.issued.length > 0 && <span className="rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-[#3F4F16]">{g.issued.length} plants sent</span>}{g.paid.length > 0 && <span className="rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-[#3F4F16]">{formatCurrency(g.paid.reduce((t, x) => t + x.amount, 0))} received</span>}{g.changes.length > 0 && <span className="rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-[#3F4F16]">{g.changes.length} change{g.changes.length > 1 ? 's' : ''}</span>}<span className="tnum font-bold text-white">{rows.length ? formatCurrency(rows.reduce((t, r) => t + r.amount, 0)) : ''}</span></span></div>
            {g.note && (g.note.work_status || (g.note.extra ?? []).length > 0) && (
              <div className="border-b border-line/60 px-4 py-1.5 text-xs text-muted">
                {g.note.work_status && <span className="mr-3 rounded-full bg-leaf-soft px-2 py-0.5 font-medium text-leaf">{g.note.work_status}</span>}
                {(g.note.extra ?? []).map((x) => <span key={x.label} className="mr-3"><b className="text-ink">{x.label}:</b> {x.value}</span>)}
              </div>
            )}
            <ul>
              {rows.length > 0 && head('Work and expenses')}
              {rows.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 border-b border-line/60 px-5 py-3 text-sm last:border-0">
                  <div className="min-w-0"><div className="font-medium">{e.name}</div><div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted"><span className={classNames('rounded-full px-2 py-0.5 text-[11px] font-medium', e.type === 'labour' ? 'bg-[#EAF2D3] text-[#647A24]' : 'bg-amber-50 text-amber-700')}>{e.type === 'labour' ? 'Labour' : `Expense · ${e.category ?? 'other'}`}</span>{e.notes && !/^From daily/i.test(e.notes) ? <span>{e.notes}</span> : null}</div></div>
                  <div className="flex shrink-0 items-center gap-1"><span className="tnum">{formatCurrency(e.amount)}</span>
                    {!e.from_daily && !e.linked && d.can.manage && working && <button type="button" aria-label="Remove" className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-danger" onClick={async () => { if (await confirm({ title: 'Remove this entry?', message: `${e.name} — ${formatCurrency(e.amount)}`, confirmLabel: 'Remove' })) onDelete(e); }}><TrashIcon className="size-4" /></button>}
                  </div>
                </li>
              ))}
              {g.issued.length > 0 && head('Plants issued to the project')}
              {g.issued.map(mv)}
              {g.returned.length > 0 && head('Plants returned from the project')}
              {g.returned.map(mv)}
              {g.paid.length > 0 && head('Customer payments')}
              {g.paid.map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-3 border-b border-line/60 px-5 py-3 text-sm last:border-0"><span className="flex flex-wrap items-center gap-2"><span className="font-medium capitalize">{x.mode}</span><span className={classNames('rounded-full px-2 py-0.5 text-[11px] font-medium', x.mode === 'cash' ? 'bg-[#EAF2D3] text-[#54681D]' : 'bg-indigo-50 text-indigo-700')}>{x.mode === 'cash' ? 'Landscaping account' : 'Main bank account'}</span>{x.note ? <span className="text-xs text-muted">{x.note.replace(/^(Cash c|C)redited to the (landscaping|main bank) account\.?\s*/, '')}</span> : null}</span><span className="tnum font-medium text-[#647A24]">+{formatCurrency(x.amount)}</span></li>
              ))}
              {g.petty.length > 0 && head('Petty cash')}
              {g.petty.map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-3 border-b border-line/60 px-5 py-3 text-sm last:border-0"><span>{x.label}</span><span className={classNames('tnum font-medium', x.sign === '+' ? 'text-[#647A24]' : '')}>{x.sign}{formatCurrency(x.amount)}</span></li>
              ))}
              {g.changes.length > 0 && head('Changes recorded')}
              {g.changes.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 border-b border-line/60 px-5 py-3 text-sm last:border-0">
                  <span>{c.kind}{c.item_name ? ` — ${c.item_name}` : ''} <span className="text-xs text-muted">{c.old_value || c.new_value ? `· ${c.old_value || '—'} → ${c.new_value || '—'}` : ''}{c.reason ? ` · ${c.reason}` : ''}</span></span>
                  <span className="tnum text-xs text-muted">{c.price_effect === 0 ? 'no price change' : `${c.price_effect > 0 ? '+' : ''}${formatCurrency(c.price_effect)}`}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#D9E5B5] bg-[#F4F8E8] px-5 py-3 text-sm">
              <span className="font-semibold text-[#54681D]">Total for {formatDate(day)}</span>
              <span className="flex flex-wrap items-center gap-4 text-xs"><span>Spent <b className="tnum text-sm text-[#3F4F16]">{formatCurrency(dayTotals(g).spent)}</b></span><span>Received <b className="tnum text-sm text-[#3F4F16]">{formatCurrency(dayTotals(g).received)}</b></span></span>
            </div>
          </Card>
        );
      })}
      </div>
      {byDay.length > 0 && (
        <div className="overflow-hidden rounded-2xl bg-gradient-to-r from-[#647A24] to-[#8EA53F] p-4 text-white shadow-sm">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-white/80">Overall total · {byDay.length} day{byDay.length > 1 ? 's' : ''}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div><div className="text-xs text-white/80">Total spent</div><div className="tnum text-xl font-bold">{formatCurrency(allTotals.spent)}</div></div>
            <div><div className="text-xs text-white/80">Total received</div><div className="tnum text-xl font-bold">{formatCurrency(allTotals.received)}</div></div>
            <div><div className="text-xs text-white/80">Received minus spent</div><div className="tnum text-xl font-bold">{formatCurrency(allTotals.received - allTotals.spent)}</div></div>
          </div>
        </div>
      )}
      <Modal open={done !== null} onClose={() => setDone(null)} title="Finish this work" size="lg"
        footer={<><Button variant="ghost" size="sm" onClick={() => setDone(null)}>Not yet</Button><Button size="sm" disabled={!(done ?? '').trim()} onClick={() => { onComplete(done, bill, details); setDone(null); }}>Complete the work</Button></>}>
        <div className="space-y-4">
          <p className="rounded-lg bg-[#F4F8E8] p-3 text-sm text-[#3F4F16]">After this the report is final and no more daily work can be added. The work details and the profit statement go to the GM and MD on WhatsApp, and the final bill goes to the customer.</p>
          <section className="space-y-3 rounded-xl border border-line p-3">
            <div className="text-sm font-semibold">1. Work completed</div>
            <Field label="What was completed" required><Textarea rows={3} value={done ?? ''} onChange={(e) => setDone(e.target.value)} placeholder="For example: terrace garden finished, 40 plants placed, drip line and lighting fitted" /></Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Completed on"><Input type="date" value={details.done_on} onChange={(e) => setDetails({ ...details, done_on: e.target.value })} /></Field>
              <Field label="Handed over to"><Input value={details.handed_to} onChange={(e) => setDetails({ ...details, handed_to: e.target.value })} placeholder="Customer or site person" /></Field>
              <Field label="Final measured area (sq ft, only if it was measured again)"><Input type="number" min="0" step="0.01" value={details.final_area_sqft} onChange={(e) => setDetails({ ...details, final_area_sqft: e.target.value })} placeholder={d.project.current_area_sqft ? `Now ${d.project.current_area_sqft}` : ''} /></Field>
              <Field label="Remarks (optional)"><Input value={details.remarks} onChange={(e) => setDetails({ ...details, remarks: e.target.value })} placeholder="Customer feedback, pending items" /></Field>
            </div>
          </section>
          <section className="rounded-xl border border-line p-3">
            <div className="text-sm font-semibold">2. Final bill</div>
            <FinalBillFields value={bill} onChange={setBill} report={d.report} />
          </section>
        </div>
      </Modal>
    </div>
  );
}

// ───────────────────────── Report & commission ─────────────────────────
function ReportTab({ d, id, put, fail, ctx, onDeleteCom, onPay }) {
  const r = d.report ?? {};
  const p = d.project;
  const confirm = useConfirm();
  const [form, setForm] = useState(null);
  const [editing, setEditing] = useState(null);
  const [errors, setErrors] = useState({});
  const fin = d.can.finance;
  const saveM = useMutation({
    mutationFn: (f) => { const b = { user_id: f.user_id || null, staff_name: f.staff_name || null, role: f.role, basis: f.basis, percent: f.basis === 'fixed' ? null : Number(f.percent) || null, amount: f.basis === 'fixed' ? Number(f.amount) || null : null, notes: f.notes || null }; return editing ? api.put(`/landscape/commissions/${editing}`, b) : api.post(`/landscape/projects/${id}/commissions`, b); },
    onSuccess: (res) => { put(res); setForm(null); }, onError: (e) => { setErrors(e.response?.data?.errors ?? {}); fail(e); },
  });
  const err = (k) => errors[k]?.[0];
  const set = (k) => (e) => setForm((x) => ({ ...x, [k]: e.target.value }));
  const blank = { user_id: '', staff_name: '', role: 'worked', basis: 'profit', percent: '', amount: '', notes: '' };
  const approved = d.estimates?.find((e) => e.id === p.approved_estimate_id);

  if (!p.approved_estimate_id) return <Empty icon={ChartBarIcon} title="Report not ready">It is ready once a quotation is approved and work begins.</Empty>;
  return (
    <div className="space-y-4">
      {!fin && <Card className="p-3 text-sm text-muted">Cost, profit and commission are visible to people with the <b>Landscape finance</b> permission.</Card>}

      <div className={classNames('grid items-start gap-4', fin && 'xl:grid-cols-5')}>
      {fin && (
        <div className="xl:col-span-3"><Panel icon={ChartBarIcon} title="Estimate vs actual" sub="From the agreed price down to profit">
          <table className="w-full overflow-hidden rounded-xl text-sm"><tbody>
            <Row l={`Estimate ${approved?.estimate_no ?? ''} — total agreed`} v={r.original_value ?? r.contract_value} />
            {r.changes_total ? <Row l="Changes during the work" v={r.changes_total} /> : null}
            {r.extra_amount > 0 && <Row l={`Extra amount${p.extra_note ? ` — ${p.extra_note}` : ''}`} v={r.extra_amount} />}
            {r.final_discount > 0 && <Row l="Final discount" v={-r.final_discount} />}
            {r.returns_value > 0 && <Row l="Plants returned" v={-r.returns_value} />}
            <Row l="Final bill total" v={r.contract_value} bold />
            <Row l="Less GST collected" v={-r.estimate_gst} />
            <Row l="Net revenue" v={r.net_revenue} bold />
            <Row l="Labour (actual)" v={-r.labour} />
            {Object.entries(r.expense_by_category ?? {}).map(([k, v]) => <Row key={k} l={`Expenses — ${k}`} v={-v} />)}
            <Row l="Profit" v={r.profit} hi />
            {r.commission > 0 && <Row l="Commission" v={-r.commission} />}
            {r.commission > 0 && <Row l="Profit after commission" v={r.profit_after_commission} bold />}
          </tbody></table>
          <p className="mt-2 text-xs text-muted">Advance received {formatCurrency(r.advance_received)} · balance to collect {formatCurrency(r.balance_due)}.{p.status !== 'completed' ? ' Figures update as daily entries are added.' : ''}</p>
        </Panel></div>
      )}

      <div className={classNames('space-y-4', fin && 'xl:col-span-2')}>
      <Panel icon={CalendarDaysIcon} tone="blue" title="Day-wise cost" flush>
        {(r.days ?? []).length === 0 ? <p className="p-6 text-center text-sm text-muted">No entries yet.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b border-line text-left text-faint"><th className="microlabel px-4 py-2 font-semibold">Date</th>{fin && <><th className="microlabel px-4 py-2 text-right font-semibold">Labour</th><th className="microlabel px-4 py-2 text-right font-semibold">Expenses</th></>}<th className="microlabel px-4 py-2 text-right font-semibold">Day total</th></tr></thead>
            <tbody>{r.days.map((x) => <tr key={x.date} className="border-b border-line/60 last:border-0"><td className="px-4 py-2">{formatDate(x.date)}</td>{fin && <><td className="tnum px-4 py-2 text-right">{formatCurrency(x.labour)}</td><td className="tnum px-4 py-2 text-right">{formatCurrency(x.expense)}</td></>}<td className="tnum px-4 py-2 text-right font-medium">{formatCurrency(x.total)}</td></tr>)}</tbody></table></div>
        )}
      </Panel>

      {fin && (
        <Panel icon={UsersIcon} tone="violet" title="Staff commission" sub="Who earns what from this job"
          right={<>
              <Button size="sm" variant="outline" onClick={() => printLandscapeReport({ ...ctx, estimate: approved, report: r, entries: d.entries, commissions: d.commissions })}><PrinterIcon className="size-4" /> Print report</Button>
              {d.can.manage && <Button size="sm" onClick={() => { setErrors({}); setEditing(null); setForm(blank); }}><PlusIcon className="size-4" /> Add</Button>}
          </>}>
          {(d.commissions ?? []).length === 0 ? <p className="text-sm text-muted">No commission set. Add the staff who brought the work or worked on it.</p> : (
            <ul>{d.commissions.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 py-2 text-sm last:border-0">
                <div><div className="font-medium">{c.staff_name} <Badge tone={c.status === 'paid' ? 'active' : 'warning'}>{c.status === 'paid' ? `Paid ${formatDate(c.paid_at)}` : 'Pending'}</Badge></div>
                  <div className="text-xs text-muted">{ROLE[c.role]} · {c.basis === 'fixed' ? 'Fixed' : `${c.percent}% of ${c.basis === 'profit' ? 'profit' : 'work value'}`}</div></div>
                <div className="flex items-center gap-1"><span className="tnum font-medium">{formatCurrency(c.amount)}</span>
                  {c.status === 'pending' && d.can.manage && <>
                    {p.status === 'completed' && <Button size="sm" variant="outline" onClick={async () => { if (await confirm({ title: `Mark ${c.staff_name}'s commission paid?`, message: `${formatCurrency(c.amount)} — record the payment itself under Expenses.`, confirmLabel: 'Mark paid' })) onPay(c); }}>Mark paid</Button>}
                    <button type="button" aria-label="Edit" className="rounded-lg p-1.5 text-muted hover:bg-paper" onClick={() => { setErrors({}); setEditing(c.id); setForm({ user_id: c.user_id ?? '', staff_name: c.user_id ? '' : c.staff_name, role: c.role, basis: c.basis, percent: c.percent ?? '', amount: c.basis === 'fixed' ? c.amount : '', notes: c.notes ?? '' }); }}><PencilSquareIcon className="size-4" /></button>
                    <button type="button" aria-label="Remove" className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-danger" onClick={() => onDeleteCom(c)}><TrashIcon className="size-4" /></button></>}
                </div>
              </li>))}</ul>
          )}
          <p className="mt-2 text-xs text-muted">Commission on profit or value is worked out from the figures above and fixed when you mark it paid (after completion).</p>
        </Panel>
      )}
      </div>
      </div>

      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={editing ? 'Edit commission' : 'Add commission'}
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={saveM.isPending} onClick={() => saveM.mutate(form)}>Save</Button></>}>
        {form && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Staff member" error={err('user_id')}><Select value={form.user_id} onChange={set('user_id')}><option value="">Not in the list — type a name</option>{(d.staff ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            {!form.user_id && <Field label="Name" error={err('staff_name')}><Input value={form.staff_name} onChange={set('staff_name')} /></Field>}
            <Field label="Why"><Select value={form.role} onChange={set('role')}>{Object.entries(ROLE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            <Field label="How it is worked out"><Select value={form.basis} onChange={set('basis')}>{Object.entries(BASIS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            {form.basis === 'fixed' ? <Field label="Amount (₹)" error={err('amount')}><Input type="number" min="0" step="0.01" value={form.amount} onChange={set('amount')} /></Field>
              : <Field label="Percent" error={err('percent')}><Input type="number" min="0" max="100" step="0.01" value={form.percent} onChange={set('percent')} /></Field>}
            <Field label="Notes" className="sm:col-span-2"><Input value={form.notes} onChange={set('notes')} /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
