import { useEffect, useRef, useState } from 'react';
import { Plus, UsersRound, X } from 'lucide-react';
import { AccountPicker } from './AccountPicker';
import { normalizeUsername } from './auth';
import type { AppState, Member } from './types';

export type GroupMode = 'create' | 'manage' | 'copy';

type Props = {
  mode: GroupMode;
  owner: string;
  groupName: string;
  state: AppState;
  onClose: () => void;
  onSave: (name: string, members: Member[]) => Promise<void>;
};

export function GroupDialog({ mode, owner, groupName, state, onClose, onSave }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(mode === 'manage' ? groupName : '');
  const [guest, setGuest] = useState('');
  const [members, setMembers] = useState<Member[]>(() => {
    if (mode === 'create') return [{ id: crypto.randomUUID(), name: owner }];
    if (mode === 'copy') return state.members.map(({ id, name }) => ({ id, name }));
    return state.members;
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const busy = saving || adding;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function addAccount(account: Member) {
    const match = members.find(member => normalizeUsername(member.name) === account.name);
    if (match) {
      if (!window.confirm(`Link ${match.name} to @${account.name} and share this group's history?`)) return;
      setMembers(members.map(member => member === match ? { ...account, id: member.id } : member));
    } else {
      setMembers([...members, account]);
    }
    setError('');
  }

  function addGuest() {
    const value = guest.trim();
    if (!value) return;
    if (members.some(member => normalizeUsername(member.name) === normalizeUsername(value))) {
      setError('That name is already in this group.');
      return;
    }
    setMembers([...members, { id: crypto.randomUUID(), name: value }]);
    setGuest('');
    setError('');
  }

  function remove(member: Member) {
    const { id, name } = member;
    if (member.accountId && mode === 'manage') {
      setMembers(members.map(item => item.id === id ? { id, name } : item));
    } else if (mode !== 'create' && (
      state.expenses.some(expense => expense.paidBy === id || expense.splitBetween.includes(id)) ||
      state.settledPayments.some(payment => payment.from === id || payment.to === id)
    )) {
      setError('This member is part of an expense or payment and must stay in the history.');
      return;
    } else {
      setMembers(members.filter(item => item.id !== id));
    }
    setError('');
  }

  async function save() {
    if (busy || !name.trim()) return;
    if (guest.trim()) return setError('Add the guest or clear the guest name before saving.');
    setSaving(true);
    try {
      await onSave(name.trim(), members);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this group.');
      setSaving(false);
    }
  }

  return (
    <dialog className="group-dialog" ref={dialog} aria-labelledby="group-title"
      onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
      <header className="panel-header">
        <h2 id="group-title"><UsersRound size={22} />
          {mode === 'manage' ? 'Manage members' : mode === 'copy' ? 'Save a private copy' : 'New group'}
        </h2>
        <button className="ghost-button" aria-label="Close" disabled={saving} onClick={onClose}><X size={18} /></button>
      </header>
      {mode === 'manage' ? <strong>{name}</strong> : (
        <label>Group name
          <input value={name} disabled={busy} onChange={event => setName(event.target.value)} placeholder="e.g. Weekend trip" />
        </label>
      )}
      {mode !== 'copy' ? <>
        <p>Registered members can view bills and payments and add new bills. Guests have no account access.</p>
        <AccountPicker members={members} disabled={busy} onAdding={setAdding} onAdd={addAccount} />
        <form className="inline-form" onSubmit={event => { event.preventDefault(); addGuest(); }}>
          <input aria-label="Guest name" placeholder="Guest name" value={guest} disabled={busy}
            onChange={event => setGuest(event.target.value)} />
          <button className="ghost-button" disabled={busy || !guest.trim()}><Plus size={16} /> Add guest</button>
        </form>
      </> : <p>Copy members, expenses and payments without sharing with any accounts.</p>}
      <h3>Members ({members.length})</h3>
      <ul>
        {members.map(member => {
          const self = normalizeUsername(member.name) === normalizeUsername(owner) && !member.accountId;
          const unlink = mode === 'manage' && member.accountId;
          return <li key={member.id}>
            <span>{member.accountId && '@'}{member.name}{self && ' (you)'}</span>
            {mode !== 'copy' && !self && (
              <button className="ghost-button" disabled={busy} onClick={() => remove(member)}
                aria-label={`${unlink ? 'Unlink' : 'Remove'} ${member.name}`}>{unlink ? 'Unlink' : 'Remove'}</button>
            )}
          </li>;
        })}
      </ul>
      {mode === 'manage' && <p>Unlinking stops access and keeps past expenses. Saving also saves current bill changes.</p>}
      {error && <p className="error-banner" role="alert">{error}</p>}
      <footer className="button-row">
        <button className="ghost-button" onClick={onClose} disabled={saving}>Cancel</button>
        <button className="primary-button" onClick={save} disabled={busy || !name.trim()}>
          {saving ? 'Saving…' : mode === 'manage' ? 'Save changes' : mode === 'copy' ? 'Save copy' : 'Create group'}
        </button>
      </footer>
    </dialog>
  );
}
