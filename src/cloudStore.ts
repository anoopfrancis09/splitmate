import type { AppState, Expense, Member } from './types';
import { defaultState, normalizeState } from './stateUtils';
import { isSupabaseConfigured, supabase } from './supabaseClient';

type BillGroupRow = {
  id: string;
  user_id: string | null;
  shared_with: string[];
  name: string | null;
  currency: string | null;
  data: unknown;
  created_at: string | null;
  updated_at: string | null;
};

export type BillGroupSummary = {
  ownerId: string | null;
  shared: boolean;
  id: string;
  name: string;
  currency: string;
  createdAt: string | null;
  updatedAt: string | null;
  memberCount: number;
  expenseCount: number;
  totalSpent: number;
};

export type CloudLoadResult = {
  summary: BillGroupSummary;
  id: string;
  name: string;
  state: AppState;
  updatedAt: string | null;
};

function assertSupabaseReady() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.');
  }
}

// Another account can write arbitrary JSON through the API. Don't let one
// malformed shared set prevent the recipient from opening their own sets.
function isReadableGroup(row: BillGroupRow): boolean {
  if (!row.shared_with.length) return true;
  const data = row.data as Partial<AppState> | null;
  const string = (value: unknown) => typeof value === 'string';
  return /^[a-z]{3}$/i.test(row.currency ?? '') &&
    Array.isArray(data?.members) && data.members.every(m =>
      string(m?.id) && string(m.name) && (!m.accountId || string(m.accountId))) &&
    Array.isArray(data.expenses) && data.expenses.every(e =>
      string(e?.id) && string(e.description) && string(e.date) && string(e.paidBy) &&
      Number.isFinite(e.amount) && Array.isArray(e.splitBetween) && e.splitBetween.every(string) &&
      (!e.splitMode || ['equal', 'percentages', 'shares'].includes(e.splitMode)) &&
      Object.values(e.splitValues ?? {}).every(Number.isFinite)) &&
    Array.isArray(data.settledPayments) && data.settledPayments.every(p =>
      string(p?.id) && string(p.from) && string(p.to) && string(p.date) && Number.isFinite(p.amount));
}

function toSummary(row: BillGroupRow): BillGroupSummary {
  const normalized = normalizeState(row.data);

  return {
    id: row.id,
    name: row.name || 'Untitled bill set',
    currency: row.currency || normalized.currency || defaultState.currency,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ownerId: row.user_id,
    shared: row.shared_with.length > 0,
    memberCount: normalized.members.length,
    expenseCount: normalized.expenses.length,
    totalSpent: normalized.expenses.reduce((total, expense) => total + expense.amount, 0),
  };
}

export async function listBillGroupsFromCloud(): Promise<BillGroupSummary[]> {
  assertSupabaseReady();

  const { data, error } = await supabase!
    .from('bill_groups')
    .select('id, user_id, shared_with, name, currency, data, created_at, updated_at')
    .order('updated_at', { ascending: false });

  if (error) throw new Error(error.message);
  return ((data ?? []) as BillGroupRow[]).filter(isReadableGroup).map(toSummary);
}

export async function loadBillGroupFromCloud(groupId: string): Promise<CloudLoadResult | null> {
  assertSupabaseReady();

  const { data, error } = await supabase!
    .from('bill_groups')
    .select('id, user_id, shared_with, name, currency, data, created_at, updated_at')
    .eq('id', groupId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) return null;

  const row = data as BillGroupRow;
  if (!isReadableGroup(row)) throw new Error('This shared bill set contains invalid data.');
  const normalized = normalizeState(row.data);

  return {
    summary: toSummary(row),
    id: row.id,
    name: row.name || 'Untitled bill set',
    state: {
      ...normalized,
      currency: row.currency || normalized.currency,
    },
    updatedAt: row.updated_at,
  };
}

export async function writeGroupBill(groupId: string, bill: Expense, currency: string, original: Expense | null) {
  assertSupabaseReady();
  const { data, error } = await supabase!.rpc('write_group_bill', {
    original_bill: original,
    group_id: groupId, bill, expected_currency: currency,
  });
  if (error) throw new Error(error.message);
  const row = data as BillGroupRow;
  return { summary: toSummary(row), state: normalizeState(row.data) };
}

export async function createBillGroupInCloud(name: string, state: AppState, userId: string): Promise<CloudLoadResult> {
  assertSupabaseReady();

  const now = new Date().toISOString();
  const { data, error } = await supabase!
    .from('bill_groups')
    .insert({
      user_id: userId,
      name,
      currency: state.currency,
      data: state,
      shared_with: sharedAccountIds(state),
      created_at: now,
      updated_at: now,
    })
    .select('id, user_id, shared_with, name, currency, data, created_at, updated_at')
    .single();

  if (error) throw new Error(error.message);

  const row = data as BillGroupRow;
  return {
    summary: toSummary(row),
    id: row.id,
    name: row.name || name,
    state: normalizeState(row.data),
    updatedAt: row.updated_at,
  };
}

export async function saveBillGroupToCloud(groupId: string, name: string, state: AppState, lastUpdated: string | null): Promise<string | null> {
  assertSupabaseReady();

  const { data, error } = await supabase!
    .from('bill_groups')
    .update({
      name,
      currency: state.currency,
      data: state,
      shared_with: sharedAccountIds(state),
      updated_at: new Date().toISOString(),
    })
    .eq('id', groupId)
    .eq('updated_at', lastUpdated)
    .select('updated_at')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error('This bill set changed or is no longer available. Reload it before saving.');
  return data.updated_at;
}

export async function deleteBillGroupFromCloud(groupId: string): Promise<void> {
  assertSupabaseReady();

  const { data, error } = await supabase!
    .from('bill_groups')
    .delete()
    .eq('id', groupId)
    .select('id')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error('The group is unavailable or you do not have permission to delete it.');
}

function sharedAccountIds(state: AppState) {
  return state.members.flatMap(member => member.accountId ? [member.accountId] : []);
}

export async function findAccount(handle: string): Promise<Member> {
  assertSupabaseReady();
  const { data, error } = await supabase!.rpc('find_splitmate_account', { handle }).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('No account found. Check the exact username.');
  const account = data as { id: string; username: string };
  return { id: crypto.randomUUID(), name: account.username, accountId: account.id };
}

export async function listUsernames(): Promise<string[]> {
  assertSupabaseReady();
  const names: string[] = [];
  // Supabase limits rows per response. Continue until the directory is exhausted.
  const pageSize = 500;
  while (true) {
    const { data, error, count } = await supabase!
      .rpc('list_splitmate_usernames', {}, { count: 'exact' })
      .order('username')
      .range(names.length, names.length + pageSize - 1);
    if (error) throw new Error(error.message);
    const rows = data as { username: string }[];
    if (!rows.length) break;
    names.push(...rows.map(row => row.username));
    if (count !== null && names.length >= count) break;
  }
  return [...new Set(names)];
}
