import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlusIcon, PencilSquareIcon, TrashIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import { FormCompanyField, useFormCompany, withCompany } from '../../components/FormCompanyField';
import { Badge, Button, Card, Field, Input, Modal, Spinner, Select } from '../../components/ui';
import Pagination from '../../components/Pagination';
import usePaged from '../../hooks/usePaged';

const empty = { name: '', code: '', type: 'shop', is_default: false, is_active: true, is_landscape: false };
const typeLabel = (t) => (t === 'godown' ? 'Godown' : 'Branch');
const selectCls = 'h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm focus:outline-none focus:ring-2 focus:ring-leaf/25';

export default function LocationsList() {
  const { activeCompany, can, isSuperAdmin } = useAuth();
  const { filterCompanyId, companyParams, companyHint, Filter } = useCompanyFilter();
  const { formCompanyId, setFormCompanyId } = useFormCompany();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(empty);
  const [errors, setErrors] = useState({});
  const [deleting, setDeleting] = useState(null);
  const [deleteError, setDeleteError] = useState('');

  const { data, isLoading, isError } = useQuery({
    queryKey: ['locations', activeCompany?.id, filterCompanyId],
    queryFn: () => api.get('/locations', { params: companyParams }).then((r) => r.data),
    enabled: Boolean(activeCompany),
  });
  const saveM = useMutation({
    mutationFn: (payload) => {
      const cid = payload.id ? (payload.company_id || formCompanyId) : formCompanyId;
      const body = { ...payload };
      delete body.company_id;
      return payload.id
        ? api.put(`/locations/${payload.id}`, body, withCompany(cid))
        : api.post('/locations', body, withCompany(cid));
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['locations'] }); setEditing(null); },
    onError: (err) => setErrors(err.response?.data?.errors ?? {}),
  });
  const deleteM = useMutation({
    mutationFn: (id) => api.delete(`/locations/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['locations'] }); setDeleting(null); setDeleteError(''); },
    onError: (err) => setDeleteError(err.response?.data?.message ?? 'Could not delete this location.'),
  });

  const openNew = () => { setForm(empty); setErrors({}); setFormCompanyId(filterCompanyId !== 'all' ? String(filterCompanyId) : formCompanyId); setEditing({}); };
  const openEdit = (l) => { setForm({ ...empty, ...l }); setFormCompanyId(l.company_id ? String(l.company_id) : formCompanyId); setErrors({}); setEditing(l); };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const err = (k) => errors[k]?.[0];
  const rows = data?.data ?? [];
  const { pageRows, meta, setPage } = usePaged(rows, 25);

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Locations</h1>
          <p className="text-sm text-muted">Branches and godowns that hold stock{companyHint}. Branches do everything; people based at a godown only work with stock transfers.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
            <Filter />
          {can('locations.manage') && <Button size="sm" onClick={openNew}><PlusIcon className="size-4" /> New location</Button>}
        </div>
      </div>

      <Card className="overflow-hidden">
        {isLoading ? <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
          : isError ? <div className="px-4 py-12 text-center text-sm text-muted">Couldn't load locations.</div>
          : rows.length === 0 ? <div className="px-4 py-16 text-center text-sm text-muted">No locations yet.</div>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-line text-left text-faint">
                  <th className="microlabel px-4 py-2.5 font-semibold">Code</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Name</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Type</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Main</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Status</th>
                  <th className="microlabel px-4 py-2.5" />
                </tr></thead>
                <tbody>
                  {pageRows.map((l) => (
                    <tr key={l.id} className="border-b border-line/60 last:border-0 hover:bg-sidebar/60">
                      <td className="tnum px-4 py-2.5 text-xs">{l.code}</td>
                      <td className="px-4 py-2.5 font-medium">{l.name}</td>
                      <td className="px-4 py-2.5"><Badge tone={l.type === 'shop' ? 'info' : 'default'}>{typeLabel(l.type)}</Badge>{l.is_landscape && <Badge tone="active" className="ml-1.5">Landscape</Badge>}</td>
                      <td className="px-4 py-2.5">{l.is_default ? <Badge tone="active">main</Badge> : <span className="text-muted">—</span>}</td>
                      <td className="px-4 py-2.5"><Badge tone={l.is_active ? 'active' : 'inactive'}>{l.is_active ? 'active' : 'inactive'}</Badge></td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center justify-end gap-1.5">
                          {can('locations.manage') && <button onClick={() => openEdit(l)} className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-ink" aria-label="Edit"><PencilSquareIcon className="size-4" /></button>}
                          {can('locations.manage') && <button onClick={() => setDeleting(l)} className="rounded-lg p-1.5 text-muted hover:bg-paper hover:text-danger" aria-label="Delete"><TrashIcon className="size-4" /></button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <div className="border-t border-line px-3"><Pagination meta={meta} onPage={setPage} /></div>
      </Card>

      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing?.id ? `Edit ${editing.name}` : 'New location'}
        footer={<>
          <Button variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
          <Button size="sm" disabled={saveM.isPending || (isSuperAdmin && !formCompanyId)} onClick={() => saveM.mutate({ ...form, id: editing?.id, company_id: formCompanyId })}>{saveM.isPending ? <Spinner className="border-white/40 border-t-white" /> : 'Save'}</Button>
        </>}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormCompanyField value={formCompanyId} onChange={setFormCompanyId} className="sm:col-span-2" />
          <Field label="Name" required error={err('name')}><Input value={form.name} onChange={set('name')} /></Field>
          <Field label="Code" required error={err('code')}><Input value={form.code} onChange={set('code')} placeholder="GDN" /></Field>
          <Field label="Type" error={err('type')}>
            <Select value={form.type} onChange={set('type')} className={selectCls}><option value="shop">Branch</option><option value="godown">Godown</option></Select>
          </Field>
          <Field label="Main location">
            <Select value={form.is_default ? '1' : '0'} onChange={(e) => setForm((f) => ({ ...f, is_default: e.target.value === '1' }))} className={selectCls}><option value="0">No</option><option value="1">Yes</option></Select>
          </Field>
          {form.type !== 'godown' && (
            <Field label="Landscape division">
              <Select value={form.is_landscape ? '1' : '0'} onChange={(e) => setForm((f) => ({ ...f, is_landscape: e.target.value === '1' }))} className={selectCls}><option value="0">No</option><option value="1">Yes — handles landscaping projects</option></Select>
            </Field>
          )}
          <Field label="Status">
            <Select value={form.is_active ? '1' : '0'} onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.value === '1' }))} className={selectCls}><option value="1">Active</option><option value="0">Inactive</option></Select>
          </Field>
        </div>
      </Modal>

      <Modal open={Boolean(deleting)} onClose={() => setDeleting(null)} title="Delete location"
        footer={<>
          <Button variant="ghost" size="sm" onClick={() => setDeleting(null)}>Cancel</Button>
          <Button variant="danger" size="sm" disabled={deleteM.isPending} onClick={() => { setDeleteError(''); deleteM.mutate(deleting.id); }}>Delete</Button>
        </>}
      ><>
          <p className="text-sm text-muted">Delete <span className="font-medium text-ink">{deleting?.name}</span>?</p>
          {deleteError && <p className="mt-3 text-sm text-danger">{deleteError}</p>}
        </></Modal>
    </div>
  );
}
