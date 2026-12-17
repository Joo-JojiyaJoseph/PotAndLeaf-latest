import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Field, Select } from './ui';
import { defaultCreateCompanyId } from '../lib/recordCompany';
import { withCompany } from '../lib/api';

/** The company picked on the Dashboard (super-admin), or empty when the Dashboard shows all companies. */
export function dashboardCompany(isSuperAdmin) {
  if (!isSuperAdmin) return '';
  try { const v = sessionStorage.getItem('erp.superAdminCompanyFilter'); return v && v !== 'all' ? v : ''; } catch { return ''; }
}

const selectCls = 'h-10 w-full rounded-[12px] text-sm';

/**
 * Company picker for create/edit forms. Hidden by default: a super-admin picks the company on the Dashboard
 * and forms follow it. Pass `show` only where a record really has to be moved to another company.
 */
export function FormCompanyField({
  value,
  onChange,
  error,
  required = true,
  className = '',
  hint = 'Records are saved under this company.',
  show = false,
}) {
  const { isSuperAdmin, companies } = useAuth();
  // The company is chosen once, on the Dashboard. Forms save under that company and do not ask again.
  if (!isSuperAdmin || !show) return null;

  return (
    <Field label="Company" required={required} error={error} className={className}>
      <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={selectCls}>
        <option value="">Select company…</option>
        {(companies ?? []).map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
      </Select>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </Field>
  );
}

/** Local company choice for a form. Super-admin must pick; company users use their login company. */
export function useFormCompany(presetCompanyId) {
  const { isSuperAdmin, companyId } = useAuth();
  const [formCompanyId, setFormCompanyId] = useState(() =>
    defaultCreateCompanyId({ filterCompanyId: presetCompanyId ?? dashboardCompany(isSuperAdmin), companyId })
  );

  const targetCompanyId = isSuperAdmin ? formCompanyId : companyId;
  const companyReady = !isSuperAdmin || Boolean(formCompanyId);
  const companyRequest = (config) => withCompany(targetCompanyId, config);

  return {
    isSuperAdmin,
    formCompanyId,
    setFormCompanyId,
    targetCompanyId,
    companyReady,
    companyRequest,
  };
}

export { withCompany };
