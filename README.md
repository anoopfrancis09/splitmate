# SplitMate - React Bill Splitter

A simple Splitwise-style bill splitting app built with React, TypeScript, Vite and Supabase.

## Features

- User registration and login using Supabase Auth sessions
- Username + password UI, backed by Supabase email/password auth under the hood
- Share bill sets with registered users from a dropdown
- Add and remove group members
- Add expenses in AUD by default, with a currency selector for future scaling
- Choose who paid for each bill
- Split expenses using equal split, custom shares, or custom percentages
- Preview each member's share before adding the expense
- Show consolidated balances
- Toggle simplified debt settlement to reduce the number of repayments
- Mark settlement rows as paid with the **Settled** button
- Save settled payment records to the selected Supabase bill set
- Recalculate balances and settlement summaries after payments are settled
- View settled payment history and expense history
- Save multiple bill sets in Supabase
- Select any saved bill set from the list and load its members, expenses, balances, and settlements
- Supabase is the only persistence layer; no bill data is saved in browser localStorage

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Supabase setup

This app stores each bill set as a separate row in `public.bill_groups`. The full bill splitter state for that bill set is stored in the `data jsonb` column.

The owner and linked accounts in `shared_with` can view the group and add bills. Only the account that entered a bill can edit it. Only the group owner can delete bills, manage members, change settings, record settlements or delete the group. Guest names do not grant access.

Under **Expenses**, select the pencil beside a bill you entered. Change the description, amount, date, payer or split, then select **Save changes**. The creator stays the same when the payer changes. Bills saved before the creator migration have no recorded author and remain read-only for editing.

### Sharing a bill set

- Click **New group**, name the group and select registered users from the dropdown or add guests by name. **Create group** saves the group with you as the first member and no previous expenses.
- Open a group to automatically select all its members for the next split. **Manage members** opens the saved roster. **Save changes** saves membership and current bill changes. **Cancel** discards roster edits.
- **Unlink** removes account access while keeping the person in past expenses. Select a matching account to link a guest without losing history.
- Home lists only groups you own or belong to. Each group opens at `#/groups/<group-id>`. Use **All groups** to return home. Adding or deleting a bill saves the group automatically. Members can refresh the open group with **Refresh group** or by returning to the tab.
- **Save private copy** copies the current owner's bill data without account links. Guest names alone never grant access.

### 1. Create a Supabase project

Create a free Supabase project and copy:

- Project URL
- anon/public key

### 2. Enable email/password auth

In Supabase:

```txt
Authentication > Providers > Email
```

Enable the Email provider.

Because this app uses username-style login by converting usernames into internal emails like `anoop@splitmate.local`, you should disable email confirmation for this simple personal app:

```txt
Authentication > Providers > Email > Confirm email = Off
```

If you keep email confirmation enabled, newly registered users may not be able to login because `@splitmate.local` is not a real inbox.

### 3. Create/update tables and RLS policies

Open the Supabase SQL Editor and run the following files in order. Skip the initial migration if you already installed the original SplitMate Auth schema.

1. [Initial migration](supabase/migrations/20261218002312_initial_splitmate.sql)
2. [Group sharing migration](supabase/migrations/20261218010000_share_bill_groups.sql)
3. [Account directory migration](supabase/migrations/20261218020000_account_directory.sql)
4. [Member bill migration](supabase/migrations/20261218030000_group_member_bills.sql)
5. [Bill creator migration](supabase/migrations/20261218040000_bill_creators.sql)
6. [Require an active profile](supabase/migrations/20261218050000_require_profile.sql)

Apply the migrations before deploying the updated app. If you manage migrations through the Supabase CLI, run `supabase db push` from the project root with the intended project linked. Choose one method.

The migration creates `public.profiles` for usernames and `public.bill_groups` for saved bill sets. Each save writes members, expenses, splits, settled payments, and settings together in `bill_groups.data`. The app calculates balances and suggested repayments when it loads the bill set.

Profiles remain private. Signed-in users can list other registered SplitMate usernames. The app resolves the selected username to an account ID when adding a member. Existing groups start private.

Existing rows created before the auth version may have `user_id = null`. They will not be visible to any user after RLS is enabled unless you assign them to a real Supabase Auth user ID.

### 4. Require a profile for login

After applying migration 6, enable **Authentication → Hooks → Custom Access Token** in Supabase. Choose the Postgres function `public.splitmate_access_token_hook`. If you already use a custom access token hook, merge the profile check into that function to preserve its existing claims. See the [Supabase hook guide](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook).

New SplitMate accounts get a profile automatically at signup. Deploy the updated app with this migration because older builds try to write profiles from the browser. Missing profiles are intentionally left missing.

Removing a row from `public.profiles` disables that account's access to SplitMate group data, even with an existing token. The hook also rejects new tokens for `@splitmate.local` accounts without profiles. Other members retain access to shared groups. Restoring the same profile ID and username as an administrator restores access.

**Avoid deleting an Auth user to suspend access.** The foreign key on `bill_groups.user_id` cascades deletion to all groups the user owns.

### 5. Add environment variables

Copy `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

Fill in:

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
```

Restart the dev server after changing env variables.

You do not need `VITE_SUPABASE_GROUP_ID`; the app now loads bill sets for the logged-in user.

## Vercel deployment

Use these settings when importing the GitHub repo into Vercel:

```txt
Framework Preset: Vite
Build Command: npm run build
Output Directory: dist
Install Command: npm install
```

Add the same environment variables in Vercel:

```txt
Project > Settings > Environment Variables
```

Required variables:

```env
VITE_SUPABASE_URL
VITE_SUPABASE_ANON_KEY
```

Redeploy after adding/changing env variables.

## Important security note

This version uses Supabase Auth and RLS. Do not expose the Supabase `service_role` key in the frontend or in Vercel variables for this Vite app. Only use the anon/public key.
