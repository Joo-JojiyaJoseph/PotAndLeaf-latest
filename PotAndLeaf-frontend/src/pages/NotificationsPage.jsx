import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellIcon, CheckIcon, ClipboardDocumentCheckIcon, InboxArrowDownIcon, KeyIcon, TrashIcon, EnvelopeIcon } from '@heroicons/react/24/outline';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../lib/toast';
import { useConfirm } from '../lib/confirm';
import { apiMessage } from '../lib/formErrors';
import { formatDateTime, classNames } from '../lib/format';
import { Button, Card, PageHeader, Spinner } from '../components/ui';

const TABS = [['all', 'All'], ['unread', 'Unread'], ['read', 'Read']];

function Icon({ n }) {
  if (n.type === 'stock') return <ClipboardDocumentCheckIcon className="size-5 shrink-0 text-amber" />;
  if (n.type === 'access_waiting') return <InboxArrowDownIcon className="size-5 shrink-0 text-amber" />;
  return <KeyIcon className={'size-5 shrink-0 ' + (n.status === 'approved' ? 'text-leaf' : 'text-danger')} />;
}

export default function NotificationsPage() {
  const { activeCompany } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [tab, setTab] = useState('all');
  const [picked, setPicked] = useState(() => new Set());

  const { data, isLoading } = useQuery({
    queryKey: ['notifications', 'page', activeCompany?.id, tab],
    queryFn: () => api.get('/notifications', { params: { filter: tab } }).then((r) => r.data.data),
    enabled: Boolean(activeCompany),
  });
  const items = data?.items ?? [];
  const unread = data?.unread_count ?? 0;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['notifications'] }); setPicked(new Set()); };
  const fail = (e) => toast.error(apiMessage(e, 'Could not save.'));

  const readM = useMutation({ mutationFn: (body) => api.post('/notifications/read', body), onSuccess: refresh, onError: fail });
  const unreadM = useMutation({ mutationFn: (body) => api.post('/notifications/unread', body), onSuccess: refresh, onError: fail });
  const delM = useMutation({
    mutationFn: (body) => api.delete('/notifications', { data: body }),
    onSuccess: (res) => { toast.success(res.data?.message ?? 'Deleted.'); refresh(); },
    onError: fail,
  });

  const keys = [...picked];
  const toggle = (k) => setPicked((s) => { const x = new Set(s); x.has(k) ? x.delete(k) : x.add(k); return x; });
  const allPicked = items.length > 0 && items.every((n) => picked.has(n.key));

  async function deleteKeys(list, message) {
    if (await confirm({ title: 'Delete notifications', message, confirmLabel: 'Delete', cancelLabel: 'Keep' })) delM.mutate({ keys: list });
  }

  return (
    <div className="space-y-4 p-4 sm:space-y-5 sm:p-6">
      <PageHeader
        icon={BellIcon}
        title="Notifications"
        subtitle={unread > 0 ? `${unread} unread` : 'You are all caught up.'}
        actions={(
          <>
            <Button variant="ghost" size="sm" disabled={unread === 0 || readM.isPending} onClick={() => readM.mutate({ all: true })}><CheckIcon className="size-4" /> Mark all as read</Button>
            <Button variant="ghost" size="sm" disabled={delM.isPending} onClick={async () => { if (await confirm({ title: 'Delete read notifications', message: 'Delete every notification you have already read?', confirmLabel: 'Delete', cancelLabel: 'Keep' })) delM.mutate({ all_read: true }); }}><TrashIcon className="size-4" /> Delete read</Button>
          </>
        )}
      />

      <div className="no-scrollbar flex gap-1 overflow-x-auto border-b border-line">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" onClick={() => { setTab(k); setPicked(new Set()); }}
            className={classNames('-mb-px shrink-0 border-b-2 px-3 py-2 text-sm', tab === k ? 'border-leaf font-semibold text-leaf' : 'border-transparent text-muted hover:text-ink')}>
            {label}{k === 'unread' && unread > 0 ? ` (${unread})` : ''}
          </button>
        ))}
      </div>

      {keys.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-leaf-soft/60 px-3 py-2 text-sm">
          <span className="font-medium">{keys.length} selected</span>
          <Button variant="ghost" size="sm" onClick={() => readM.mutate({ keys })}><CheckIcon className="size-4" /> Mark read</Button>
          <Button variant="ghost" size="sm" onClick={() => unreadM.mutate({ keys })}><EnvelopeIcon className="size-4" /> Mark unread</Button>
          <Button variant="ghost" size="sm" onClick={() => deleteKeys(keys, `Delete ${keys.length} selected notification${keys.length === 1 ? '' : 's'}?`)}><TrashIcon className="size-4" /> Delete</Button>
        </div>
      )}

      <Card className="overflow-hidden">
        {isLoading ? (
          <div className="flex justify-center p-10"><Spinner /></div>
        ) : items.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <span className="mx-auto flex size-10 items-center justify-center rounded-full bg-leaf-soft text-leaf"><BellIcon className="size-5" /></span>
            <p className="mt-3 text-sm font-medium text-ink">{tab === 'unread' ? 'No unread notifications' : tab === 'read' ? 'No read notifications' : 'No notifications'}</p>
          </div>
        ) : (
          <>
            <label className="flex items-center gap-3 border-b border-line px-4 py-2 text-xs text-muted">
              <input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(items.map((n) => n.key)))} />
              Select all
            </label>
            {items.map((n) => (
              <div key={n.key} className={classNames('flex items-start gap-2 border-b border-line px-3 py-3 last:border-0 sm:gap-3 sm:px-4', !n.read && 'bg-leaf-soft/40')}>
                <input type="checkbox" className="mt-1" checked={picked.has(n.key)} onChange={() => toggle(n.key)} aria-label="Select" />
                <div className="mt-0.5 hidden sm:block"><Icon n={n} /></div>
                <Link to={n.link} onClick={() => { if (!n.read) readM.mutate({ keys: [n.key] }); }} className="min-w-0 flex-1 break-words text-sm">
                  <span className={n.read ? 'font-medium' : 'font-semibold'}>{!n.read && <span className="mr-1.5 inline-block size-2 rounded-full bg-leaf align-middle" />}{n.title}</span>
                  <span className="block text-muted">{n.body}</span>
                  <span className="block text-[11px] text-faint">{formatDateTime(n.created_at)}</span>
                </Link>
                <div className="flex shrink-0 flex-col gap-0.5 sm:flex-row sm:gap-1">
                  <button type="button" title={n.read ? 'Mark as unread' : 'Mark as read'} className="rounded-lg p-1.5 text-muted hover:bg-leaf-soft hover:text-ink" onClick={() => (n.read ? unreadM : readM).mutate({ keys: [n.key] })}>
                    {n.read ? <EnvelopeIcon className="size-4" /> : <CheckIcon className="size-4" />}
                  </button>
                  <button type="button" title="Delete" className="rounded-lg p-1.5 text-muted hover:bg-leaf-soft hover:text-danger" onClick={() => deleteKeys([n.key], 'Delete this notification?')}>
                    <TrashIcon className="size-4" />
                  </button>
                </div>
              </div>
            ))}
          </>
        )}
      </Card>
    </div>
  );
}
