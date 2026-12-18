-- Keep full-row updates owner-only. Members can append one validated bill
-- to the latest group version without replacing history or access settings.
create or replace function public.add_group_bill(
  group_id uuid, bill jsonb, expected_currency text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  grp public.bill_groups%rowtype;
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
    raise exception 'The group currency changed. Reload the group before adding a bill.';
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
  if grp.data->'expenses' @> jsonb_build_array(jsonb_build_object('id', bill->>'id')) then
    raise exception 'This bill already exists.';
  end if;

  update public.bill_groups g
    set data = jsonb_set(g.data, '{expenses}', jsonb_build_array(bill) || coalesce(g.data->'expenses','[]'::jsonb)),
        updated_at = greatest(clock_timestamp(), g.updated_at + interval '1 microsecond')
    where g.id = group_id
    returning * into grp;
  return to_jsonb(grp);
end;
$$;

revoke all on function public.add_group_bill(uuid,jsonb,text) from public, anon;
grant execute on function public.add_group_bill(uuid,jsonb,text) to authenticated;
