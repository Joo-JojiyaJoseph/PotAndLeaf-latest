import { useEffect } from 'react';
import useDashboardBranch from '../hooks/useDashboardBranch';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { Field, Select } from './ui';

/**
 * "Branch / godown" picker that goes wherever a company is chosen. It lists the chosen company's
 * active branches and godowns and starts on the main one (or `preferredId`). Reports the pick
 * through onChange and the list through onLoaded if the form needs it.
 */
export default function BranchField({ companyId, value, onChange, preferredId, label = 'Branch / godown', hint, error, disabled = false, className = '', required = false }) {
  const q = useQuery({
    queryKey: ['location-options', 'form', companyId ?? ''],
    queryFn: () => api.get('/locations/options', { params: companyId ? { company_id: companyId } : {} }).then((r) => (r.data.data ?? r.data).filter((l) => l.is_active !== false)),
    enabled: companyId !== undefined && companyId !== '',
    staleTime: 60_000,
  });
  const rows = Array.isArray(q.data) ? q.data : [];

  // A branch picked on the Dashboard is used for new entries without asking again.
  const dashboardLoc = useDashboardBranch(rows);
  useEffect(() => {
    if (dashboardLoc && !value) onChange(dashboardLoc);
  }, [dashboardLoc, value]); // eslint-disable-line react-hooks/exhaustive-deps

  // Start on the person's own / main location; if the company changed, move off a branch that is not in it.
  useEffect(() => {
    if (!rows.length) return;
    if (value && rows.some((l) => String(l.id) === String(value))) return;
    const pick = rows.find((l) => String(l.id) === dashboardLoc) ?? rows.find((l) => String(l.id) === String(preferredId)) ?? rows.find((l) => l.is_default) ?? rows[0];
    onChange(String(pick.id));
  }, [q.data, companyId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!rows.length) return null;
  // Still shown when a saved record belongs to a different branch, or there is an error to report.
  if (dashboardLoc && String(value) === dashboardLoc && !error) return null;
  return (
    <Field label={label} required={required} error={error} className={className}>
      <Select value={value || ''} onChange={(e) => onChange(e.target.value)} disabled={disabled} className="h-10 w-full">
        {rows.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.type === 'godown' ? 'Godown' : 'Branch'}){l.is_default ? ' · main' : ''}</option>)}
      </Select>
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </Field>
  );
}
