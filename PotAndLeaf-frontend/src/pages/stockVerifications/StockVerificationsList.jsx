import { useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { CheckCircleIcon, PlusIcon, XCircleIcon, PaperAirplaneIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import { recordDetailPath, resolveRecordCompany, defaultCreateCompanyId } from '../../lib/recordCompany';
import { Badge, Button, Card, Field, Input, Modal, Spinner } from '../../components/ui';
import { formatDate } from '../../lib/format';
import { ListToolbar, useListFilters } from '../../components/ListToolbar';
import { exportList } from '../../lib/exportList';
import Pagination from '../../components/Pagination';

// A submitted count changes the stock at once ("Needs check"); head office / admin then mark it verified.
const STATUS_LABEL = { applied: 'Needs check', verified: 'Verified', submitted: 'Submitted (old)' };
const STATUS_TONE = { applied: 'warning', verified: 'active' };

const STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'applied', label: 'Needs check' },
  { value: 'verified', label: 'Verified' },
  { value: 'submitted', label: 'Submitted (old)' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
];

export default function StockVerificationsList() {
  const { activeCompany, can, companyId, isSuperAdmin } = useAuth();
  const { filterCompanyId, companyParams, companyHint, Filter } = useCompanyFilter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const lf = useListFilters();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [rejecting, setRejecting] = useState(null); // verification being rejected
  const [reason, setReason] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['stock-verifications'] });
    queryClient.invalidateQueries({ queryKey: ['inventory'] });
  };

  const recordCtx = { filterCompanyId, companyId };

  const { data, isLoading, isError } = useQuery({
    queryKey: ['stock-verifications', activeCompany?.id, filterCompanyId, status, debounced, lf.key],
    queryFn: () => api.get('/stock-verifications', { params: { ...companyParams, status, search: debounced, ...lf.params } }).then((r) => r.data),
    enabled: Boolean(activeCompany),
    placeholderData: keepPreviousData,
  });

  const submitM = useMutation({
    mutationFn: (v) => api.post(`/stock-verifications/${v.id}/submit`, {}, withCompany(resolveRecordCompany(v, recordCtx))),
    onSuccess: invalidate,
  });
  const verifyM = useMutation({
    mutationFn: (v) => api.post(`/stock-verifications/${v.id}/verify`, {}, withCompany(resolveRecordCompany(v, recordCtx))),
    onSuccess: invalidate,
  });
  const approveM = useMutation({
    mutationFn: (v) => api.post(`/stock-verifications/${v.id}/approve`, {}, withCompany(resolveRecordCompany(v, recordCtx))),
    onSuccess: invalidate,
  });
  const rejectM = useMutation({
    mutationFn: ({ v, reason }) => api.post(`/stock-verifications/${v.id}/reject`, { reason }, withCompany(resolveRecordCompany(v, recordCtx))),
    onSuccess: () => {
      invalidate();
      setRejecting(null);
      setReason('');
    },
  });

  const rows = data?.data ?? [];
  const newCountPath = (() => {
    const createCompanyId = defaultCreateCompanyId({ filterCompanyId, companyId });
    return createCompanyId && isSuperAdmin ? `/stock-verifications/new?company_id=${createCompanyId}` : '/stock-verifications/new';
  })();

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Stock verification</h1>
          <p className="text-sm text-muted">Count what is really on the shelf. When you submit, the system stock is set to your count at once and head office / admin check it afterwards{companyHint}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
            <Filter />
          {can('stock_verifications.create') && (
            <Link to={newCountPath}>
              <Button size="sm">
                <PlusIcon className="size-4" /> New count
              </Button>
            </Link>
          )}
        </div>
      </div>

      <div className="relative max-w-md">
        <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search count no…" className="pl-9" />
      </div>

      <ListToolbar lf={lf} withLocation companyParams={companyParams} placeholder={''} withSearch={false}
        onExport={() => exportList({ url: '/stock-verifications', params: { ...companyParams, status, ...lf.filters, search: debounced }, filename: 'stock-counts', columns: [['Count no', (r) => r.count_no], ['Date', (r) => r.count_date], ['Note', (r) => r.location_note], ['Items', (r) => r.items_count], ['Status', (r) => r.status]] })} />

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line">
        <div className="no-scrollbar flex min-w-0 gap-1 overflow-x-auto">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value}
              onClick={() => setStatus(tab.value)}
              className={
                'border-b-2 px-3 py-2 text-sm transition-colors ' +
                (status === tab.value ? 'border-leaf font-medium text-leaf' : 'border-transparent text-muted hover:text-ink')
              }
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <Card className="overflow-hidden">
        {isLoading ? (
          <div className="flex justify-center py-16">
            <Spinner className="size-6" />
          </div>
        ) : isError ? (
          <div className="px-4 py-12 text-center text-sm text-muted">Couldn't load stock counts.</div>
        ) : rows.length === 0 ? (
          <div className="px-4 py-16 text-center">
            <p className="text-sm font-medium">No counts here</p>
            <p className="mt-1 text-sm text-muted">Start a physical count to reconcile stock.</p>{can('stock_verifications.create') && <Link to="/stock-verifications/new" className="mt-4 inline-flex items-center gap-1 rounded-xl bg-leaf px-4 py-2 text-sm font-medium text-white hover:brightness-105">+ Start a stock count</Link>}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-faint">
                  <th className="microlabel px-4 py-2.5 font-semibold">No.</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Date</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Location</th>
                  <th className="microlabel px-4 py-2.5 text-right font-semibold">Items</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Status</th>
                  <th className="microlabel px-4 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.id} className="border-b border-line/60 last:border-0 hover:bg-sidebar/60">
                    <td className="tnum px-4 py-2.5 text-xs"><button onClick={() => navigate(recordDetailPath('/stock-verifications', v, recordCtx))} className="font-medium text-ink hover:text-leaf">{v.count_no}</button></td>
                    <td className="px-4 py-2.5 text-muted">{formatDate(v.count_date)}</td>
                    <td className="px-4 py-2.5 text-muted">{v.location?.name || v.location_note || '—'}{v.is_quick && <span className="ml-1.5 text-[11px] text-amber">· quick fix</span>}</td>
                    <td className="tnum px-4 py-2.5 text-right text-muted">{v.items_count ?? '—'}</td>
                    <td className="px-4 py-2.5">
                      <Badge tone={STATUS_TONE[v.status] ?? v.status}>{STATUS_LABEL[v.status] ?? v.status}</Badge>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-end gap-2">
                        {v.can?.submit && (
                          <Button variant="outline" size="sm" onClick={() => submitM.mutate(v)} disabled={submitM.isPending}>
                            <PaperAirplaneIcon className="size-4" /> Update stock
                          </Button>
                        )}
                        {v.can?.verify && (
                          <Button size="sm" onClick={() => verifyM.mutate(v)} disabled={verifyM.isPending}>
                            <CheckCircleIcon className="size-4" /> Verify
                          </Button>
                        )}
                        {v.can?.reject && (
                          <Button variant="ghost" size="sm" onClick={() => setRejecting(v)}>
                            <XCircleIcon className="size-4" /> Reject
                          </Button>
                        )}
                        {v.can?.approve && (
                          <Button size="sm" onClick={() => approveM.mutate(v)} disabled={approveM.isPending}>
                            <CheckCircleIcon className="size-4" /> Approve
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {!isLoading && <div className="border-t border-line px-3"><Pagination meta={data?.meta} onPage={lf.setPage} onPerPage={lf.setPerPage} /></div>}
        </Card>

      <Modal
        open={Boolean(rejecting)}
        onClose={() => setRejecting(null)}
        title={rejecting ? `Reject ${rejecting.count_no}` : ''}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={!reason.trim() || rejectM.isPending}
              onClick={() => rejectM.mutate({ v: rejecting, reason })}
            >
              Reject count
            </Button>
          </>
        }
      >
        <Field label="Reason" required>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this count being rejected?" />
        </Field>
      </Modal>
    </div>
  );
}