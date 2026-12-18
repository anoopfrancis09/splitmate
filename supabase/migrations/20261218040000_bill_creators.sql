-- Stamp the authenticated creator on every insertion, including private copies
-- and owner saves. Never infer authorship from the payer on historical bills.
create or replace function public.protect_bill_creators()
returns trigger language plpgsql set search_path = ''
as $$
declare
  previous jsonb := '{}';
  item jsonb;
  original jsonb;
  stamped jsonb := '[]';
  caller uuid := auth.uid();
begin
  if tg_op = 'UPDATE' then
    if old.data->'expenses' is not distinct from new.data->'expenses' then
      return new;
    end if;
    select coalesce(jsonb_object_agg(e->>'id', e), '{}') into previous
      from jsonb_array_elements(old.data->'expenses') e;
  end if;

  if new.data->'expenses' is null then return new; end if;
  if exists (select 1 from jsonb_array_elements(new.data->'expenses') e
             group by e->>'id' having count(*) > 1) then
    raise exception 'Duplicate bill ID.';
  end if;

  for item in select value from jsonb_array_elements(new.data->'expenses') loop
    original := previous->(item->>'id');
    if original is null then
      item := item - 'createdBy';
      if caller is not null then
        item := item || jsonb_build_object('createdBy', caller);
      end if;
    elsif item is distinct from original then
      -- Older clients normalize absent split modes to equal on unrelated saves.
      if jsonb_strip_nulls(jsonb_build_object('splitMode','equal') || original)
         = jsonb_strip_nulls(jsonb_build_object('splitMode','equal') || item) then
        item := original;
      elsif caller is null or original->>'createdBy' is distinct from caller::text
         or item->'createdBy' is distinct from original->'createdBy' then
        raise exception 'Only the person who added this bill can edit it.' using errcode = '42501';
      end if;
    end if;
    stamped := stamped || jsonb_build_array(item);
  end loop;
  new.data := jsonb_set(new.data, '{expenses}', stamped);
  return new;
end;
$$;

revoke all on function public.protect_bill_creators() from public, anon, authenticated;
drop trigger if exists protect_bill_creators on public.bill_groups;
create trigger protect_bill_creators before insert or update of data on public.bill_groups
  for each row execute function public.protect_bill_creators();

-- Both operations validate the same payer, roster, amounts and splits.
create or replace function public.write_group_bill(
  group_id uuid, bill jsonb, expected_currency text, original_bill jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  grp public.bill_groups%rowtype;
  position_index integer;
  existing jsonb;
  expenses jsonb;
  roster jsonb;
  participants jsonb := bill->'splitBetween';
  weights jsonb := bill->'splitValues';
  mode text := bill->>'splitMode';
  participant text;
  total numeric := 0;
begin
  select * into grp from public.bill_groups g
  where g.id = group_id and caller is not null
    and (g.user_id = caller or caller = any(g.shared_with))
  for update;
  if not found then
    raise exception 'Group unavailable or access revoked.' using errcode = '42501';
  end if;
  if grp.currency is distinct from expected_currency then
    raise exception 'The group currency changed. Reload the group before saving this bill.';
  end if;

  roster := grp.data->'members';
  if jsonb_typeof(bill) is distinct from 'object'
    or jsonb_typeof(bill->'id') is distinct from 'string' or nullif(bill->>'id','') is null
    or jsonb_typeof(bill->'description') is distinct from 'string'
    or nullif(trim(bill->>'description'),'') is null
    or jsonb_typeof(bill->'date') is distinct from 'string'
    or (bill->>'date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(bill->'amount') is distinct from 'number'
    or (bill->>'amount')::float8 <= 0
    or jsonb_typeof(bill->'paidBy') is distinct from 'string'
    or jsonb_typeof(roster) is distinct from 'array'
    or not (roster @> jsonb_build_array(jsonb_build_object('id', bill->>'paidBy')))
    or jsonb_typeof(participants) is distinct from 'array'
    or mode is null or mode not in ('equal','shares','percentages')
  then
    raise exception 'Invalid bill or payer. Check the current group members.';
  end if;
  if jsonb_array_length(participants) = 0
    or jsonb_array_length(participants) <> (select count(distinct value) from jsonb_array_elements_text(participants))
    or exists (select 1 from jsonb_array_elements(participants) where jsonb_typeof(value) <> 'string')
  then
    raise exception 'Select distinct group members for the split.';
  end if;

  for participant in select value from jsonb_array_elements_text(participants) loop
    if not (roster @> jsonb_build_array(jsonb_build_object('id', participant))) then
      raise exception 'A split participant is no longer in this group.';
    end if;
    if mode <> 'equal' then
      if jsonb_typeof(weights) is distinct from 'object'
        or jsonb_typeof(weights->participant) is distinct from 'number'
        or (weights->>participant)::float8 <= 0 then
        raise exception 'Each split value must be positive.';
      end if;
      total := total + (weights->>participant)::numeric;
    end if;
  end loop;
  if mode = 'percentages' and abs(total - 100) > 0.01 then
    raise exception 'Percentages must total 100.';
  end if;
  if mode = 'equal' then
    bill := bill - 'splitValues';
  elsif exists (select 1 from jsonb_object_keys(weights) k where not (participants ? k)) then
    raise exception 'Unexpected split values.';
  end if;
  if bill - array['id','description','date','amount','paidBy','splitBetween','splitMode','splitValues']::text[] <> '{}'::jsonb then
    raise exception 'Unexpected bill fields.';
  end if;

  expenses := coalesce(grp.data->'expenses', '[]'::jsonb);
  select value, ordinality - 1 into existing, position_index
    from jsonb_array_elements(expenses) with ordinality
    where value->>'id' = bill->>'id';

  if original_bill is null then
    if existing is not null then raise exception 'This bill already exists.'; end if;
    expenses := jsonb_build_array(bill) || expenses;
  else
    if existing is null or existing->>'createdBy' is distinct from caller::text then
      raise exception 'Only the person who added this bill can edit it.' using errcode = '42501';
    end if;
    if original_bill is distinct from existing then
      raise exception 'This bill changed. Reload the group and review it before editing.';
    end if;
    expenses := jsonb_set(expenses, array[position_index::text],
      (existing - 'splitValues') || bill);
  end if;

  update public.bill_groups g
    set data = jsonb_set(g.data, '{expenses}', expenses),
        updated_at = greatest(clock_timestamp(), g.updated_at + interval '1 microsecond')
    where g.id = group_id
    returning * into grp;
  return to_jsonb(grp);
end;
$$;

-- Preserve the API used by clients that only add bills.
create or replace function public.add_group_bill(
  group_id uuid, bill jsonb, expected_currency text
) returns jsonb
language sql security definer set search_path = ''
as $$
  select public.write_group_bill(group_id, bill, expected_currency, null);
$$;

revoke all on function public.write_group_bill(uuid,jsonb,text,jsonb) from public, anon;
grant execute on function public.write_group_bill(uuid,jsonb,text,jsonb) to authenticated;
revoke all on function public.add_group_bill(uuid,jsonb,text) from public, anon;
grant execute on function public.add_group_bill(uuid,jsonb,text) to authenticated;
