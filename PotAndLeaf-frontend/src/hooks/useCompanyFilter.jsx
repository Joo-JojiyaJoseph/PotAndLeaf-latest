import { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import CompanyFilter, { companyFilterParam, filteredCompanyLabel } from '../components/CompanyFilter';

const STORAGE_KEY = 'erp.superAdminCompanyFilter';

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
    if (isSuperAdmin) {
      try {
        sessionStorage.setItem(STORAGE_KEY, value || 'all');
      } catch {
        /* ignore */
      }
    }
  };

  const companyParams = companyFilterParam(filterCompanyId, isSuperAdmin);
  const viewingCompany = filteredCompanyLabel(companies, filterCompanyId, activeCompany);

  // Only the Dashboard shows the company picker; every other page follows the Dashboard's choice.
  function Filter({ className = '' }) {
    if (!showFilter) return null;
    return (
      <CompanyFilter
        value={filterCompanyId}
        onChange={setFilterCompanyId}
        className={className}
      />
    );
  }

  return {
    filterCompanyId,
    setFilterCompanyId,
    companyParams,
    viewingCompany,
    isSuperAdmin,
    Filter,
    companyHint: isSuperAdmin ? ` · ${viewingCompany}` : '',
  };
}

export default useCompanyFilter;
