import { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BuildingOffice2Icon,
  BuildingStorefrontIcon,
  HomeModernIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import useSubmitLock from '../../hooks/useSubmitLock';
import { fieldError } from '../../lib/formErrors';
import { Badge, Button, Card, Field, Input, Modal, Spinner, Select } from '../../components/ui';
import LocationFormModal, { blankLocation } from './LocationFormModal';
import { ImageUpload, mediaUrl } from '../../components/media';
import StatusToggle from '../../components/StatusToggle';
import { useToast } from '../../lib/toast';
import Pagination from '../../components/Pagination';
import usePaged from '../../hooks/usePaged';

const empty = {
  name: '', code: '', gst_number: '', legal_name: '', state: '', state_code: '',
  phone: '', email: '', address: '', description: '', logo: null, is_active: true,
};
const selectCls = 'h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25';

const COMPANY_FIELDS = [
  'name', 'code', 'gst_number', 'legal_name', 'state', 'state_code',
  'phone', 'email', 'address', 'description', 'logo', 'is_active',
];

function buildCompanyPayload(form, id) {
  const payload = {};
  for (const key of COMPANY_FIELDS) {
    if (key in form) payload[key] = form[key];
  }
  if (payload.logo?.startsWith?.('blob:') || payload.logo?.startsWith?.('data:')) {
    delete payload.logo;
  }
  if (id) payload.id = id;
  else delete payload.code;
  return payload;
}

export default function CompaniesList() {
  const { isSuperAdmin, refreshCompanies, booting } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState({});
  const [uploadBusy, setUploadBusy] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [locModal, setLocModal] = useState({ open: false, companyId: null, initial: blankLocation('shop'), codes: [] });
  const [statusFilter, setStatusFilter] = useState('all');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['companies', debounced],
    queryFn: () => api.get('/companies', { params: debounced ? { search: debounced } : {} }).then((r) => r.data),
    enabled: !booting && isSuperAdmin,
    retry: 1,
  });

  const saveM = useMutation({
    mutationFn: (payload) => {
      const body = { ...payload };
      if (body.logo) body.photo = body.logo;
      return payload.id ? api.put(`/companies/${payload.id}`, body) : api.post('/companies', body);
    },
    onSuccess: async (_r, payload) => {
      await queryClient.invalidateQueries({ queryKey: ['companies'] });
      await refetch();
      await refreshCompanies();
      setEditing(null);
      if (!payload.id) setSearch('');
      toast.success(payload.id ? 'Company updated.' : 'Company created.');
    },
    onError: (err) => {
      setErrors(err.response?.data?.errors ?? {});
      toast.error(err.response?.data?.message ?? 'Could not save company.');
    },
  });
  const { submit, release, locked } = useSubmitLock(saveM.isPending);

  const deleteM = useMutation({
    mutationFn: (id) => api.delete(`/companies/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['companies'] });
      refreshCompanies();
      setDeleting(null);
      toast.success('Company deleted.');
    },
    onError: (err) => { setDeleting(null); toast.error(err.response?.data?.message ?? 'Could not delete company.'); },
  });

  useEffect(() => {
    const editId = location.state?.editId;
    if (!editId || !isSuperAdmin) return;
    const row = (data?.data ?? []).find((c) => String(c.id) === String(editId));
    if (!row) return;
    setForm({ ...empty, ...row, logo: row.logo ?? row.photo ?? null });
    setErrors({});
    setEditing(row);
    navigate(location.pathname, { replace: true, state: null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state?.editId, data?.data, isSuperAdmin]);

  async function onToggle(c, next) {
    if (c.is_protected && !next) {
      toast.error('This company cannot be deactivated.');
      return;
    }
    await api.patch(`/companies/${c.id}/status`, { is_active: next });
    toast.success(`${c.name} ${next ? 'activated' : 'deactivated'}`);
    await queryClient.invalidateQueries({ queryKey: ['companies'] });
    await refreshCompanies();
  }

  if (booting) {
    return (
      <div className="flex justify-center py-16">
        <Spinner className="size-6" />
      </div>
    );
  }

  if (!isSuperAdmin) {
    return (
      <div className="p-6">
        <Card className="p-10 text-center text-sm text-muted">
          Company management is available to HO super admins only.
        </Card>
      </div>
    );
  }

  const openNew = () => { setForm(empty); setErrors({}); setEditing({}); };
  const openEdit = (c) => {
    setForm({ ...empty, ...c, logo: c.logo ?? c.photo ?? null });
    setErrors({});
    setEditing(c);
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const err = (k) => fieldError(errors, k);
  const allRows = data?.data ?? [];
  const rows = allRows.filter((c) => {
    if (statusFilter === 'active') return c.is_active;
    if (statusFilter === 'inactive') return !c.is_active;
    return true;
  });
  const { pageRows, meta, setPage } = usePaged(rows, 24, statusFilter);

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Companies</h1>
          <p className="text-sm text-muted">All your shops / companies. Each has its own stock, bills and staff.</p>
        </div>
        <Button size="sm" onClick={openNew}><PlusIcon className="size-4" /> Add company</Button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative max-w-md flex-1">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, code, email, phone…"
            className="h-10 w-full rounded-xl border border-line bg-surface pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25"
          />
        </div>
        <div className="flex rounded-xl border border-line p-0.5">
          {[
            { key: 'all', label: 'All' },
            { key: 'active', label: 'Active' },
            { key: 'inactive', label: 'Inactive' },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${statusFilter === tab.key ? 'bg-leaf text-white' : 'text-muted hover:text-ink'}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
      ) : isError ? (
        <Card className="space-y-3 px-4 py-12 text-center text-sm">
          <p className="text-muted">Couldn&apos;t load companies.</p>
          <p className="text-xs text-danger">{error?.response?.data?.message ?? error?.message ?? 'Server error — try again.'}</p>
          <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
        </Card>
      ) : rows.length === 0 ? (
        <Card className="px-4 py-16 text-center text-sm text-muted">
          {debounced
            ? `No companies match “${debounced}”.`
            : statusFilter === 'inactive'
              ? 'No inactive companies.'
              : statusFilter === 'active'
                ? 'No active companies yet.'
                : allRows.length > 0
                  ? 'No companies match the current filter.'
                  : 'No companies yet.'}
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {pageRows.map((c) => {
            const locs = c.branches ?? [];
            const nBranch = c.branches_count ?? locs.filter((l) => l.type !== 'godown').length;
            const nGodown = c.godowns_count ?? locs.filter((l) => l.type === 'godown').length;
            const shown = locs.slice(0, 4);
            const stop = (e) => e.stopPropagation();
            const addLoc = (type) => setLocModal({ open: true, companyId: c.id, initial: blankLocation(type), codes: locs.map((l) => l.code) });
            return (
              <Card key={c.id} className={`flex flex-col overflow-hidden p-0 transition hover:shadow-soft ${c.is_active ? '' : 'opacity-75'}`}>
                <button type="button" onClick={() => navigate(`/companies/${c.id}`)} className="flex flex-1 flex-col p-4 text-left">
                  <div className="flex items-start gap-3">
                    <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-leaf-soft">
                      {(c.logo || c.photo)
                        ? <img src={mediaUrl(c.logo || c.photo)} alt="" className="size-full object-cover" />
                        : <BuildingOffice2Icon className="size-7 text-leaf/50" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="truncate text-base font-semibold">{c.name}</p>
                        <Badge tone={c.is_active ? 'active' : 'inactive'}>{c.is_active ? 'Active' : 'Inactive'}</Badge>
                      </div>
                      <p className="tnum text-xs text-muted">{c.code}</p>
                      <p className="mt-0.5 truncate text-xs text-muted">{[c.phone, c.email].filter(Boolean).join(' · ') || c.address || 'No contact added'}</p>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                    {[['Branches', nBranch, 'text-leaf'], ['Godowns', nGodown, 'text-ink'], ['Users', c.users_count ?? 0, 'text-ink']].map(([label, n, tone]) => (
                      <div key={label} className="rounded-xl bg-paper px-2 py-2">
                        <div className={`tnum text-lg font-semibold leading-none ${tone}`}>{n}</div>
                        <div className="mt-1 text-[11px] text-muted">{label}</div>
                      </div>
                    ))}
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {locs.length === 0 && <span className="text-xs text-muted">No branch or godown yet — add one below.</span>}
                    {shown.map((l) => (
                      <span key={l.id} className={`inline-flex max-w-full items-center gap-1 rounded-full border border-line px-2 py-0.5 text-[11px] ${l.is_active ? '' : 'opacity-60'}`} title={`${l.name} · ${l.type === 'godown' ? 'Godown' : 'Branch'}`}>
                        {l.type === 'godown' ? <HomeModernIcon className="size-3 shrink-0 text-muted" /> : <BuildingStorefrontIcon className="size-3 shrink-0 text-leaf" />}
                        <span className="truncate">{l.name}</span>
                        {l.is_default && <span className="text-leaf">★</span>}
                      </span>
                    ))}
                    {locs.length > shown.length && <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] text-muted">+{locs.length - shown.length} more</span>}
                  </div>
                </button>

                <div className="flex items-center justify-between gap-2 border-t border-line bg-paper/50 px-3 py-2" onClick={stop}>
                  <StatusToggle active={Boolean(c.is_active)} onToggle={(next) => onToggle(c, next)} />
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={() => addLoc('shop')} className="rounded-lg border border-line bg-surface px-2 py-1 text-[11px] font-medium text-leaf hover:bg-leaf-soft">+ Branch</button>
                    <button type="button" onClick={() => addLoc('godown')} className="rounded-lg border border-line bg-surface px-2 py-1 text-[11px] font-medium text-leaf hover:bg-leaf-soft">+ Godown</button>
                    <button type="button" onClick={() => openEdit(c)} className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink" aria-label="Edit"><PencilSquareIcon className="size-4" /></button>
                    {!c.is_protected && (
                      <button type="button" onClick={() => setDeleting(c)} className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-danger" aria-label="Delete"><TrashIcon className="size-4" /></button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
      <Pagination meta={meta} onPage={setPage} />

      <Modal
        open={editing !== null}
        onClose={() => { if (!saveM.isPending) setEditing(null); }}
        title={editing?.id ? `Edit ${editing.name}` : 'Add company'}
        dismissible={!saveM.isPending}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditing(null)} disabled={saveM.isPending}>Cancel</Button>
            <Button size="sm" disabled={locked || uploadBusy} onClick={() => submit(() => {
              if (!form.name?.trim()) {
                setErrors({ name: 'Company name is required.' });
                toast.error('Enter a company name.');
                release();
                return;
              }
              saveM.mutate(buildCompanyPayload(form, editing?.id), { onSettled: release });
            })}>
              {saveM.isPending ? <Spinner className="border-white/40 border-t-white" /> : 'Save'}
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Logo / photo">
              <ImageUpload value={form.logo} onChange={(url) => setForm((f) => ({ ...f, logo: url }))} shape="rounded" onBusyChange={setUploadBusy} />
            </Field>
          </div>
          <Field label="Name" required error={err('name')}><Input value={form.name} onChange={set('name')} /></Field>
          {editing?.id ? (
            <Field label="Code"><Input value={form.code} disabled readOnly className="bg-paper text-muted" /></Field>
          ) : (
            <div className="text-xs text-muted">Company code is generated automatically when you save.</div>
          )}
          <Field label="GST number" error={err('gst_number')}><Input value={form.gst_number || ''} onChange={set('gst_number')} /></Field>
          <Field label="Legal name" error={err('legal_name')}><Input value={form.legal_name || ''} onChange={set('legal_name')} /></Field>
          <Field label="State" error={err('state')}><Input value={form.state || ''} onChange={set('state')} /></Field>
          <Field label="State code" error={err('state_code')}><Input value={form.state_code || ''} onChange={set('state_code')} placeholder="32" /></Field>
          <Field label="Phone" error={err('phone')}><Input value={form.phone || ''} onChange={set('phone')} /></Field>
          <Field label="Email" error={err('email')}><Input value={form.email || ''} onChange={set('email')} /></Field>
          <div className="sm:col-span-2">
            <Field label="Address" error={err('address')}><Input value={form.address || ''} onChange={set('address')} /></Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Description" error={err('description')}>
              <textarea
                value={form.description || ''}
                onChange={set('description')}
                rows={2}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25"
              />
            </Field>
          </div>
          <Field label="Status">
            <Select value={form.is_active ? '1' : '0'} onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.value === '1' }))} className={selectCls}>
              <option value="1">Active</option>
              <option value="0">Inactive</option>
            </Select>
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="Delete company"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" size="sm" disabled={deleteM.isPending} onClick={() => deleteM.mutate(deleting.id)}>Delete</Button>
          </>
        }
      >
        <p className="text-sm text-muted">
          Delete <span className="font-medium text-ink">{deleting?.name}</span>?
        </p>
        <p className="mt-2 text-xs text-muted">
          Only an empty company can be deleted. If it has any products, bills, customers, suppliers or users,
          it will not be deleted — make it <b>Inactive</b> instead so nothing is lost.
        </p>
      </Modal>
      <LocationFormModal open={locModal.open} onClose={() => setLocModal((m) => ({ ...m, open: false }))} companyId={locModal.companyId} initial={locModal.initial} existingCodes={locModal.codes} />
    </div>
  );
}