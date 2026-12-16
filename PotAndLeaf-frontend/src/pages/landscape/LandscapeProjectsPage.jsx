import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MagnifyingGlassIcon, BanknotesIcon, ChartBarIcon, CheckCircleIcon, CurrencyRupeeIcon, FolderOpenIcon, PencilSquareIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import { Link } from 'react-router-dom';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../lib/toast';
import { useConfirm } from '../../lib/confirm';
import { apiMessage } from '../../lib/formErrors';
import { Badge, Button, Card, Field, Input, Modal, Select, Spinner, StatCard, Textarea } from '../../components/ui';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import Pagination from '../../components/Pagination';
import { classNames, formatCurrency, formatDate } from '../../lib/format';
import { formatArea } from '../../lib/area';
import { AreaField, PettyCashCard } from './LandscapeExtras';
import { TONES, Tile } from './LandscapeUi';

const STATUS_LABEL = { enquiry: 'Enquiry', quoted: 'Quoted', approved: 'Approved', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };
const STATUS_TONE = { enquiry: 'info', quoted: 'warning', approved: 'info', in_progress: 'warning', completed: 'active', cancelled: 'blocked' };
const FLOW = [['enquiry', 'Enquiry'], ['quoted', 'Quoted'], ['approved', 'Approved'], ['in_progress', 'In progress'], ['completed', 'Completed']];
const FLOW_TONE = { enquiry: 'blue', quoted: 'amber', approved: 'violet', in_progress: 'rose', completed: 'green' };
const blank = () => ({ title: '', location_id: '', customer_id: '', customer_name: '', customer_phone: '', service_type: 'outdoor_landscaping', site_address: '', site_area_sqft: '', visit_date: '', start_date: '', end_date: '', quoted_amount: '', advance_received: '', status: 'enquiry', notes: '', lead_source: '', plan_type: 'none', requirements: '', items_needed: '' });

/** Landscaping jobs of the company's landscape division(s). */
export default function LandscapeProjectsPage() {
  const { can, activeCompany, isSuperAdmin } = useAuth();
  const { companyParams, Filter, setFilterCompanyId } = useCompanyFilter();
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [form, setForm] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [errors, setErrors] = useState({});
  const [pettyOpen, setPettyOpen] = useState(false);
  const [quick, setQuick] = useState(null);   // quick-add customer: { name, phone, error }

  // HO sees the landscape branches of every company; customers come from the chosen branch's company.
  const [custCo, setCustCo] = useState('');
  const fdQ = useQuery({
    queryKey: ['landscape-form', activeCompany?.id, isSuperAdmin, custCo],
    queryFn: () => api.get('/landscape/form-data', { params: { ...(isSuperAdmin ? { company_id: 'all' } : {}), customer_company_id: custCo || undefined } }).then((r) => r.data.data),
    enabled: Boolean(activeCompany),
    keepPreviousData: true,
  });
  const fd = fdQ.data;
  const divM = useMutation({
    mutationFn: (id) => api.post(`/landscape/divisions/${id}/enable`),
    onSuccess: (res) => { toast.success(res?.data?.message ?? 'Landscape division switched on.'); queryClient.invalidateQueries({ queryKey: ['landscape-form'] }); queryClient.invalidateQueries({ queryKey: ['landscape'] }); },
    onError: (e) => toast.error(e?.response?.data?.message ?? 'Could not switch it on.'),
  });
  const divLabel = (d) => (isSuperAdmin && d.company ? `${d.company} — ${d.name}` : d.name);
  const coOf = (id) => fd?.divisions?.find((d) => d.id === id)?.company_id ?? '';
  const listQ = useQuery({
    queryKey: ['landscape', activeCompany?.id, companyParams, status, search, page],
    queryFn: () => api.get('/landscape/projects', { params: { ...companyParams, status: status || undefined, search: search || undefined, page } }).then((r) => r.data),
    enabled: Boolean(activeCompany),
    placeholderData: keepPreviousData,
  });
  const rows = listQ.data?.data ?? [];
  const sum = listQ.data?.summary ?? {};

  const saveM = useMutation({
    mutationFn: (f) => {
      const body = {
        ...f,
        site_area_sqft: f.site_area_sqft === '' ? null : Number(f.site_area_sqft),
        quoted_amount: Number(f.quoted_amount) || 0, advance_received: Number(f.advance_received) || 0,
        customer_id: f.customer_id || null, visit_date: f.visit_date || null, start_date: f.start_date || null, end_date: f.end_date || null,
      };
      return editingId ? api.put(`/landscape/projects/${editingId}`, body) : api.post('/landscape/projects', body);
    },
    onSuccess: (res, f) => {
      // Show the saved project: clear the search / status and, for HO, switch the company filter to the project's company.
      setSearch(''); setStatus(''); setPage(1);
      if (isSuperAdmin) setFilterCompanyId(String(coOf(f.location_id) || 'all'));
      queryClient.invalidateQueries({ queryKey: ['landscape'] }); toast.success(res?.data?.message || 'Saved.'); setForm(null); setQuick(null);
    },
    onError: (e) => { setErrors(e.response?.data?.errors ?? {}); toast.error(apiMessage(e, 'Could not save.')); },
  });
  const quickM = useMutation({
    mutationFn: (q) => api.post('/customers', { name: q.name, phone: q.phone || null, type: 'retail', location_id: form?.location_id || null }, withCompany(custCo || activeCompany?.id)),
    onSuccess: async (res) => {
      const c = res?.data?.data;
      await queryClient.invalidateQueries({ queryKey: ['landscape-form'] });
      if (c) setForm((f) => ({ ...f, customer_id: c.id, customer_name: c.name, customer_phone: c.phone ?? '' }));
      setQuick(null); toast.success('Customer added.');
    },
    onError: (e) => setQuick((q) => ({ ...q, error: e.response?.data?.errors?.name?.[0] ?? e.response?.data?.errors?.phone?.[0] ?? apiMessage(e, 'Could not add the customer.') })),
  });
  const delM = useMutation({
    mutationFn: (id) => api.delete(`/landscape/projects/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['landscape'] }); toast.success('Project deleted.'); },
    onError: (e) => toast.error(apiMessage(e, 'Could not delete.')),
  });

  const openNew = () => { setErrors({}); setEditingId(null); setForm({ ...blank(), location_id: fd?.divisions?.[0]?.id ?? '' }); setCustCo(fd?.divisions?.[0]?.company_id ?? ''); };
  const openEdit = (p) => {
    setErrors({}); setEditingId(p.id); setCustCo(coOf(p.location_id));
    setForm({ ...blank(), ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ?? ''])) });
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const pickCustomer = (e) => {
    const c = fd?.customers?.find((x) => x.id === e.target.value);
    setForm((f) => ({ ...f, customer_id: e.target.value, customer_name: c?.name ?? f.customer_name, customer_phone: c?.phone ?? f.customer_phone }));
  };
  const err = (k) => errors[k]?.[0];
  const noDivision = fd && (fd.divisions?.length ?? 0) === 0;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-emerald-700 via-leaf-hover to-leaf p-5 text-white shadow-md sm:p-7">
        <div className="pointer-events-none absolute -right-10 -top-10 size-48 rounded-full bg-white/10" />
        <div className="pointer-events-none absolute -bottom-16 right-24 size-40 rounded-full bg-white/10" />
        <div className="relative flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Landscaping Projects</h1>
            <p className="text-sm text-white/80">Plan. Design. Create beautiful spaces.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
          {!noDivision && <button type="button" onClick={() => setPettyOpen(true)} className="inline-flex items-center gap-1.5 rounded-xl border border-white/40 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white hover:bg-white/20"><BanknotesIcon className="size-4" /> Petty cash</button>}
          {!noDivision && can('landscape.manage') && <button type="button" onClick={openNew} className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-emerald-700 shadow hover:bg-leaf-soft"><PlusIcon className="size-4" /> New Project</button>}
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

      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between"><div className="text-sm font-semibold text-leaf">Project workflow</div><div className="text-xs text-muted">Tap a stage to filter</div></div>
        <div className="flex items-stretch gap-1 overflow-x-auto">
          {FLOW.map(([k, l], i) => (
            <div key={k} className="flex flex-1 items-center gap-1">
              <button type="button" onClick={() => { setStatus(status === k ? '' : k); setPage(1); }}
                className={classNames('flex min-w-[96px] flex-1 flex-col items-center rounded-xl px-2 py-2 text-center text-xs', status === k ? 'bg-leaf-soft ring-1 ring-leaf/40' : 'hover:bg-paper')}>
                <span className={classNames('mb-1 flex size-9 items-center justify-center rounded-full text-sm font-semibold', (sum.by_status?.[k] ?? 0) > 0 ? TONES[FLOW_TONE[k]].solid : 'bg-paper text-faint')}>{sum.by_status?.[k] ?? 0}</span>
                <span className="font-medium text-ink">{i + 1}. {l}</span>
              </button>
              {i < FLOW.length - 1 && <span className="text-faint">→</span>}
            </div>
          ))}
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="space-y-3 border-b border-line bg-leaf-soft/30 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold">Projects <span className="ml-1 rounded-full bg-white px-2 py-0.5 text-xs font-medium text-muted">{listQ.data?.meta?.total ?? rows.length}</span></div>
            {status && <button type="button" className="text-xs font-medium text-leaf hover:underline" onClick={() => setStatus('')}>Show all stages</button>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Input icon={MagnifyingGlassIcon} name="landscape-search" autoComplete="off" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search project no., title, customer or site" />
            </div>
            <div className="w-44"><Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All stages</option>{(fd?.statuses ?? Object.keys(STATUS_LABEL)).map((s) => <option key={s} value={s}>{STATUS_LABEL[s] ?? s}</option>)}</Select></div>
            {isSuperAdmin && <Filter />}
          </div>
        </div>
        {listQ.isLoading ? <div className="flex justify-center py-16"><Spinner className="size-6" /></div> : rows.length === 0 ? (
          <div className="px-4 py-14 text-center text-sm text-muted">No projects yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-line bg-leaf-soft/50 text-left text-muted">
                <th className="microlabel px-4 py-2.5 font-semibold">Project</th>
                <th className="microlabel px-4 py-2.5 font-semibold">Customer / site</th>
                <th className="microlabel px-4 py-2.5 font-semibold">Service</th>
                <th className="microlabel px-4 py-2.5 font-semibold">Dates</th>
                <th className="microlabel px-4 py-2.5 text-right font-semibold">Quoted</th>
                <th className="microlabel px-4 py-2.5 text-right font-semibold">Balance</th>
                <th className="microlabel px-4 py-2.5 font-semibold">Status</th>
                <th className="px-4 py-2.5" />
              </tr></thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} className="border-b border-line/60 align-top transition-colors last:border-0 hover:bg-leaf-soft/30">
                    <td className="px-4 py-2.5"><div className="flex items-start gap-3"><Link to={`/landscape/${p.id}`} className="size-11 shrink-0 overflow-hidden rounded-lg bg-leaf-soft">{p.cover ? <img src={p.cover} alt="" className="size-full object-cover" /> : <span className="flex size-full items-center justify-center text-leaf">🌿</span>}</Link><div className="min-w-0"><Link to={`/landscape/${p.id}`} className="font-medium text-leaf hover:underline">{p.title}</Link><div className="tnum text-xs text-muted">{p.company ? `${p.company} · ` : ''}{p.project_no} · {p.location}</div></div></div></td>
                    <td className="px-4 py-2.5"><div>{p.customer_name || '—'}</div><div className="text-xs text-muted">{p.site_address}{p.site_area_sqft ? ` · ${formatArea(p.site_area_sqft)}` : ''}</div></td>
                    <td className="px-4 py-2.5 text-muted">{p.service}</td>
                    <td className="px-4 py-2.5 text-xs text-muted">{p.start_date ? `${formatDate(p.start_date)}${p.end_date ? ` – ${formatDate(p.end_date)}` : ''}` : (p.visit_date ? `Visit ${formatDate(p.visit_date)}` : '—')}</td>
                    <td className="tnum px-4 py-2.5 text-right">{formatCurrency(p.quoted_amount)}</td>
                    <td className="tnum px-4 py-2.5 text-right text-muted">{formatCurrency(p.balance)}</td>
                    <td className="px-4 py-2.5"><Badge tone={STATUS_TONE[p.status] ?? 'default'}>{STATUS_LABEL[p.status] ?? p.status}</Badge></td>
                    <td className="px-4 py-2.5">
                      {can('landscape.manage') && (
                        <div className="flex items-center justify-end gap-1">
                          <Link to={`/landscape/${p.id}`} className="rounded-lg bg-leaf-soft px-3 py-1.5 text-xs font-semibold text-leaf hover:bg-leaf hover:text-white">Open</Link>
                          <button type="button" onClick={() => openEdit(p)} className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink" aria-label="Edit"><PencilSquareIcon className="size-4" /></button>
                          <button type="button" aria-label="Delete" className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-danger"
                            onClick={async () => { if (await confirm({ title: 'Delete this project?', message: `${p.project_no} — ${p.title}`, confirmLabel: 'Delete' })) delM.mutate(p.id); }}><TrashIcon className="size-4" /></button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t border-line px-3"><Pagination meta={listQ.data?.meta} onPage={setPage} /></div>
      </Card>

      <Modal open={pettyOpen} onClose={() => setPettyOpen(false)} title="Petty cash for projects" size="xl">
        <PettyCashCard staff={fd?.staff ?? []} canManage={can('landscape.manage')} bare />
      </Modal>

      <Modal open={Boolean(form)} onClose={() => setForm(null)} title={editingId ? 'Edit project' : 'New landscape project'} size="lg"
        footer={<><Button variant="ghost" size="sm" onClick={() => setForm(null)}>Cancel</Button><Button size="sm" disabled={saveM.isPending || !form?.title || !form?.location_id} onClick={() => saveM.mutate(form)}>Save</Button></>}
      >
        {form && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Project title" required error={err('title')} className="sm:col-span-2"><Input value={form.title} onChange={set('title')} placeholder="e.g. Terrace garden — Mr. Nair" /></Field>
            <Field label="Landscape division" required error={err('location_id')}>
              <Select value={form.location_id} onChange={(e) => { set('location_id')(e); setCustCo(coOf(e.target.value)); }}>{(fd?.divisions ?? []).map((d) => <option key={d.id} value={d.id}>{divLabel(d)}</option>)}</Select>
            </Field>
            <Field label="Service" required error={err('service_type')}>
              <Select value={form.service_type} onChange={set('service_type')}>{(fd?.services ?? []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select>
            </Field>
            <Field label="Customer (optional)">
              <Select value={form.customer_id} onChange={pickCustomer}><option value="">Not in the customer list</option>{(fd?.customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
              {!quick && can('customers.create') && <button type="button" className="mt-1 text-xs font-medium text-leaf hover:underline" onClick={() => setQuick({ name: form.customer_name || '', phone: form.customer_phone || '', error: '' })}>+ Quick add customer</button>}
            </Field>
            {quick && (
              <div className="col-span-full rounded-xl border border-leaf/30 bg-leaf-soft/40 p-3 sm:col-span-2">
                <div className="mb-2 text-xs font-semibold text-leaf">Quick add customer <span className="font-normal text-muted">(saved to the customer list of this landscape branch)</span></div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input placeholder="Customer name" value={quick.name} onChange={(e) => setQuick({ ...quick, name: e.target.value, error: '' })} />
                  <Input placeholder="Phone" value={quick.phone} onChange={(e) => setQuick({ ...quick, phone: e.target.value, error: '' })} />
                </div>
                {quick.error && <div className="mt-1 text-xs text-danger">{quick.error}</div>}
                <div className="mt-2 flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => setQuick(null)}>Cancel</Button><Button size="sm" disabled={quickM.isPending || !quick.name.trim()} onClick={() => quickM.mutate(quick)}>Add customer</Button></div>
              </div>
            )}
            <Field label="Customer name" error={err('customer_name')}><Input value={form.customer_name} onChange={set('customer_name')} /></Field>
            <Field label="Phone" error={err('customer_phone')}><Input value={form.customer_phone} onChange={set('customer_phone')} /></Field>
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
            <Field label="Status" required error={err('status')}>
              <Select value={form.status} onChange={set('status')}>{Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
            </Field>
            <Field label="Work starts" error={err('start_date')}><Input type="date" value={form.start_date} onChange={set('start_date')} /></Field>
            <Field label="Work ends" error={err('end_date')}><Input type="date" value={form.end_date} onChange={set('end_date')} /></Field>
            <Field label="Quoted amount (₹)" error={err('quoted_amount')}><Input type="number" step="0.01" min="0" value={form.quoted_amount} onChange={set('quoted_amount')} /></Field>
            <Field label="Advance received (₹)" error={err('advance_received')}><Input type="number" step="0.01" min="0" value={form.advance_received} onChange={set('advance_received')} /></Field>
            <Field label="Notes" error={err('notes')} className="sm:col-span-2"><Textarea rows={3} value={form.notes} onChange={set('notes')} placeholder="Plants, design ideas, special instructions…" /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
