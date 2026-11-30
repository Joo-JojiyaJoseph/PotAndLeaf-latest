import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { PencilSquareIcon } from '@heroicons/react/24/outline';
import api, { withCompany } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Badge, Button, Card } from '../../components/ui';
import { DetailHeader, Section, InfoGrid, InfoItem, DetailLoading, DetailError } from '../../components/detail';
import { formatCurrency } from '../../lib/format';

/** One category or subcategory: details, care guide, its subcategories and the products under it. */
export default function CategoryDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const { can, companyId } = useAuth();
  const cid = sp.get('company_id') || companyId;
  const cfg = cid ? withCompany(cid) : {};
  const q = useQuery({
    queryKey: ['category', id, cid],
    queryFn: () => api.get(`/masters/categories/${id}`, cfg).then((r) => r.data.data),
    enabled: Boolean(id && cid),
  });
  if (q.isLoading) return <DetailLoading />;
  if (q.isError || !q.data) return <DetailError backTo="/masters" />;
  const c = q.data;
  const isSub = Boolean(c.parent_id);
  const guide = [c.care_guide_ml, c.care_guide_en].filter(Boolean).join('\n\n');
  const at = (pid) => `/products/${pid}?company_id=${cid}`;

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <DetailHeader
        title={c.name}
        subtitle={`${isSub ? 'Subcategory' : 'Category'}${c.code ? ` · ${c.code}` : ''}${isSub && c.parent ? ` · under ${c.parent.name}` : ''}`}
        backTo="/masters"
        actions={<>
          <Badge tone={c.status === 'active' ? 'active' : 'inactive'}>{c.status}</Badge>
          {(can('categories.update') || can('subcategories.update')) && (
            <Button size="sm" variant="outline" onClick={() => navigate('/masters')}><PencilSquareIcon className="size-4" /> Edit in master data</Button>
          )}
        </>}
      />

      <Section title="Overview">
        <InfoGrid cols={4}>
          <InfoItem label="Type" value={isSub ? 'Subcategory' : 'Category'} />
          <InfoItem label="Code" value={c.code} mono />
          <InfoItem label="Parent category" value={c.parent ? <Link className="text-leaf hover:underline" to={`/masters/categories/${c.parent.id}?company_id=${cid}`}>{c.parent.name}</Link> : null} />
          <InfoItem label="Products" value={c.product_count} mono />
          {!isSub && <InfoItem label="Subcategories" value={c.subcategories.length} mono />}
          <div className="sm:col-span-3"><InfoItem label="Description" value={c.description} /></div>
        </InfoGrid>
      </Section>

      <Section title="Care guide">
        {guide ? <p className="whitespace-pre-line text-sm" lang="ml">{guide}</p>
          : <p className="text-sm text-muted">{isSub ? 'No guide of its own — the category’s guide is used.' : 'No care guide written yet.'}</p>}
      </Section>

      {!isSub && (
        <Section title={`Subcategories (${c.subcategories.length})`}>
          {c.subcategories.length === 0 ? <p className="text-sm text-muted">No subcategories yet.</p> : (
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="border-b border-line text-left text-faint"><th className="microlabel py-2 pr-4 font-semibold">Name</th><th className="microlabel py-2 pr-4 font-semibold">Code</th><th className="microlabel py-2 pr-4 text-right font-semibold">Products</th><th className="microlabel py-2 font-semibold">Status</th></tr></thead>
              <tbody>{c.subcategories.map((s) => (
                <tr key={s.id} className="border-b border-line/60 last:border-0">
                  <td className="py-2 pr-4 font-medium"><Link className="hover:text-leaf hover:underline" to={`/masters/categories/${s.id}?company_id=${cid}`}>{s.name}</Link></td>
                  <td className="py-2 pr-4 text-muted">{s.code || '—'}</td>
                  <td className="tnum py-2 pr-4 text-right">{s.product_count}</td>
                  <td className="py-2"><Badge tone={s.status === 'active' ? 'active' : 'inactive'}>{s.status}</Badge></td>
                </tr>))}</tbody>
            </table></div>
          )}
        </Section>
      )}

      <Section title={`Products (${c.product_count})`}>
        {c.products.length === 0 ? <p className="text-sm text-muted">No products in this {isSub ? 'subcategory' : 'category'} yet.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-faint"><th className="microlabel py-2 pr-4 font-semibold">Product</th><th className="microlabel py-2 pr-4 font-semibold">SKU</th>{!isSub && <th className="microlabel py-2 pr-4 font-semibold">Subcategory</th>}<th className="microlabel py-2 pr-4 text-right font-semibold">Price</th><th className="microlabel py-2 pr-4 text-right font-semibold">Stock</th><th className="microlabel py-2 font-semibold">Status</th></tr></thead>
            <tbody>{c.products.map((p) => (
              <tr key={p.id} className="border-b border-line/60 last:border-0">
                <td className="py-2 pr-4 font-medium"><Link className="hover:text-leaf hover:underline" to={at(p.id)}>{p.name}</Link></td>
                <td className="py-2 pr-4 text-muted">{p.sku}</td>
                {!isSub && <td className="py-2 pr-4 text-muted">{p.subcategory || '—'}</td>}
                <td className="tnum py-2 pr-4 text-right">{formatCurrency(p.retail_price)}</td>
                <td className="tnum py-2 pr-4 text-right">{p.current_stock}</td>
                <td className="py-2"><Badge tone={p.status === 'active' ? 'active' : 'inactive'}>{p.status}</Badge></td>
              </tr>))}</tbody>
          </table></div>
        )}
        {c.product_count > c.products.length && <p className="mt-2 text-xs text-muted">Showing the first {c.products.length}. Use the category filter on Products to see all.</p>}
      </Section>
    </div>
  );
}
