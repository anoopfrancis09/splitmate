import { useEffect, useState } from 'react';
import { RefreshCcw } from 'lucide-react';
import { findAccount, listUsernames } from './cloudStore';
import type { Member } from './types';

type Props = {
  members: Member[];
  disabled: boolean;
  onAdding: (busy: boolean) => void;
  onAdd: (account: Member) => void;
};

export function AccountPicker({ members, disabled, onAdding, onAdd }: Props) {
  const [names, setNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    listUsernames().then(result => {
      if (!cancelled) setNames(result);
    }).catch(error => {
      if (!cancelled) {
        setNames([]);
        setError(error instanceof Error ? error.message : 'Could not load accounts.');
      }
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [reload]);

  const linked = new Set(members.filter(member => member.accountId).map(member => member.name));
  const available = names.filter(name => !linked.has(name));
  const busy = disabled || loading;

  async function add(handle: string) {
    if (busy || !available.includes(handle)) return;
    onAdding(true);
    setError('');
    try {
      onAdd(await findAccount(handle));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not add this account.');
    } finally {
      onAdding(false);
    }
  }

  return (
    <div>
      <div className="inline-form account-picker">
        <select aria-label="Registered user" value="" disabled={busy || !available.length}
          onChange={event => add(event.target.value)}>
          <option value="">{loading ? 'Loading users…' : available.length ? 'Select a user to add' : 'No users available'}</option>
          {available.map(name => <option key={name} value={name}>@{name}</option>)}
        </select>
        <button type="button" className="ghost-button" aria-label="Refresh users" title="Refresh users"
          disabled={busy} onClick={() => setReload(value => value + 1)}>
          <RefreshCcw size={16} />
        </button>
      </div>
      {error && <p role="alert" className="error-banner">{error}</p>}
    </div>
  );
}
