import { useEffect, useState } from 'react';
import { ChevronRight, Plus, RefreshCcw, UsersRound } from 'lucide-react';
import { GroupDialog } from './GroupDialog';
import { createBillGroupInCloud, listBillGroupsFromCloud, type BillGroupSummary } from './cloudStore';
import { defaultState } from './stateUtils';
import { formatMoney } from './money';

export function GroupsHome({ userId, username }: { userId: string; username: string }) {
  const [groups, setGroups] = useState<BillGroupSummary[]>([]);
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    listBillGroupsFromCloud().then(result => {
      if (!cancelled) setGroups(result);
    }).catch(err => {
      if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load groups.');
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [revision]);

  return (
    <section className="groups-home">
      <header className="page-heading">
        <h1>My groups</h1>
        <div className="button-row">
          <button className="ghost-button" aria-label="Refresh groups" title="Refresh groups"
            disabled={loading} onClick={() => setRevision(value => value + 1)}>
            <RefreshCcw size={17} className={loading ? 'spin' : ''} />
          </button>
          <button className="primary-button" onClick={() => setCreating(true)}>
            <Plus size={18} /> New group
          </button>
        </div>
      </header>
      {creating && (
        <GroupDialog mode="create" owner={username} groupName="" state={defaultState}
          onClose={() => setCreating(false)}
          onSave={async (name, members) => {
            const created = await createBillGroupInCloud(name, { ...defaultState, members }, userId);
            window.location.hash = '/groups/' + created.id;
          }} />
      )}
      {error && <p className="error-banner" role="alert">{error}</p>}
      <div className="bill-set-list" aria-busy={loading}>
        {groups.map(group => (
          <a key={group.id} className="bill-set-card" href={`#/groups/${group.id}`}>
            <UsersRound size={21} aria-hidden="true" />
            <div>
              <strong>{group.name}</strong>
              <span>{group.memberCount} {group.memberCount === 1 ? 'member' : 'members'} · {group.expenseCount} {group.expenseCount === 1 ? 'bill' : 'bills'}
                {group.ownerId !== userId && ' · Shared with you'}</span>
            </div>
            <em>{formatMoney(group.totalSpent, group.currency)}</em>
            <ChevronRight size={18} aria-hidden="true" />
          </a>
        ))}
        {!groups.length && !error && (
          <p className="empty-text" role="status">{loading ? 'Loading groups…' : 'Create your first group or ask a member to invite you.'}</p>
        )}
      </div>
    </section>
  );
}
