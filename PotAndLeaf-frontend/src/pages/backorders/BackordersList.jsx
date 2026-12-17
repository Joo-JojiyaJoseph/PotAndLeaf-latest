import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { PlusIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import useCompanyFilter from '../../hooks/useCompanyFilter';
import { recordDetailPath, defaultCreateCompanyId } from '../../lib/recordCompany';
import { Badge, Button, Card, Spinner } from '../../components/ui';
import { formatDate } from '../../lib/format';
import { ListToolbar, useListFilters } from '../../components/ListToolbar';
import { exportList } from '../../lib/exportList';
import Pagination from '../../components/Pagination';

const STATUS_TABS = [
  { value: '', label: 'All' }, { value: 'open', label: 'Open' },
  { value: 'partial', label: 'Partial' }, { value: 'fulfilled', label: 'Fulfilled' }, { value: 'cancelled', label: 'Cancelled' },
];
const tone = { open: 'submitted', partial: 'warning', fulfilled: 'active', cancelled: 'blocked' };

export default function BackordersList() {
  const { activeCompany, can, companyId, isSuperAdmin } = useAuth();
  const { filterCompanyId, companyParams, companyHint, Filter } = useCompanyFilter();
  const recordCtx = { filterCompanyId, companyId };
  const navigate = useNavigate();
  const [status, setStatus] = useState('');
  const lf = useListFilters();

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['backorders', activeCompany?.id, filterCompanyId, status, lf.key],
    queryFn: () => api.get('/backorders', { params: { ...companyParams, status, ...lf.params } }).then((r) => r.data),
    enabled: Boolean(activeCompany),
    placeholderData: keepPreviousData,
  });
  const rows = data?.data ?? [];
  const createCompanyId = defaultCreateCompanyId({ filterCompanyId, companyId: isSuperAdmin ? '' : companyId });
  const newBackorderPath = createCompanyId && isSuperAdmin ? `/backorders/new?company_id=${createCompanyId}` : '/backorders/new';
  const loadError = error?.response?.status === 403
    ? 'You do not have permission to view backorders in this company. Ask an admin to grant backorder access to your role.'
    : error?.response?.data?.message ?? 'Couldn\'t load backorders.';

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <div className="page-hero flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Backorders</h1>
          <p className="text-sm text-muted">Items a customer wanted that were out of stock. Give them as stock arrives — part by part if needed{companyHint}.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Filter />
          {can('backorder.create') && <Link to={newBackorderPath}><Button size="sm"><PlusIcon className="size-4" /> New backorder</Button></Link>}
        </div>
      </div>

      <ListToolbar lf={lf} withLocation companyParams={companyParams} placeholder={'Search backorder no. or customer…'} withSearch={true}
        onExport={() => exportList({ url: '/backorders', params: { ...companyParams, status, ...lf.filters }, filename: 'backorders', columns: [['Backorder no', (r) => r.order_no], ['Date', (r) => r.order_date], ['Expected', (r) => r.expected_date], ['Customer', (r) => r.customer_name], ['Items', (r) => r.items_count], ['Status', (r) => r.status]] })} />

      <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-line">
        {STATUS_TABS.map((tab) => (
          <button key={tab.value} onClick={() => setStatus(tab.value)}
            className={'border-b-2 px-3 py-2 text-sm transition-colors ' + (status === tab.value ? 'border-leaf font-medium text-leaf' : 'border-transparent text-muted hover:text-ink')}>
            {tab.label}
          </button>
        ))}
      </div>

      <Card className="overflow-hidden">
        {isLoading ? <div className="flex justify-center py-16"><Spinner className="size-6" /></div>
          : isError ? <div className="px-4 py-12 text-center text-sm text-muted">{loadError}</div>
          : rows.length === 0 ? <div className="px-4 py-16 text-center"><p className="text-sm font-medium">No backorders</p><p className="mt-1 text-sm text-muted">Created only when an item is unavailable in every company. Other-branch stock becomes a transfer request instead.</p></div>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-line text-left text-faint">
                  <th className="microlabel px-4 py-2.5 font-semibold">No.</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Customer</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Date</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Expected</th>
                  <th className="microlabel px-4 py-2.5 font-semibold">Status</th>
                </tr></thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id} className="border-b border-line/60 last:border-0 hover:bg-sidebar/60">
                      <td className="tnum px-4 py-2.5 text-xs"><button onClick={() => navigate(recordDetailPath('/backorders', o, recordCtx))} className="font-medium text-ink hover:text-leaf">{o.order_no}</button></td>
                      <td className="px-4 py-2.5 font-medium">{o.customer_name}</td>
                      <td className="px-4 py-2.5 text-muted">{formatDate(o.order_date)}</td>
                      <td className="px-4 py-2.5 text-muted">{o.expected_date ? formatDate(o.expected_date) : '—'}</td>
                      <td className="px-4 py-2.5"><Badge tone={tone[o.status] ?? 'default'}>{o.status}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      {!isLoading && <div className="border-t border-line px-3"><Pagination meta={data?.meta} onPage={lf.setPage} onPerPage={lf.setPerPage} /></div>}
        </Card>
    </div>
  );
}
