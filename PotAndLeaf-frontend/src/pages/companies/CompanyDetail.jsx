import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Badge, Button, Card, Spinner } from '../../components/ui';
import { DetailHeader, Section, InfoGrid, InfoItem, DetailLoading, DetailError } from '../../components/detail';
import { formatDate } from '../../lib/format';
import { mediaUrl } from '../../components/media';
import CompanyLocations from './CompanyLocations';
import { BuildingOffice2Icon } from '@heroicons/react/24/outline';

export default function CompanyDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { isSuperAdmin, booting } = useAuth();

  const { data: c, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['company', id],
    queryFn: () => api.get(`/companies/${id}`).then((r) => r.data.data),
    enabled: Boolean(id) && !booting && isSuperAdmin,
    retry: 1,
  });

  if (booting || isLoading) return <DetailLoading />;

  if (!isSuperAdmin) {
    return <DetailError backTo="/" message="Company details are available to HO super admins only." />;
  }

  if (isError || !c) {
    const apiMessage = error?.response?.data?.message;
    const status = error?.response?.status;
    const hint = status === 403
      ? 'Your account is not a super admin. Log in as admin@potandleaf.test.'
      : status === 404
        ? 'This company does not exist or was removed.'
        : apiMessage ?? error?.message ?? 'Server error loading company details.';
    return (
      <div className="space-y-3">
        <DetailError backTo="/companies" message={hint} />
        {status >= 500 && (
          <div className="px-6 text-center">
            <Button size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        )}
      </div>
    );
  }

  const stats = c.statistics ?? {};
  const contact = [['Phone', c.phone], ['Email', c.email], ['Address', c.address], ['State', [c.state, c.state_code].filter(Boolean).join(' · ')]];
  const tax = [['GST number', c.gst_number], ['Legal name', c.legal_name], ['Created', c.created_at ? formatDate(c.created_at) : ''], ['Updated', c.updated_at ? formatDate(c.updated_at) : '']];
  const rowsOf = (list) => (
    <dl className="divide-y divide-line/60 text-sm">
      {list.map(([k, v]) => (
        <div key={k} className="flex items-start justify-between gap-4 py-2">
          <dt className="text-muted">{k}</dt>
          <dd className="max-w-[65%] text-right font-medium">{v || <span className="font-normal text-faint">Not added</span>}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <DetailHeader
        title={c.name}
        subtitle={c.code}
        backTo="/companies"
        actions={
          <>
            <Badge tone={c.is_active ? 'active' : 'inactive'}>{c.is_active ? 'Active' : 'Inactive'}</Badge>
            <Button size="sm" variant="outline" onClick={() => navigate('/companies', { state: { editId: c.id } })}>
              <PencilSquareIcon className="size-4" /> Edit
            </Button>
          </>
        }
      />

      <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-leaf-soft">
          {(c.logo || c.photo)
            ? <img src={mediaUrl(c.logo || c.photo)} alt="" className="size-full object-cover" />
            : <BuildingOffice2Icon className="size-10 text-leaf/50" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted">{c.description || 'No description added.'}</p>
          {c.legal_name && <p className="mt-1 text-sm"><span className="text-muted">Legal name:</span> {c.legal_name}</p>}
        </div>
        <div className="grid grid-cols-4 gap-2 text-center sm:w-auto">
          {[['Branches', c.branches_count], ['Godowns', c.godowns_count], ['Users', stats.users_total ?? c.users_count], ['Products', stats.products_total]].map(([label, n]) => (
            <div key={label} className="min-w-[4.5rem] rounded-xl bg-paper px-3 py-2">
              <div className="tnum text-xl font-semibold leading-none">{n ?? 0}</div>
              <div className="mt-1 text-[11px] text-muted">{label}</div>
            </div>
          ))}
        </div>
      </Card>

      <CompanyLocations companyId={c.id} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-4"><h2 className="microlabel mb-1 text-faint">Contact &amp; address</h2>{rowsOf(contact)}</Card>
        <Card className="p-4"><h2 className="microlabel mb-1 text-faint">Tax &amp; registration</h2>{rowsOf(tax)}</Card>
      </div>

      <Section title="At a glance">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Active users', stats.users_active],
            ['Inactive users', stats.users_inactive],
            ['Categories', stats.categories_total],
            ['Subcategories', stats.subcategories_total],
            ['Suppliers', stats.suppliers_total],
            ['Purchases', stats.purchases_total],
          ].map(([label, value]) => (
            <Card key={label} className="p-4 text-center">
              <div className="microlabel text-faint">{label}</div>
              <div className="tnum mt-1 text-xl font-semibold">{value ?? 0}</div>
            </Card>
          ))}
        </div>
      </Section>
    </div>
  );
}
