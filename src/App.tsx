import { GroupsHome } from './GroupsHome';
import { GroupDialog, type GroupMode } from './GroupDialog';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import {
  ArrowRight,
  BadgeDollarSign,
  CheckCircle2,
  ArrowLeft,
  Loader2,
  LogIn,
  Save,
  LogOut,
  LockKeyhole,
  Pencil,
  ReceiptText,
  RefreshCcw,
  Trash2,
  UsersRound,
  WalletCards,
} from 'lucide-react';
import type { AppState, Expense, Member, Settlement, SplitMode } from './types';
import {
  writeGroupBill,
  createBillGroupInCloud,
  deleteBillGroupFromCloud,
  loadBillGroupFromCloud,
  saveBillGroupToCloud,
  type CloudLoadResult,
} from './cloudStore';
import { currencyOptions, formatMoney } from './money';
import { isSupabaseConfigured, supabase } from './supabaseClient';
import { hasProfile, loginWithUsername, logoutCurrentUser, normalizeUsername, registerWithUsername, type AuthMode } from './auth';
import {
  calculateBalances,
  calculatePairwiseSettlements,
  calculateSimplifiedSettlements,
  getExpenseOwedAmounts,
  getMemberName,
} from './settlements';

const splitModeLabels: Record<SplitMode, string> = {
  equal: 'Equal split',
  shares: 'Share split',
  percentages: 'Percentage split',
};

type CloudStatus = 'idle' | 'loading' | 'saving' | 'success' | 'error';

function getUsernameFromUser(user: User | null) {
  if (!user) return '';
  const metadataUsername = typeof user.user_metadata?.username === 'string' ? user.user_metadata.username : '';
  return metadataUsername || user.email?.replace('@splitmate.local', '') || 'User';
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function toInputNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

function getEqualPercentages(memberIds: string[]): Record<string, string> {
  if (!memberIds.length) return {};

  const result: Record<string, string> = {};
  const base = Math.floor((10000 / memberIds.length)) / 100;
  let allocated = 0;

  memberIds.forEach((memberId, index) => {
    const value = index === memberIds.length - 1 ? Number((100 - allocated).toFixed(2)) : base;
    result[memberId] = toInputNumber(value);
    allocated = Number((allocated + value).toFixed(2));
  });

  return result;
}

function getDefaultSplitValues(memberIds: string[], mode: SplitMode): Record<string, string> {
  if (mode === 'percentages') return getEqualPercentages(memberIds);
  if (mode === 'shares') return Object.fromEntries(memberIds.map((memberId) => [memberId, '1']));
  return {};
}

function groupFromLocation() {
  return window.location.hash.match(/^#\/groups\/([^/]+)$/)?.[1] ?? null;
}

// Keep credentials local to this form. Unmounting it discards both values.
function AuthForm({ mode, error, onSubmit }: {
  mode: AuthMode;
  error: string;
  onSubmit: (username: string, password: string) => Promise<void>;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [focused, setFocused] = useState<'username' | 'password' | null>(null);
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const resetRestoredForm = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setUsername('');
      setPassword('');
      setFocused(null);
      // Replace the DOM inputs too, in case the browser restored their values.
      setGeneration(value => value + 1);
    };
    window.addEventListener('pageshow', resetRestoredForm);
    return () => window.removeEventListener('pageshow', resetRestoredForm);
  }, []);

  return (
    <form key={generation} className="login-form" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      void onSubmit(username, password);
    }}>
      <label>
        Username
        <div className="password-input">
          <LogIn size={18} />
          <input
            type="text"
            value={username}
            placeholder="Enter your username"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={focused !== 'username'}
            onPointerDown={() => setFocused('username')}
            onFocus={() => setFocused('username')}
            onBlur={() => setFocused(null)}
            onChange={event => setUsername(normalizeUsername(event.target.value))}
          />
        </div>
      </label>
      <label>
        Password
        <div className="password-input">
          <LockKeyhole size={18} />
          <input
            type="password"
            value={password}
            placeholder={mode === 'login' ? 'Enter your password' : 'Create a password'}
            autoComplete={mode === 'login' ? 'off' : 'new-password'}
            readOnly={focused !== 'password'}
            onPointerDown={() => setFocused('password')}
            onFocus={() => setFocused('password')}
            onBlur={() => setFocused(null)}
            onChange={event => setPassword(event.target.value)}
          />
        </div>
      </label>
      {error && <div className="error-banner compact" role="alert">{error}</div>}
      <button type="submit" className="primary-button full-width-button"
        disabled={!isSupabaseConfigured || !username || !password}>
        <LogIn size={18} /> {mode === 'login' ? 'Login' : 'Register'}
      </button>
    </form>
  );
}

function App() {
  const [groupId, setGroupId] = useState(groupFromLocation);
  const [logoutError, setLogoutError] = useState('');
  useEffect(() => {
    const navigate = () => {
      setGroupId(groupFromLocation());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  useEffect(() => {
    document.title = groupId ? 'Group · SplitMate' : 'SplitMate';
  }, [groupId]);

  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<AuthMode>('login');
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false);
      return;
    }

    const client = supabase;
    let revision = 0;
    let candidate: User | null = null;
    let timer: number | undefined;

    async function verify(account: User, request: number) {
      try {
        const active = await hasProfile(account.id);
        if (request !== revision) return;
        if (active) {
          setUser(account);
          setAuthError('');
        } else {
          setUser(null);
          setAuthMode('login');
          setAuthError('This account is disabled. Contact the app administrator.');
          await client.auth.signOut({ scope: 'local' });
        }
      } catch (err) {
        if (request !== revision) return;
        setUser(null);
        setAuthError(getErrorMessage(err));
      } finally {
        if (request === revision) setAuthLoading(false);
      }
    }

    // INITIAL_SESSION also covers persisted sessions. Defer database calls
    // until Supabase has released the auth callback's session lock.
    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
      const request = ++revision;
      window.clearTimeout(timer);
      candidate = session?.user ?? null;
      if (!candidate) {
        setUser(null);
        setAuthLoading(false);
        if (event === 'SIGNED_OUT') {
          setAuthMode('login');
          window.location.hash = '/';
        }
        return;
      }
      const account = candidate;
      setUser(current => current?.id === account.id ? current : null);
      timer = window.setTimeout(() => void verify(account, request), 0);
    });

    const recheck = () => {
      if (candidate && !document.hidden) void verify(candidate, ++revision);
    };
    window.addEventListener('focus', recheck);
    const interval = window.setInterval(recheck, 60_000);
    return () => {
      revision++;
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.removeEventListener('focus', recheck);
      listener.subscription.unsubscribe();
    };
  }, []);

  const handleAuthSubmit = async (authUsername: string, authPassword: string) => {
    setAuthError('');

    try {
      setAuthLoading(true);
      if (authMode === 'register') {
        await registerWithUsername(authUsername, authPassword);
      } else {
        await loginWithUsername(authUsername, authPassword);
      }
      setLogoutError('');
    } catch (authSubmitError) {
      setAuthError(getErrorMessage(authSubmitError));
    } finally {
      setAuthLoading(false);
    }
  };

  const logout = async () => {
    try {
      await logoutCurrentUser();
      setAuthError('');
      setLogoutError('');
    } catch (logoutError) {
      setLogoutError(getErrorMessage(logoutError));
    }
  };

  if (authLoading && !user) {
    return (
      <main className="login-shell">
        <section className="login-card">
          <div className="login-brand">
            <div className="brand-mark">
              <WalletCards size={28} />
            </div>
            <div>
              <span className="brand-name">SplitMate</span>
              <span className="brand-subtitle">Group bill splitter</span>
            </div>
          </div>
          <div className="settled-state">
            <Loader2 size={32} className="spin" />
            <p>Checking your session...</p>
          </div>
        </section>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="login-shell">
        <section className="login-card">
          <div className="login-brand">
            <div className="brand-mark">
              <WalletCards size={28} />
            </div>
            <div>
              <span className="brand-name">SplitMate</span>
              <span className="brand-subtitle">Group bill splitter</span>
            </div>
          </div>

          <div className="login-heading">
            {/* <p className="eyebrow">Supabase account</p> */}
            <h1>{authMode === 'login' ? 'Login' : 'Create your account.'}</h1>
          </div>

          {!isSupabaseConfigured ? (
            <div className="error-banner compact">Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY before using account login.</div>
          ) : null}

          <AuthForm key={authMode} mode={authMode} error={authError} onSubmit={handleAuthSubmit} />

          <button
            type="button"
            className="ghost-button full-width-button guest-login-button"
            onClick={() => {
              setAuthMode((current) => (current === 'login' ? 'register' : 'login'));
              setAuthError('');
            }}
          >
            {authMode === 'login' ? 'New user? Register here' : 'Already registered? Login'}
          </button>

          {/* <p className="auth-note">
            This uses Supabase Auth sessions. Your rows are protected by Row Level Security, so you can see your own bill sets and those shared with you.
          </p> */}
        </section>
      </main>
    );
  }

  const username = getUsernameFromUser(user);
  return (
    <main className={groupId ? 'app-shell' : 'app-shell home-shell'}>
      <nav className="topbar">
        <a className="brand" href="#/" aria-label="SplitMate home">
          <img src="/favicon.svg" alt="" width="38" height="38" />
          <span className="brand-name">SplitMate</span>
        </a>
        <div className="topbar-actions">
          <span className="account-name">@{username}</span>
          <button className="ghost-button logout-button" aria-label="Logout" onClick={logout}>
            <LogOut size={17} /> <span>Logout</span>
          </button>
        </div>
      </nav>
      {logoutError && <p className="error-banner" role="alert">{logoutError}</p>}
      {groupId ? (
        <GroupRoute key={user.id + groupId} groupId={groupId} user={user} />
      ) : (
        <GroupsHome key={user.id} userId={user.id} username={username} />
      )}
    </main>
  );
}

function GroupRoute({ groupId, user }: { groupId: string; user: User }) {
  const [group, setGroup] = useState<CloudLoadResult | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    loadBillGroupFromCloud(groupId).then(result => {
      if (cancelled) return;
      if (result) {
        document.title = result.name + ' · SplitMate';
        setGroup(result);
      } else {
        setError('This group is unavailable or you no longer have access.');
      }
    }).catch(err => {
      if (!cancelled) setError(getErrorMessage(err));
    });
    return () => { cancelled = true; };
  }, [groupId]);

  return <>
    <a href="#/" className="groups-back"><ArrowLeft size={17} /> All groups</a>
    {error ? <p className="error-banner" role="alert">{error}</p> :
      group ? <GroupPage initial={group} user={user} /> : <p role="status">Loading group…</p>}
  </>;
}

function GroupPage({ initial, user }: { initial: CloudLoadResult; user: User }) {
  const [state, setState] = useState(initial.state);
  const [groupMode, setGroupMode] = useState<GroupMode | null>(null);
  const descriptionInput = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<{
    original: Expense;
    draft: { description: string; amount: string; date: string; payer: string;
      between: string[]; mode: SplitMode; values: Record<string, string> };
  } | null>(null);
  const [expenseDescription, setExpenseDescription] = useState('');
  const [expenseAmount, setExpenseAmount] = useState('');
  const [paidBy, setPaidBy] = useState(state.members[0]?.id ?? '');
  const [splitBetween, setSplitBetween] = useState<string[]>(state.members.map((member) => member.id));
  const [splitMode, setSplitMode] = useState<SplitMode>('equal');
  const [splitValues, setSplitValues] = useState<Record<string, string>>({});
  const [expenseDate, setExpenseDate] = useState(new Date().toISOString().slice(0, 10));
  const [error, setError] = useState('');
  const [cloudStatus, setCloudStatus] = useState<CloudStatus>('idle');
  const [cloudMessage, setCloudMessage] = useState('');
  const [cloudUpdatedAt, setCloudUpdatedAt] = useState(initial.updatedAt);
  const [activeGroupName, setActiveGroupName] = useState(initial.name);
  const activeGroupId = initial.id;
  const savedState = useRef(state);
  const hasLocalChanges = savedState.current !== state;
  const canEdit = initial.summary.ownerId === user.id;
  const canAddBill = canEdit || initial.summary.shared;
  const isCloudBusy = cloudStatus === 'loading' || cloudStatus === 'saving';
  const shouldSimplifyDebts = state.simplifyDebts;


  useEffect(() => {
    if (!state.members.some((member) => member.id === paidBy)) {
      setPaidBy(state.members[0]?.id ?? '');
    }

    setSplitBetween((current) => {
      const validIds = current.filter((id) => state.members.some((member) => member.id === id));
      return validIds.length ? validIds : state.members.map((member) => member.id);
    });
  }, [paidBy, state.members]);

  const balances = useMemo(
    () => calculateBalances(state.members, state.expenses, state.settledPayments),
    [state.members, state.expenses, state.settledPayments],
  );

  const settlements = useMemo(() => {
    return shouldSimplifyDebts
      ? calculateSimplifiedSettlements(balances)
      : calculatePairwiseSettlements(state.expenses, state.settledPayments);
  }, [balances, state.expenses, state.settledPayments, shouldSimplifyDebts]);

  const totalSpent = useMemo(
    () => state.expenses.reduce((total, expense) => total + expense.amount, 0),
    [state.expenses],
  );

  const memberLookup = useMemo(() => new Map(state.members.map((member) => [member.id, member.name])), [state.members]);

  const selectedSplitValues = useMemo(() => {
    return splitBetween.map((memberId) => ({
      memberId,
      name: getMemberName(state.members, memberId),
      value: splitValues[memberId] ?? '',
    }));
  }, [splitBetween, splitValues, state.members]);

  const customSplitTotal = useMemo(() => {
    return selectedSplitValues.reduce((total, item) => total + (Number(item.value) || 0), 0);
  }, [selectedSplitValues]);

  const splitPreview = useMemo(() => {
    const amount = Number(expenseAmount);
    if (!Number.isFinite(amount) || amount <= 0 || !splitBetween.length) return [];

    const previewExpense: Expense = {
      id: 'preview',
      description: expenseDescription || 'Preview',
      amount,
      paidBy,
      splitBetween,
      splitMode,
      splitValues:
        splitMode === 'equal'
          ? undefined
          : Object.fromEntries(splitBetween.map((memberId) => [memberId, Number(splitValues[memberId] ?? 0)])),
      date: expenseDate,
    };

    const owedAmounts = getExpenseOwedAmounts(previewExpense);

    return splitBetween.map((memberId) => ({
      memberId,
      amount: owedAmounts[memberId] ?? 0,
    }));
  }, [expenseAmount, expenseDescription, expenseDate, paidBy, splitBetween, splitMode, splitValues]);

  const requireEditor = (message = 'Please login before making changes in this app.') => {
    if (canEdit) return true;
    setError(message);
    return false;
  };

  // Preserve the current bill form while another member's entries arrive.
  const refreshActiveState = (latest: CloudLoadResult) => {
    savedState.current = latest.state;
    setState(latest.state);
    setActiveGroupName(latest.name);
    setCloudUpdatedAt(latest.updatedAt);
  };

  const [refresh, setRefresh] = useState(false);
  useEffect(() => {
    if (hasLocalChanges || isCloudBusy || groupMode) return;
    let cancelled = false;
    const refreshGroup = async () => {
      try {
        const latest = await loadBillGroupFromCloud(activeGroupId);
        if (cancelled) return;
        if (!latest) {
          window.location.replace('#/');
          return;
        }
        if (latest.updatedAt !== cloudUpdatedAt) refreshActiveState(latest);
        setCloudMessage('Group up to date.');
        setCloudStatus('success');
      } catch (err) {
        if (!cancelled) {
          setCloudStatus('error');
          setCloudMessage(getErrorMessage(err));
        }
      }
    };
    if (refresh) void refreshGroup().finally(() => { if (!cancelled) setRefresh(false); });
    window.addEventListener('focus', refreshGroup);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refreshGroup);
    };
  }, [activeGroupId, hasLocalChanges, isCloudBusy, groupMode, cloudUpdatedAt, refresh]);

  const saveGroupDialog = async (name: string, members: Member[]) => {
    if (!user || !groupMode) throw new Error('Sign in to save this group.');
    if (groupMode === 'manage') {
      if (!canEdit) throw new Error('Only the owner can change members.');
      const next = { ...state, members };
      const updated = await saveBillGroupToCloud(activeGroupId, name, next, cloudUpdatedAt);
      setCloudUpdatedAt(updated);
      savedState.current = next;
      setState(next);
      const ids = members.map(member => member.id);
      setSplitBetween(ids);
      setSplitValues(getDefaultSplitValues(ids, splitMode));
      setError('');
      setGroupMode(null);
      setCloudStatus('success');
      setCloudMessage('Members saved.');
    } else {
      const created = await createBillGroupInCloud(name, { ...state, members }, user.id);
      window.location.hash = '/groups/' + created.id;
    }
  };

  // A bill belongs to the shared group row. Commit it before acknowledging
  // the change or clearing the form, and keep the previous version on failure.
  const saveSelectedGroup = async (next: AppState, success: string) => {
    if (isCloudBusy || !canEdit) return false;
    setCloudStatus('saving');
    setCloudMessage(`Saving “${activeGroupName}”…`);
    setError('');
    try {
      const updatedAt = await saveBillGroupToCloud(activeGroupId, activeGroupName, next, cloudUpdatedAt);
      setCloudUpdatedAt(updatedAt);
      savedState.current = next;
      setState(next);
      setCloudStatus('success');
      setCloudMessage(success);
      return true;
    } catch (saveError) {
      setCloudStatus('error');
      setCloudMessage(`Could not save “${activeGroupName}”. ${getErrorMessage(saveError)}`);
      return false;
    }
  };

  const deleteActiveCloudGroup = async () => {
    if (!requireEditor('Please login to delete saved bill sets.')) return;
    const confirmed = window.confirm(`Delete “${activeGroupName}” and all its bills and payments for everyone? This cannot be undone.`);
    if (!confirmed) return;

    try {
      setCloudStatus('saving');
      setCloudMessage(`Deleting “${activeGroupName}” from Supabase...`);
      await deleteBillGroupFromCloud(activeGroupId);
      window.location.replace('#/');
    } catch (deleteError) {
      setCloudStatus('error');
      setCloudMessage(getErrorMessage(deleteError));
    }
  };

  const startEdit = (expense: Expense) => {
    if (!user || expense.createdBy !== user.id || editing || !canAddBill) return;
    setEditing({
      original: expense,
      draft: { description: expenseDescription, amount: expenseAmount, date: expenseDate,
        payer: paidBy, between: splitBetween, mode: splitMode, values: splitValues },
    });
    setExpenseDescription(expense.description);
    setExpenseAmount(String(expense.amount));
    setExpenseDate(expense.date);
    setPaidBy(expense.paidBy);
    setSplitBetween(expense.splitBetween);
    setSplitMode(expense.splitMode ?? 'equal');
    setSplitValues(Object.fromEntries(Object.entries(expense.splitValues ?? {}).map(([id, value]) => [id, String(value)])));
    setError('');
    descriptionInput.current?.focus();
  };

  const finishEdit = () => {
    if (!editing) return;
    const { draft } = editing;
    setEditing(null);
    setExpenseDescription(draft.description);
    setExpenseAmount(draft.amount);
    setExpenseDate(draft.date);
    setPaidBy(draft.payer);
    setSplitBetween(draft.between);
    setSplitMode(draft.mode);
    setSplitValues(draft.values);
    setError('');
  };

  const submitExpense = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAddBill || isCloudBusy) return;
    if (editing && editing.original.createdBy !== user.id) return;

    const amount = Number(expenseAmount);
    const trimmedDescription = expenseDescription.trim();

    if (!editing && state.members.length < 2) {
      setError('Add at least two members before adding expenses.');
      return;
    }

    if (!trimmedDescription) {
      setError('Add a short description for this expense.');
      return;
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      setError('Enter a valid amount greater than zero.');
      return;
    }

    if (!paidBy) {
      setError('Choose who paid this bill.');
      return;
    }

    if (!splitBetween.length) {
      setError('Select at least one member to split this bill with.');
      return;
    }

    if (splitMode === 'shares') {
      const hasInvalidShare = splitBetween.some((memberId) => !Number.isFinite(Number(splitValues[memberId])) || Number(splitValues[memberId]) <= 0);
      if (hasInvalidShare) {
        setError('Add a positive share value for every selected member.');
        return;
      }
    }

    if (splitMode === 'percentages') {
      const hasInvalidPercentage = splitBetween.some(
        (memberId) => !Number.isFinite(Number(splitValues[memberId])) || Number(splitValues[memberId]) <= 0,
      );

      if (hasInvalidPercentage) {
        setError('Add a positive percentage for every selected member.');
        return;
      }

      if (Math.abs(customSplitTotal - 100) > 0.01) {
        setError(`Percentage split must add up to 100%. Current total is ${toInputNumber(customSplitTotal)}%.`);
        return;
      }
    }

    const newExpense: Expense = {
      id: editing?.original.id ?? crypto.randomUUID(),
      description: trimmedDescription,
      amount,
      paidBy,
      splitBetween,
      splitMode,
      splitValues:
        splitMode === 'equal'
          ? undefined
          : Object.fromEntries(splitBetween.map((memberId) => [memberId, Number(splitValues[memberId])])),
      date: expenseDate,
    };

    const success = `Saved “${trimmedDescription}” to “${activeGroupName}”.`;
    let members = state.members;
    if (editing && hasLocalChanges) {
      setError('Click Save settings before updating this bill.');
      return;
    }
    if (!hasLocalChanges || !canEdit) {
      // The server checks the original bill while keeping unrelated changes.
      setCloudStatus('saving');
      setCloudMessage(`Saving “${trimmedDescription}”…`);
      try {
        const result = await writeGroupBill(activeGroupId, newExpense, state.currency, editing?.original ?? null);
        members = result.state.members;
        refreshActiveState({ ...result.summary, ...result });
        setCloudStatus('success');
        setCloudMessage(success);
      } catch (err) {
        setCloudStatus('error');
        setCloudMessage(`Could not save the bill. ${getErrorMessage(err)}`);
        return;
      }
    } else {
      // Owner-only changes (e.g. currency) need a version-checked full save.
      const added = { ...newExpense, createdBy: user.id };
      if (!await saveSelectedGroup({ ...state, expenses: [added, ...state.expenses] }, success)) return;
    }
    if (editing) {
      finishEdit();
      return;
    }
    setExpenseDescription('');
    setExpenseAmount('');
    setSplitBetween(members.map(member => member.id));
    setSplitMode('equal');
    setSplitValues({});
    setExpenseDate(new Date().toISOString().slice(0, 10));
    setError('');
  };

  const deleteExpense = (expenseId: string) => {
    if (!requireEditor('Please login to delete expenses.')) return;
    const expenses = state.expenses.filter(expense => expense.id !== expenseId);
    if (!window.confirm('Delete this bill from the saved group?')) return;
    void saveSelectedGroup(
      { ...state, expenses },
      `Deleted the bill from “${activeGroupName}”.`,
    );
  };

  const handleSplitModeChange = (mode: SplitMode) => {
    if (!canAddBill) return;
    setSplitMode(mode);
    setSplitValues((current) => {
      if (mode === 'equal') return {};
      if (mode === 'percentages') return getEqualPercentages(splitBetween);
      return Object.fromEntries(splitBetween.map((memberId) => [memberId, current[memberId] || '1']));
    });
  };

  const selectAllSplitMembers = () => {
    if (!canAddBill) return;
    const allMemberIds = state.members.map((member) => member.id);
    setSplitBetween(allMemberIds);
    setSplitValues(getDefaultSplitValues(allMemberIds, splitMode));
  };

  const toggleSplitMember = (memberId: string) => {
    if (!canAddBill) return;
    setSplitBetween((current) => {
      const next = current.includes(memberId) ? current.filter((id) => id !== memberId) : [...current, memberId];

      setSplitValues((values) => {
        if (splitMode === 'equal') return {};
        if (splitMode === 'percentages') return getEqualPercentages(next);

        const nextValues = { ...values };
        if (next.includes(memberId)) {
          nextValues[memberId] = nextValues[memberId] || '1';
        } else {
          delete nextValues[memberId];
        }
        return nextValues;
      });

      return next;
    });
  };

  const updateSplitValue = (memberId: string, value: string) => {
    if (!canAddBill) return;
    setSplitValues((current) => ({ ...current, [memberId]: value }));
  };

  const resetCustomSplit = () => {
    if (!canAddBill) return;
    setSplitValues(getDefaultSplitValues(splitBetween, splitMode));
  };

  const markSettlementAsSettled = async (settlement: Settlement) => {
    if (!requireEditor('Please login to mark settlements as paid.')) return;

    const settledPayment = {
      id: crypto.randomUUID(),
      from: settlement.from,
      to: settlement.to,
      amount: settlement.amount,
      date: new Date().toISOString().slice(0, 10),
      settledAt: new Date().toISOString(),
    };

    const nextState: AppState = {
      ...state,
      settledPayments: [settledPayment, ...state.settledPayments],
    };

    await saveSelectedGroup(nextState, `Marked the payment as settled in “${activeGroupName}”.`);
  };

  const deleteSettledPayment = async (paymentId: string) => {
    if (!requireEditor('Please login to delete settled payment records.')) return;

    const nextState: AppState = {
      ...state,
      settledPayments: state.settledPayments.filter((payment) => payment.id !== paymentId),
    };

    await saveSelectedGroup(nextState, 'Removed the settled payment record.');
  };

  const getExpenseSplitLabel = (expense: Expense) => {
    const mode = expense.splitMode ?? 'equal';
    const memberNames = expense.splitBetween.map((id) => getMemberName(state.members, id));

    if (mode === 'equal') return `Equal split between ${memberNames.join(', ')}`;

    const splitDetails = expense.splitBetween
      .map((memberId) => {
        const value = expense.splitValues?.[memberId] ?? 0;
        const suffix = mode === 'percentages' ? '%' : value === 1 ? ' share' : ' shares';
        return `${getMemberName(state.members, memberId)} ${value}${suffix}`;
      })
      .join(', ');

    return `${splitModeLabels[mode]}: ${splitDetails}`;
  };

  return (
    <>
      {groupMode && (
        <GroupDialog mode={groupMode} owner={getUsernameFromUser(user)} groupName={activeGroupName}
          state={state} onClose={() => setGroupMode(null)} onSave={saveGroupDialog} />
      )}
      <header className="page-heading group-heading">
        <div>
          <h1>{activeGroupName}</h1>
          <p>{state.members.length} {state.members.length === 1 ? 'member' : 'members'} · {state.expenses.length} {state.expenses.length === 1 ? 'bill' : 'bills'} · {formatMoney(totalSpent, state.currency)} total</p>
        </div>
        <div className="button-row">
          <button className="ghost-button" title="Refresh group" aria-label="Refresh group"
            disabled={isCloudBusy || hasLocalChanges || refresh} onClick={() => setRefresh(true)}>
            <RefreshCcw size={17} className={refresh ? 'spin' : ''} />
          </button>
          {canEdit && <>
            <button className="ghost-button manage-members" disabled={isCloudBusy || Boolean(editing)} onClick={() => setGroupMode('manage')}>
              <UsersRound size={17} /> Manage members
            </button>
            <button className="danger-button" type="button" disabled={isCloudBusy} onClick={deleteActiveCloudGroup}>
              <Trash2 size={16} /> Delete group
            </button>
            {hasLocalChanges && <button className="primary-button" disabled={isCloudBusy}
              onClick={() => saveSelectedGroup(state, 'Group settings saved.')}><Save size={17} /> Save settings</button>}
          </>}
        </div>
      </header>
      {canEdit && <details className="group-settings">
        <summary>Group settings</summary>
        <div className="button-row">
          <label className="currency-select">
            <span>Currency</span>
            <select
              value={state.currency}
              disabled={!canEdit || isCloudBusy || Boolean(editing)}
              title={canEdit ? 'Change currency' : 'Guests cannot change the currency'}
              onChange={(event) => {
                if (canEdit) setState((current) => ({ ...current, currency: event.target.value }));
              }}
            >
              {currencyOptions.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </label>
          <button className="ghost-button" disabled={isCloudBusy} onClick={() => setGroupMode('copy')}>Save private copy</button>
        </div>
      </details>}
      {cloudStatus === 'success' && <span className="sr-only" role="status">{cloudMessage}</span>}
      {cloudStatus === 'error' && <p role="alert" className="error-banner">{cloudMessage}</p>}
      {error && <p role="alert" className="error-banner">{error}</p>}
      <nav className="group-jump" aria-label="Group sections">
        {['Bill', 'Debts', 'History'].map((label) => (
          <button key={label} type="button" aria-label={`Jump to ${label.toLowerCase()}`} onClick={() => {
            const section = document.getElementById(label.toLowerCase());
            section?.focus({ preventScroll: true });
            section?.scrollIntoView({ block: 'start' });
          }}>{label === 'Bill' ? (editing ? 'Edit bill' : 'Add bill') : label}</button>
        ))}
      </nav>
      <section className="layout-grid">
        <div className="stacked-panels">
          <section className="panel" id="bill" tabIndex={-1}>
            <div className="panel-header">
              <div>
                <h2><ReceiptText size={20} /> {editing ? 'Edit expense' : 'Add expense'}</h2>
              </div>
              <span className="pill">{splitModeLabels[splitMode]}</span>
            </div>

            <form onSubmit={submitExpense}>
              <fieldset className="expense-form" disabled={isCloudBusy || !canAddBill}>
              <label>
                Description
                <input
                  ref={descriptionInput}
                  value={expenseDescription}
                  onChange={(event) => setExpenseDescription(event.target.value)}
                  placeholder="e.g. Dinner, fuel, hotel"
                />
              </label>

              <div className="two-column-form">
                <label>
                  Amount ({state.currency})
                  <input
                    type="number" inputMode="decimal"
                    min="0"
                    step="0.01"
                    value={expenseAmount}
                    onChange={(event) => setExpenseAmount(event.target.value)}
                    placeholder="0.00"
                  />
                </label>
                <label>
                  Date
                  <input type="date" value={expenseDate} onChange={(event) => setExpenseDate(event.target.value)} />
                </label>
              </div>

              <label>
                Paid by
                <select value={paidBy} onChange={(event) => setPaidBy(event.target.value)} disabled={!state.members.length}>
                  {state.members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="split-box">
                <div className="split-box-header">
                  <span>Split method</span>
                </div>
                <div className="split-mode-grid">
                  {(['equal', 'shares', 'percentages'] as SplitMode[]).map((mode) => (
                    <button
                      key={mode}
                      aria-pressed={splitMode === mode}
                      aria-label={splitModeLabels[mode]}
                      type="button"
                      className={`mode-card ${splitMode === mode ? 'active' : ''}`}
                      onClick={() => handleSplitModeChange(mode)}
                    >
                      <strong className="split-short">{mode === 'percentages' ? '%' : mode === 'shares' ? 'Shares' : 'Equal'}</strong>
                      <strong className="split-long">{splitModeLabels[mode]}</strong>
                      <span>
                        {mode === 'equal'
                          ? 'Same amount each'
                          : mode === 'shares'
                            ? 'e.g. 2 shares vs 1 share'
                            : 'Must total 100%'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="split-box">
                <div className="split-box-header">
                  <span>Split between</span>
                  <button
                    type="button"
                    onClick={selectAllSplitMembers}
                    className="ghost-button mini-button"
                  >
                    Select all
                  </button>
                </div>
                <div className="checkbox-grid">
                  {state.members.map((member) => (
                    <label key={member.id} className="checkbox-card">
                      <input
                        type="checkbox"
                        checked={splitBetween.includes(member.id)}
                        onChange={() => toggleSplitMember(member.id)}
                      />
                      <span>{member.name}</span>
                    </label>
                  ))}
                </div>
              </div>

              {splitMode !== 'equal' && splitBetween.length ? (
                <div className="split-box">
                  <div className="split-box-header">
                    <span>{splitMode === 'shares' ? 'Shares per member' : 'Percentage per member'}</span>
                    <button type="button" className="ghost-button mini-button" onClick={resetCustomSplit}>
                      {splitMode === 'shares' ? 'Reset to 1 each' : 'Split 100% equally'}
                    </button>
                  </div>
                  <div className="split-value-list">
                    {selectedSplitValues.map((item) => (
                      <label key={item.memberId} className="split-value-row">
                        <span>{item.name}</span>
                        <div className="split-input-wrapper">
                          <input
                            type="number" inputMode="decimal"
                            min="0"
                            step={splitMode === 'shares' ? '0.5' : '0.01'}
                            value={item.value}
                            onChange={(event) => updateSplitValue(item.memberId, event.target.value)}
                            placeholder={splitMode === 'shares' ? '1' : '0'}
                          />
                          <em>{splitMode === 'shares' ? 'shares' : '%'}</em>
                        </div>
                      </label>
                    ))}
                  </div>
                  <p className={`split-total ${splitMode === 'percentages' && Math.abs(customSplitTotal - 100) > 0.01 ? 'warning' : ''}`}>
                    {splitMode === 'shares'
                      ? `Total shares: ${toInputNumber(customSplitTotal)}`
                      : `Total percentage: ${toInputNumber(customSplitTotal)}%`}
                  </p>
                </div>
              ) : null}

              {splitPreview.length ? (
                <div className="split-preview">
                  <span>Preview</span>
                  {splitPreview.map((item) => (
                    <div key={item.memberId}>
                      <span>{getMemberName(state.members, item.memberId)}</span>
                      <strong>{formatMoney(item.amount, state.currency)}</strong>
                    </div>
                  ))}
                </div>
              ) : null}

              <button type="submit" className="primary-button full-width-button">
                {editing ? <><Save size={18} /> Save changes</> : <><BadgeDollarSign size={18} /> Add bill</>}
              </button>
              {editing && <button type="button" className="ghost-button" onClick={finishEdit}>Cancel edit</button>}
              </fieldset>
              {cloudStatus === 'saving' && <p role="status">Saving changes…</p>}
            </form>
          </section>
        </div>

        <div className="stacked-panels">
          <section className="panel highlighted-panel" id="debts" tabIndex={-1}>
            <div className="panel-header">
              <div>
                <h2><CheckCircle2 size={20} /> {shouldSimplifyDebts ? 'Simplified debts' : 'Debts'}</h2>
              </div>
              <label className="toggle-row">
                <input
                  type="checkbox"
                  disabled={!canEdit || isCloudBusy || Boolean(editing)} checked={shouldSimplifyDebts}
                  onChange={(event) => {
                    setState((current) => ({ ...current, simplifyDebts: event.target.checked }));
                  }}
                />
                <span>Simplify debts</span>
              </label>
            </div>

            <div className="settlement-list">
              {settlements.length ? (
                settlements.map((settlement, index) => (
                  <div key={`${settlement.from}-${settlement.to}-${index}`} className="settlement-card">
                    <div className="settlement-flow">
                      <span>{getMemberName(state.members, settlement.from)}</span>
                      <ArrowRight size={17} />
                      <span>{getMemberName(state.members, settlement.to)}</span>
                    </div>
                    <div className="settlement-actions">
                      <strong>{formatMoney(settlement.amount, state.currency)}</strong>
                      {canEdit ? (
                        <button
                          type="button"
                          className="primary-button mini-button"
                          onClick={() => markSettlementAsSettled(settlement)}
                          disabled={isCloudBusy}
                          title="Mark this amount as paid"
                        >
                          <CheckCircle2 size={15} /> Settled
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))
              ) : (
                <div className="settled-state">
                  <CheckCircle2 size={34} />
                  <p>Everyone is settled up.</p>
                </div>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <p className="panel-kicker">Balances</p>
                <h2>Who is ahead or behind?</h2>
              </div>
            </div>

            <div className="balance-list">
              {balances.map((balance) => (
                <div key={balance.memberId} className="balance-row">
                  <span>{memberLookup.get(balance.memberId)}</span>
                  <strong className={balance.amount > 0 ? 'positive' : balance.amount < 0 ? 'negative' : ''}>
                    {balance.amount > 0 ? '+' : ''}{formatMoney(balance.amount, state.currency)}
                  </strong>
                </div>
              ))}
              {!balances.length ? <p className="empty-text">Balances will appear after adding members.</p> : null}
            </div>
          </section>
        </div>
      </section>

      <section className="panel full-width-panel" id="history" tabIndex={-1}>
        <div className="panel-header">
          <div>
            <h2><ReceiptText size={20} /> Expenses</h2>
          </div>
          <span className="pill">{state.expenses.length} {state.expenses.length === 1 ? 'bill' : 'bills'}</span>
        </div>

        <div className="expense-list">
          {state.expenses.length ? (
            state.expenses.map((expense) => (
              <article key={expense.id} className="expense-card">
                <div>
                  <h3>{expense.description}</h3>
                  <p>
                    Paid by <strong>{getMemberName(state.members, expense.paidBy)}</strong> · {getExpenseSplitLabel(expense)} · {expense.date}
                  </p>
                </div>
                <div className="expense-card-actions">
                  <strong>{formatMoney(expense.amount, state.currency)}</strong>
                  {canAddBill && expense.createdBy === user.id && (
                    <button className="edit-expense" title="Edit bill" disabled={isCloudBusy || Boolean(editing)}
                      onClick={() => startEdit(expense)} aria-label={`Edit ${expense.description}`}>
                      <Pencil size={16} />
                    </button>
                  )}
                  {canEdit ? (
                    <button disabled={isCloudBusy || editing?.original.id === expense.id} onClick={() => deleteExpense(expense.id)} aria-label={`Delete ${expense.description}`}>
                      <Trash2 size={16} />
                    </button>
                  ) : null}
                </div>
              </article>
            ))
          ) : (
            <p className="empty-text">No expenses yet. Add your first bill above.</p>
          )}
        </div>
      </section>

      <section className="panel full-width-panel">
        <div className="panel-header">
          <div>
            <h2><CheckCircle2 size={20} /> Payment activity</h2>
          </div>
          <span className="pill">{state.settledPayments.length} settled</span>
        </div>

        <div className="settled-payment-list">
          {state.settledPayments.length ? (
            state.settledPayments.map((payment) => (
              <article key={payment.id} className="settled-payment-card">
                <div>
                  <strong>
                    {getMemberName(state.members, payment.from)} paid {getMemberName(state.members, payment.to)}
                  </strong>
                  <span>Settled on {payment.date}</span>
                </div>
                <div className="expense-card-actions">
                  <strong>{formatMoney(payment.amount, state.currency)}</strong>
                  {canEdit ? (
                    <button type="button" disabled={isCloudBusy} onClick={() => deleteSettledPayment(payment.id)} aria-label="Delete settled payment record">
                      <Trash2 size={16} />
                    </button>
                  ) : null}
                </div>
              </article>
            ))
          ) : (
            <p className="empty-text">No payments have been marked as settled yet.</p>
          )}
        </div>
      </section>
    </>
  );
}

export default App;
