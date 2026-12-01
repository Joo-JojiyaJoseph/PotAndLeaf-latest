import { useState } from 'react';
import { Link } from 'react-router-dom';
import api, { withCompany } from '../lib/api';
import { useToast } from '../lib/toast';
import { Button, Card } from './ui';
import { apiMessage } from '../lib/formErrors';
import { todayISO } from '../lib/format';

/**
 * A bill needs more than this branch holds. Lists what is short and, in one click, asks the
 * company's other branches and godowns for it: a stock transfer request to this branch for what
 * they have, and a backorder for anything nobody has. Stock never moves between companies.
 */
export default function ShortageRequestCard({ shortages, customerId, locationId, branchName, companyId, onDone }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  if (!shortages.length) return null;

  const send = async () => {
    setBusy(true);
    try {
      const res = await api.post('/backorders', {
        customer_id: customerId,
        location_id: locationId || undefined,
        order_date: todayISO(),
        notes: 'Requested from the bill screen: not enough stock at this branch.',
        items: shortages.map((s) => ({ product_id: s.product_id, ordered_qty: s.short })),
      }, companyId ? withCompany(companyId) : {});
      setDone(res?.data?.message || 'Stock requested.');
      toast.success(res?.data?.message || 'Stock requested from other branches.');
      onDone?.();
    } catch (e) {
      toast.error(apiMessage(e, 'Could not request the stock.'));
    } finally { setBusy(false); }
  };

  return (
    <Card className="border-warning/40 bg-warning-soft/40 p-4">
      <p className="text-sm font-medium">Not enough stock{branchName ? ` at ${branchName}` : ' at this branch'}</p>
      <ul className="mt-2 space-y-1 text-sm">
        {shortages.map((s) => (
          <li key={s.product_id} className="flex flex-wrap items-center justify-between gap-2">
            <span>{s.name}</span>
            <span className="tnum text-xs text-muted">need {s.need} · have {s.have} · <b className="text-danger">short {s.short}</b></span>
          </li>
        ))}
      </ul>
      {done ? (
        <p className="mt-3 text-sm text-leaf">{done} <Link to="/transfers" className="underline">See transfers</Link></p>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={send} disabled={busy || !customerId}>{busy ? 'Requesting…' : 'Request the missing stock from other branches'}</Button>
          {!customerId && <span className="text-xs text-muted">Choose the customer first — the request is kept against them.</span>}
          <Link to="/transfers/new" className="text-xs text-leaf hover:underline">or request stock yourself</Link>
        </div>
      )}
      <p className="mt-2 text-xs text-muted">The other branch or godown is asked to send what it has; anything nobody has is kept as a waiting order (backorder). Once the stock arrives, make the bill.</p>
    </Card>
  );
}
