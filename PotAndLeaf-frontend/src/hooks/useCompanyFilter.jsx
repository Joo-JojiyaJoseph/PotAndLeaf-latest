import { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MapPinIcon } from '@heroicons/react/24/outline';
import api from '../lib/api';
import { CompanySelectMenu } from '../components/CompanySelectMenu';
import { useAuth } from '../context/AuthContext';
import CompanyFilter, { companyFilterParam, filteredCompanyLabel } from '../components/CompanyFilter';

const STORAGE_KEY = 'erp.superAdminCompanyFilter';
const BRANCH_KEY = 'erp.superAdminBranchFilter';

function readStoredBranch(isSuperAdmin) {
  if (!isSuperAdmin) return '';
  try { return sessionStorage.getItem(BRANCH_KEY) || ''; } catch { return ''; }
}

function readStoredFilter(isSuperAdmin) {
  if (!isSuperAdmin) return '';
  try {
    return sessionStorage.getItem(STORAGE_KEY) || 'all';
  } catch {
    return 'all';
  }
}

/**
 * Shared state + helpers for HO super-admin company filtering on list screens.
 * The company is chosen on the Dashboard only (pass { showFilter: true } there); the choice is kept in
 * sessionStorage and every other page reads it, so a super-admin never has to pick a company again.
 */
export function useCompanyFilter({ showFilter = false } = {}) {
  const { activeCompany, companies, isSuperAdmin } = useAuth();
  const [filterCompanyId, setFilterState] = useState(() => readStoredFilter(isSuperAdmin));
  const [filterBranchId, setBranchState] = useState(() => readStoredBranch(isSuperAdmin));
  const oneCompany = isSuperAdmin && filterCompanyId && filterCompanyId !== 'all';
  const branches = useQuery({
    queryKey: ['filter-branches', filterCompanyId],
    queryFn: () => api.get('/locations/options', { params: { company_id: filterCompanyId, all: 1 } }).then((r) => (r.data.data ?? r.data).filter((l) => l.is_active !== false)),
    enabled: Boolean(oneCompany),
    staleTime: 60_000,
  });
  const branchList = oneCompany && Array.isArray(branches.data) ? branches.data : [];
  const branchOk = branchList.some((b) => String(b.id) === String(filterBranchId));
  const activeBranchId = oneCompany && branchOk ? String(filterBranchId) : '';
  const setFilterBranchId = (value) => {
    setBranchState(value || '');
    try { sessionStorage.setItem(BRANCH_KEY, value || ''); } catch { /* ignore */ }
  };

  useEffect(() => {
    if (!isSuperAdmin) {
      setFilterState('');
      return;
    }
    if (!filterCompanyId || filterCompanyId === 'all') return;
    const stillActive = (companies ?? []).some((c) => String(c.id) === String(filterCompanyId) && c.is_active !== false);
    if (!stillActive && companies?.length) {
      setFilterState('all');
      try { sessionStorage.setItem(STORAGE_KEY, 'all'); } catch { /* ignore */ }
    }
  }, [isSuperAdmin, companies, filterCompanyId]);

  const setFilterCompanyId = (value) => {
    setFilterState(value);
    setFilterBranchId('');   // a branch belongs to one company
    if (isSuperAdmin) {
      try {
        sessionStorage.setItem(STORAGE_KEY, value || 'all');
      } catch {
        /* ignore */
      }
    }
  };

  const companyParams = { ...companyFilterParam(filterCompanyId, isSuperAdmin), ...(activeBranchId ? { location_id: activeBranchId } : {}) };
  const viewingCompany = filteredCompanyLabel(companies, filterCompanyId, activeCompany);

  // Only the Dashboard shows the company picker; every other page follows the Dashboard's choice.
  function Filter({ className = '' }) {
    if (!showFilter) return null;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <CompanyFilter
          value={filterCompanyId}
          onChange={setFilterCompanyId}
          className={className}
        />
        {oneCompany && branchList.length > 0 ? (
          <CompanySelectMenu
            value={activeBranchId || 'all'}
            options={[{ value: 'all', label: 'All branches', sublabel: 'Every branch and godown' }, ...branchList.map((b) => ({ value: b.id, label: b.name, sublabel: b.type === 'godown' ? 'Godown' : 'Branch' }))]}
            onChange={(v) => setFilterBranchId(v === 'all' ? '' : v)}
            label="Branch"
            icon={MapPinIcon}
            className={className}
            align="right"
          />
        ) : null}
      </div>
    );
  }

  return {
    filterCompanyId,
    setFilterCompanyId,
    companyParams,
    viewingCompany,
    isSuperAdmin,
    Filter,
    filterBranchId: activeBranchId,
    companyHint: isSuperAdmin ? ` · ${viewingCompany}${activeBranchId ? ` · ${branchList.find((b) => String(b.id) === activeBranchId)?.name ?? ''}` : ''}` : '',
  };
}

export default useCompanyFilter;
