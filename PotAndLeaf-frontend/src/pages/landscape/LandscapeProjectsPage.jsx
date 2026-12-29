import { useState } from 'react';
import useDashboardBranch from '../../hooks/useDashboardBranch';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckBadgeIcon, ClipboardDocumentListIcon, DocumentTextIcon, FlagIcon, WrenchScrewdriverIcon, MagnifyingGlassIcon, BanknotesIcon, ChartBarIcon, CheckCircleIcon, CurrencyRupeeIcon, FolderOpenIcon, PencilSquareIcon, PlusIcon, SparklesIcon, TrashIcon } from '@heroicons/react/24/outline';
import { Link } from 'react-router-dom';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { shrinkImage } from '../../lib/shrinkImage';
import { useToast } from '../../lib/toast';
import { useConfirm } from '../../lib/confirm';
import { apiMessage } from '../../lib/formErrors';
import { Badge, Button, Card, Field, Input, Modal, Select, Spinner, StatCard, Textarea } from '../../components/ui';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import LocationFilter, { useLocationFilter } from '../../components/LocationFilter';
import Pagination from '../../components/Pagination';
import { classNames, formatCurrency, formatDate } from '../../lib/format';
import { formatArea } from '../../lib/area';
import { AreaField, PettyCashCard } from './LandscapeExtras';
import CashTransferPanel from '../accounting/CashTransferPanel';
import { BarTitle, TONES, Tile } from './LandscapeUi';

const STATUS_LABEL = { enquiry: 'Enquiry', quoted: 'Quoted', approved: 'Approved', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };
const STATUS_TONE = { enquiry: 'info', quoted: 'warning', approved: 'info', in_progress: 'warning', completed: 'active', cancelled: 'blocked' };
const FLOW = [['enquiry', 'Enquiry'], ['quoted', 'Quoted'], ['approved', 'Approved'], ['in_progress', 'In progress'], ['completed', 'Completed']];
const FLOW_ICON = { enquiry: ClipboardDocumentListIcon, quoted: DocumentTextIcon, approved: CheckBadgeIcon, in_progress: WrenchScrewdriverIcon, completed: FlagIcon };
const FLOW_FILL = ['#DCE8B5', '#C3D587', '#A6BE5A', '#8EA53F', '#647A24'];
const FLOW_TONE = { enquiry: 'blue', quoted: 'amber', approved: 'violet', in_progress: 'green', completed: 'green' };
const blank = () => ({ title: '', location_id: '', customer_id: '', customer_name: '', customer_phone: '', service_type: 'outdoor_landscaping', site_address: '', site_area_sqft: '', visit_date: '', notes: '', lead_source: '', plan_type: 'none', requirements: '', items_needed: '' });

/** Landscaping jobs of the company's landscape division(s). */
export default function LandscapeProjectsPage() {
  const { can, activeCompany, isSuperAdmin } = useAuth();
  const { companyParams } = useCompanyFilter();
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const loc = useLocationFilter();
  const [page, setPage] = useState(1);
  const [form, setForm] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [errors, setErrors] = useState({});
  const [pettyOpen, setPettyOpen] = useState(false);
  const [fundsOpen, setFundsOpen] = useState(false);
  const [quickError, setQuickError] = useState('');   // why "Add to customer list" failed

  // HO sees the landscape branches of every company; customers come from the chosen branch's company.
  const [custCo, setCustCo] = useState('');
  const fdQ = useQuery({
    queryKey: ['landscape-form', activeCompany?.id, companyParams, custCo],
    queryFn: () => api.get('/landscape/form-data', { params: { ...companyParams, customer_company_id: custCo || undefined } }).then((r) => r.data.data),
    enabled: Boolean(activeCompany),
    keepPreviousData: true,
  });
  const fd = fdQ.data;
  const dashboardLoc = useDashboardBranch(fd?.divisions);
  const divM = useMutation({
    mutationFn: (id) => api.post(`/landscape/divisions/${id}/enable`),
    onSuccess: (res) => { toast.success(res?.data?.message ?? 'Landscape division switched on.'); queryClient.invalidateQueries({ queryKey: ['landscape-form'] }); queryClient.invalidateQueries({ queryKey: ['landscape'] }); },
    onError: (e) => toast.error(e?.response?.data?.message ?? 'Could not switch it on.'),
  });
  const divLabel = (d) => (isSuperAdmin && d.company ? `${d.company} — ${d.name}` : d.name);
  const coOf = (id) => fd?.divisions?.find((d) => d.id === id)?.company_id ?? '';
  const listQ = useQuery({
    queryKey: ['landscape', activeCompany?.id, companyParams, loc.locationId, status, page],
    queryFn: () => api.get('/landscape/projects', { params: { ...companyParams, ...loc.params, status: status || undefined, page } }).then((r) => r.data),
    enabled: Boolean(activeCompany),
    placeholderData: keepPreviousData,
  });
  const rows = listQ.data?.data ?? [];
  const sum = listQ.data?.summary ?? {};

  const [planFiles, setPlanFiles] = useState([]);   // 2D / 3D pictures picked while making the enquiry
  const [original, setOriginal] = useState(null);
  const saveM = useMutation({
    mutationFn: async (f) => {
      const all = {
        ...f,
        site_area_sqft: f.site_area_sqft === '' || f.site_area_sqft == null ? null : Number(f.site_area_sqft),
        customer_id: f.customer_id || null, visit_date: f.visit_date || null,
      };
      // Editing sends only what was changed, so the area, plan or amounts are never rewritten by accident.
      let body = all;
      if (editingId && original) {
        body = Object.fromEntries(Object.entries(all).filter(([k, v]) => String(v ?? '') !== String(original[k] ?? '')));
        if (Object.keys(body).length === 0) return { data: { message: 'Nothing was changed.', data: { id: editingId } } };
      }
      const res = editingId ? await api.put(`/landscape/projects/${editingId}`, body) : await api.post('/landscape/projects', body);
      const newId = res?.data?.data?.id;
      if (!editingId && newId) {
        for (const file of planFiles) {
          const fd = new FormData(); fd.append('file', await shrinkImage(file));
          try { await api.post(`/landscape/projects/${newId}/plan-files`, fd, { headers: { 'Content-Type': 'multipart/form-data' } }); } catch { toast.error(`Picture ${file.name} could not be saved. Add it again from the project.`); }
        }
      }
      return res;
    },
    onSuccess: (res) => {
      setStatus(''); setPage(1); setPlanFiles([]);
      queryClient.invalidateQueries({ queryKey: ['landscape'] }); toast.success(res?.data?.message || 'Saved.'); setForm(null); setQuickError('');
    },
    onError: (e) => { setErrors(e.response?.data?.errors ?? {}); toast.error(apiMessage(e, 'Could not save.')); },
  });
  const quickM = useMutation({
    mutationFn: (q) => api.post('/customers', { name: q.name.trim(), phone: q.phone.trim() || null, type: 'retail', status: 'active', location_id: form?.location_id || null }, withCompany(custCo || activeCompany?.id)),
    onSuccess: async (res) => {
      const c = res?.data?.data;
      await queryClient.invalidateQueries({ queryKey: ['landscape-form'] });
      if (c) setForm((f) => ({ ...f, customer_id: c.id, customer_name: c.name, customer_phone: c.phone ?? '' }));
      setQuickError(''); toast.success('Customer added.');
    },
    onError: (e) => setQuickError(e.response?.data?.errors?.name?.[0] ?? e.response?.data?.errors?.phone?.[0] ?? apiMessage(e, 'Could not add the customer.')),
  });
  const delM = useMutation({
    mutationFn: (id) => api.delete(`/landscape/projects/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['landscape'] }); toast.success('Project deleted.'); },
    onError: (e) => toast.error(apiMessage(e, 'Could not delete.')),
  });

  const openNew = () => { setErrors({}); setEditingId(null); setOriginal(null); setPlanFiles([]); const d = fd?.divisions?.find((x) => String(x.id) === dashboardLoc) ?? fd?.divisions?.[0]; setForm({ ...blank(), location_id: d?.id ?? '' }); setCustCo(d?.company_id ?? ''); };
  const openEdit = (p) => {
    setErrors({}); setEditingId(p.id); setCustCo(coOf(p.location_id));
    const f = { ...blank(), ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ?? ''])) };
    setOriginal(f); setPlanFiles([]); setForm(f);
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const pickCustomer = (e) => {
    const c = fd?.customers?.find((x) => x.id === e.target.value);
    // A picked customer brings their own name and phone; "Not in the list" starts blank.
    setForm((f) => ({ ...f, customer_id: e.target.value, customer_name: c?.name ?? '', customer_phone: c?.phone ?? '' }));
  };
  // "Quick add": start a customer who is not in the list yet.
  const startQuickAdd = () => {
    setQuickError('');
    if (form.customer_id) setForm((f) => ({ ...f, customer_id: '', customer_name: '', customer_phone: '' }));
    setTimeout(() => document.getElementById('project-customer-name')?.focus(), 0);
  };
  const err = (k) => errors[k]?.[0];
  const noDivision = fd && (fd.divisions?.length ?? 0) === 0;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="relative overflow-hidden rounded-3xl green-pattern p-5 text-white shadow-md sm:p-6">
        <div className="relative flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-white text-[#647A24] shadow"><SparklesIcon className="size-7" /></span>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Landscaping Projects</h1>
              <p className="text-sm text-white/85">Plan. Design. Create beautiful spaces.</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
          {!noDivision && can('accounts.view') && <button type="button" onClick={() => setFundsOpen(true)} className="inline-flex items-center gap-1.5 rounded-xl border border-white/40 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white hover:bg-white/20"><BanknotesIcon className="size-4" /> Branch funds</button>}
          {!noDivision && <button type="button" onClick={() => setPettyOpen(true)} className="inline-flex items-center gap-1.5 rounded-xl border border-white/40 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white hover:bg-white/20"><BanknotesIcon className="size-4" /> Petty cash</button>}
          {!noDivision && can('landscape.manage') && <button type="button" onClick={openNew} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-[#54681D] shadow hover:bg-[#F4F8E8]"><PlusIcon className="size-4" /> New Project</button>}
          </div>
        </div>
      </div>

      {noDivision && (
        <Card className="space-y-3 p-4 text-sm">
          <div className="text-muted">No branch is marked as a landscape division yet. {isSuperAdmin || can('locations.manage') ? 'Choose the branch that does the landscape work and switch it on here:' : <>Ask an admin to open <b>Branches &amp; Godowns</b>, edit a branch and set <b>Landscape division</b> to Yes.</>}</div>
          {(isSuperAdmin || can('locations.manage')) && (fd?.candidates ?? []).length > 0 && (
            <ul className="divide-y divide-line/60 rounded-lg border border-line">
              {fd.candidates.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="font-medium">{isSuperAdmin && c.company ? `${c.company} — ${c.name}` : c.name}</span>
                  <Button size="sm" variant="outline" disabled={divM.isPending} onClick={() => divM.mutate(c.id)}>Make landscape division</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile tone="green" icon={FolderOpenIcon} label="Open projects" value={sum.open ?? 0} />
        <Tile tone="blue" icon={CurrencyRupeeIcon} label="Quoted value" value={formatCurrency(sum.quoted ?? 0)} />
        <Tile tone="violet" icon={CheckCircleIcon} label="Completed" value={sum.completed ?? 0} />
        {sum.profit != null && <Tile tone="amber" icon={ChartBarIcon} label="Total profit" value={formatCurrency(sum.profit)} />}
      </div>

      <Card className="p-4 sm:p-5">
        <div className="mb-3"><BarTitle right={<span className="text-xs text-muted">Select a stage to filter the list</span>}>Project Pipeline</BarTitle></div>
        <div className="overflow-x-auto pb-1">
          <div className="flex min-w-[760px]">
            {FLOW.map(([k, l], i) => {
              const n = sum.by_status?.[k] ?? 0;
              const Icon = FLOW_ICON[k];
              const on = status === k;
              const dark = i >= 2;
              return (
                <button key={k} type="button" onClick={() => { setStatus(on ? '' : k); setPage(1); }}
                  style={{ clipPath: i === 0 ? 'polygon(0 0, calc(100% - 22px) 0, 100% 50%, calc(100% - 22px) 100%, 0 100%)' : 'polygon(0 0, calc(100% - 22px) 0, 100% 50%, calc(100% - 22px) 100%, 0 100%, 22px 50%)', background: FLOW_FILL[i], marginLeft: i === 0 ? 0 : -6 }}
                  className={classNames('relative flex h-[84px] flex-1 items-center gap-3 pl-8 pr-8 text-left transition-all', i === 0 && 'pl-5', dark ? 'text-white' : 'text-[#33421a]', status && !on ? 'opacity-55 hover:opacity-90' : 'hover:brightness-105')}>
                  <span className={classNames('flex size-10 shrink-0 items-center justify-center rounded-full', dark ? 'bg-white/20' : 'bg-white/60')}><Icon className="size-5" /></span>
                  <span className="min-w-0"><span className="block truncate text-xs font-medium opacity-90">{l}</span><span className="tnum block text-2xl font-semibold leading-none">{n}</span></span>
                  {on && <span className="absolute inset-x-6 bottom-1.5 h-1 rounded-full bg-white/90" />}
                </button>
              );
            })}
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden p-4 sm:p-5">
        <div className="mb-3 flex justify-end"><LocationFilter value={loc.locationId} onChange={(v) => { loc.setLocationId(v); setPage(1); }} companyParams={companyParams} /></div>
        <div className="mb-3"><BarTitle count={listQ.data?.meta?.total ?? rows.length} right={status ? <button type="button" className="text-xs font-medium text-[#647A24] hover:underline" onClick={() => setStatus('')}>Show all stages</button> : null}>Projects</BarTitle></div>
        {listQ.isLoading ? <div className="flex justify-center py-16"><Spinner className="size-6" /></div> : rows.length === 0 ? (
          <Card className="px-4 py-14 text-center text-sm text-muted">No projects found. Pick another stage above, or start a new project.</Card>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-line text-left text-muted">
                  <th className="microlabel px-4 py-3 font-semibold">Project</th>
                  <th className="microlabel px-4 py-3 font-semibold">Customer</th>
                  <th className="microlabel px-4 py-3 text-right font-semibold">Quoted</th>
                  <th className="microlabel px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3" />
                </tr></thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id} className="border-b border-line/60 transition-colors last:border-0 hover:bg-[#F4F8E8]">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <Link to={`/landscape/${p.id}`} className="size-12 shrink-0 overflow-hidden rounded-full bg-[#EAF2D3] ring-2 ring-white">{p.cover ? <img src={p.cover} alt="" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center text-lg">🌿</span>}</Link>
                          <div className="min-w-0"><Link to={`/landscape/${p.id}`} className="block truncate font-semibold text-ink hover:text-[#647A24]">{p.title}</Link><div className="truncate text-xs text-muted">{p.project_no} · {p.location}</div></div>
                        </div>
                      </td>
                      <td className="px-4 py-3"><div className="font-medium">{p.customer_name || '—'}</div><div className="text-xs text-muted">{p.customer_phone || ''}</div></td>
                      <td className="tnum px-4 py-3 text-right font-semibold">{formatCurrency(p.quoted_amount)}</td>
                      <td className="px-4 py-3"><Badge tone={p.rejected ? 'blocked' : STATUS_TONE[p.status] ?? 'default'}>{p.rejected ? 'Rejected' : STATUS_LABEL[p.status] ?? p.status}</Badge></td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          {can('landscape.manage') && <button type="button" onClick={() => openEdit(p)} className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink" aria-label="Edit"><PencilSquareIcon className="size-4" /></button>}
                          {can('landscape.manage') && <button type="button" aria-label="Delete" className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-danger"
                            onClick={async () => { if (await confirm({ title: 'Delete this project?', message: `${p.project_no} — ${p.title}`, confirmLabel: 'Delete' })) delM.mutate(p.id); }}><TrashIcon className="size-4" /></button>}
                          <Link to={`/landscape/${p.id}`} className="ml-1 rounded-lg bg-[#647A24] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#54681D]">Open</Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div className="mt-2"><Pagination meta={listQ.data?.meta} onPage={setPage} /></div>
      </Card>

      <Modal open={fundsOpen} onClose={() => setFundsOpen(false)} title="Funds sent to branches" size="xl">
        <p className="mb-3 text-sm text-muted">Allocate cash from the office to a branch for expenses. The branch accepts it, and then it shows in that branch&apos;s cash book. Cash given to staff for a project comes out of the branch cash book from <b>Petty cash</b>.</p>
        <CashTransferPanel companyParams={companyParams} />
      </Modal>

      <Modal open={pettyOpen} onClose={() => setPettyOpen(false)} title="Petty cash for projects" size="xl">
        <PettyCashCard staff={fd?.staff ?? []} canManage={can('landscape.manage')} bare />
      </Modal>

      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={editingId ? 'Edit project' : 'New landscape project'} size="lg"
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={saveM.isPending || !form?.title || !form?.location_id} onClick={() => saveM.mutate(form)}>Save</Button></>}
      >
        {form && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Project title" required error={err('title')} className="sm:col-span-2"><Input value={form.title} onChange={set('title')} placeholder="e.g. Terrace garden — Mr. Nair" /></Field>
            {(fd?.divisions?.length ?? 0) > 1 && !(dashboardLoc && String(form.location_id) === dashboardLoc && !err('location_id')) && (
              <Field label="Landscape branch" required error={err('location_id')}>
                <Select value={form.location_id} onChange={(e) => { set('location_id')(e); setCustCo(coOf(e.target.value)); }}>{(fd?.divisions ?? []).map((d) => <option key={d.id} value={d.id}>{divLabel(d)}</option>)}</Select>
              </Field>
            )}
            <Field label="Service" required error={err('service_type')}>
              <Select value={form.service_type} onChange={set('service_type')}>{(fd?.services ?? []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select>
            </Field>
            <Field label="Customer (optional)" className="sm:col-span-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <Select value={form.customer_id} onChange={(e) => { setQuickError(''); pickCustomer(e); }}><option value="">Not in the customer list</option>{(fd?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
                </div>
                {can('customers.create') && <Button type="button" variant="outline" size="sm" className="h-10 shrink-0 rounded-[12px]" onClick={startQuickAdd}><PlusIcon className="size-4" /> Quick add</Button>}
              </div>
            </Field>
            {/* Only for someone not in the list: type the details here, and save them to the customer list if wanted. */}
            {(!form.customer_id || err('customer_name') || err('customer_phone')) && (
            <div className="grid grid-cols-1 gap-4 rounded-xl border border-leaf/30 bg-leaf-soft/40 p-3 sm:col-span-2 sm:grid-cols-2">
              <Field label="Customer name" error={err('customer_name')}><Input id="project-customer-name" value={form.customer_name} onChange={(e) => { setQuickError(''); set('customer_name')(e); }} /></Field>
              <Field label="Phone" error={err('customer_phone')}><Input value={form.customer_phone} onChange={(e) => { setQuickError(''); set('customer_phone')(e); }} /></Field>
              {!form.customer_id && can('customers.create') && (
                <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
                  <span className={classNames('text-xs', quickError ? 'text-danger' : 'text-muted')}>{quickError || 'Save this person to the customer list of this landscape branch.'}</span>
                  <Button type="button" size="sm" disabled={quickM.isPending || !form.customer_name.trim()} onClick={() => quickM.mutate({ name: form.customer_name, phone: form.customer_phone })}>{quickM.isPending ? 'Adding…' : 'Add to customer list'}</Button>
                </div>
              )}
            </div>
            )}
            <AreaField label="Site area" error={err('site_area_sqft')} sqft={form.site_area_sqft} onChange={(v) => setForm((x) => ({ ...x, site_area_sqft: v }))} />
            <Field label="Site address" error={err('site_address')} className="sm:col-span-2"><Input value={form.site_address} onChange={set('site_address')} /></Field>
            <Field label="How did the enquiry come? (lead source)" error={err('lead_source')}>
              <Input list="lead-sources" value={form.lead_source} onChange={set('lead_source')} placeholder="Walk-in, Instagram, phone, reference…" />
              <datalist id="lead-sources"><option value="Walk-in" /><option value="Phone call" /><option value="WhatsApp" /><option value="Instagram" /><option value="Facebook" /><option value="Reference" /><option value="Website" /></datalist>
            </Field>
            <Field label="Plan wanted by the customer" error={err('plan_type')}>
              <Select value={form.plan_type} onChange={set('plan_type')}><option value="none">No plan</option><option value="2d">2D plan</option><option value="3d">3D plan</option><option value="both">2D and 3D plan</option></Select>
            </Field>
            <Field label="What the customer wants (requirements)" error={err('requirements')} className="sm:col-span-2"><Textarea rows={2} value={form.requirements} onChange={set('requirements')} placeholder="For example: party lawn for 100 guests, walkway, seating corner…" /></Field>
            <Field label="Plants / items asked for" error={err('items_needed')} className="sm:col-span-2"><Textarea rows={2} value={form.items_needed} onChange={set('items_needed')} placeholder="For example: 10 roses, 10 ixora, 10 mango trees, pebbles…" /></Field>
            <Field label="Site visit date" error={err('visit_date')}><Input type="date" value={form.visit_date} onChange={set('visit_date')} /></Field>
            <Field label="2D / 3D plan pictures (optional)" className="sm:col-span-2" error={err('plan_files')}>
              <label className="flex cursor-pointer flex-wrap items-center gap-2 rounded-xl border border-dashed border-leaf/50 px-3 py-2 text-sm text-leaf hover:bg-leaf-soft">
                <PlusIcon className="size-4" /> {planFiles.length ? `${planFiles.length} file${planFiles.length > 1 ? 's' : ''} picked` : 'Pick pictures or PDF'}
                <input type="file" multiple accept="image/*,application/pdf" className="hidden" disabled={Boolean(editingId)} onChange={(e) => { setPlanFiles([...planFiles, ...Array.from(e.target.files ?? [])]); e.target.value = ''; }} />
              </label>
              {planFiles.length > 0 && <ul className="mt-1 flex flex-wrap gap-2 text-xs text-muted">{planFiles.map((f, i) => <li key={i} className="flex items-center gap-1 rounded-lg border border-line px-2 py-1">{f.name}<button type="button" aria-label="Remove" className="hover:text-danger" onClick={() => setPlanFiles(planFiles.filter((_, k) => k !== i))}>×</button></li>)}</ul>}
              {editingId && <p className="mt-1 text-xs text-muted">To add pictures to this enquiry, open the project and use Enquiry details.</p>}
            </Field>
            <Field label="Notes" error={err('notes')} className="sm:col-span-2"><Textarea rows={3} value={form.notes} onChange={set('notes')} placeholder="Plants, design ideas, special instructions…" /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}