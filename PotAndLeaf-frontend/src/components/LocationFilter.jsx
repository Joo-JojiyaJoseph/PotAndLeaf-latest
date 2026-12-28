import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { companyFilterParam } from './CompanyFilter';
import { Select } from './ui';

const STORAGE_KEY = 'erp.superAdminCompanyFilter';

/** The company filter a super admin last picked (same value useCompanyFilter keeps). */
export function storedCompanyParams(isSuperAdmin) {
  if (!isSuperAdmin) return {};
  let v = 'all';
  try { v = sessionStorage.getItem(STORAGE_KEY) || 'all'; } catch { /* ignore */ }
  return companyFilterParam(v, true);
}

/**
 * Branch / godown filter. A normal user sees their company's locations; a super admin sees every
 * company's (or just the company chosen in the company filter). Renders nothing when there is
 * only one location to choose from.
 */
export default function LocationFilter({ value, onChange, companyParams, className = '' }) {
  const { activeCompany, isSuperAdmin } = useAuth();
  const params = companyParams ?? storedCompanyParams(isSuperAdmin);
  const q = useQuery({
    queryKey: ['location-options', activeCompany?.id, params.company_id ?? ''],
    queryFn: () => api.get('/locations/options', { params }).then((r) => r.data.data ?? r.data),
    enabled: Boolean(activeCompany),
    staleTime: 60_000,
  });
  const rows = Array.isArray(q.data) ? q.data : [];
  const many = new Set(rows.map((l) => l.company_id)).size > 1;

  // The company changed and the chosen branch is not in it any more.
  useEffect(() => {
    if (value && q.isSuccess && !rows.some((l) => String(l.id) === String(value))) onChange('');
  }, [value, q.isSuccess, q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // A branch picked on the Dashboard already filters every page (it arrives as location_id), so don't ask again.
  const lockedByDashboard = Boolean(params.location_id);
  useEffect(() => {
    if (lockedByDashboard && value) onChange('');
  }, [lockedByDashboard, value]); // eslint-disable-line react-hooks/exhaustive-deps

  if (lockedByDashboard) return null;
  if (rows.length < 2 && !isSuperAdmin) return null;
  if (rows.length === 0) return null;
  const label = (l) => `${many ? `${l.company} — ` : ''}${l.name} (${l.type === 'godown' ? 'Godown' : 'Branch'})${l.is_active === false ? ' · off' : ''}`;

  return (
    <div className={className || 'w-56'} title="Show only one branch or godown">
      <Select value={value || ''} onChange={(e) => onChange(e.target.value)} className="h-10">
        <option value="">All branches &amp; godowns</option>
        {rows.map((l) => <option key={l.id} value={l.id}>{label(l)}</option>)}
      </Select>
    </div>
  );
}

/** State for pages that build their own filter bar. */
export function useLocationFilter() {
  const [locationId, setLocationId] = useState('');
  return { locationId, setLocationId, params: locationId ? { location_id: locationId } : {} };
}
