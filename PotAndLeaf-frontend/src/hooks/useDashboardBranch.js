import { useAuth } from '../context/AuthContext';

// Same key useCompanyFilter saves the Dashboard's branch under.
const BRANCH_KEY = 'erp.superAdminBranchFilter';

/**
 * The branch picked on the Dashboard, if it is one of `locations` (so it belongs to the form's company).
 * '' when the Dashboard is on "All branches", for another company, or for non-HO users.
 */
export default function useDashboardBranch(locations) {
  const { isSuperAdmin } = useAuth();
  if (!isSuperAdmin) return '';
  let id = '';
  try { id = sessionStorage.getItem(BRANCH_KEY) || ''; } catch { /* ignore */ }
  return (locations ?? []).some((l) => String(l.id) === id) ? id : '';
}
