# Remote security probes

These run against the **real linked Supabase project** over HTTPS, the way a browser
would. They are the counterpart to `supabase/verify/run.sh`, which proves the schema
on a throwaway local cluster and cannot see anything platform-specific.

They are not part of `npm test`: they need network, a linked project and live keys,
and a test suite that silently depends on those is a test suite that lies when they
are absent.

## Why they exist

`supabase/verify/run.sh` passed every migration while a genuine RLS bypass sat in
`mapping_resolved` — a view with no `security_invoker` reads its base tables as the
view's OWNER, for whom row level security does not apply. That defect needs PostgREST
and Supabase's default grants to be reachable, so a plain PostgreSQL cluster cannot
show it. Migration `0004` fixes it; `authz-probe.mjs` is what proves the fix from
outside.

A catalogue query is also not enough on its own. `information_schema.role_table_grants`
came back **empty** for `anon` on this project, which reads as "anon can touch
nothing" — while the raw `pg_class.relacl` showed `anon=arwdDxtm`, every privilege on
every table. `information_schema` only shows grants the querying role is entitled to
see. The HTTP probes do not have that blind spot: they ask the server the same
question an attacker would.

## Keys

No key is stored here. Each script reads them at run time from:

```bash
npx supabase projects api-keys --project-ref <ref> -o json > keys.json
```

Write `keys.json` to a scratch directory **outside the repository**. It contains the
`service_role` key, which bypasses RLS entirely.

## Running them

```bash
# 1. keys, into a scratch path outside the repo
npx supabase projects api-keys --project-ref <ref> -o json > "$SCRATCH/keys.json"

# 2. is public self-registration open? read-only, no account created
node supabase/verify/remote/auth-settings.mjs "$SCRATCH/keys.json"

# 3. seed three QA staff accounts and one PO batch  [WRITES - dev project only]
node supabase/verify/remote/seed-test-users.mjs "$SCRATCH/keys.json" "$SCRATCH/qa-users.json"

# 4. the authorisation probe
node supabase/verify/remote/authz-probe.mjs "$SCRATCH/keys.json" "$SCRATCH/qa-users.json"
```

Step 3 **writes to the database**. Run it only against a development project. Step 4
depends on it: with no rows present every policy returns zero rows and every probe
passes for the wrong reason — an empty database cannot demonstrate that RLS hides
anything.

## What step 4 asserts

- the seeded rows really are there, read with `service_role`, which bypasses RLS;
- the **anon** key reads 0 rows from every table, with data present;
- `mapping_resolved` refuses the anon key outright (HTTP 401) — the `0004` fix;
- a Supabase account with **no `app_user` row** signs in successfully and still reads
  0 rows: signing up is not joining, which is the no-self-registration rule expressed
  where it cannot be bypassed;
- each of `admin` / `operator` / `viewer` reads the batch and the decisions;
- only `admin` reads `audit_event`;
- **no role** can write a business table directly, because every write belongs to a
  server function holding the service-role key;
- no role can edit an imported `po_line`;
- each role may write its **own** `user_setting` row and no one else's.

## One trap worth knowing

PostgREST answers `204 No Content` to a `PATCH` both when it updated rows and when it
matched none. An assertion on the status code alone therefore proves nothing: the
first version of this probe reported three failures that were actually RLS working
correctly. The probe now sends `Prefer: return=representation`, asserts the returned
array is **empty**, and re-reads the value with `service_role` to confirm it is
unchanged.

## QA accounts these create

`qa+admin@`, `qa+operator@`, `qa+viewer@` and `qa+outsider@` at
`ledsone-dev.invalid` — a reserved TLD that can never receive mail. They are created
through the Auth **admin** API, which skips email validation; the public `/signup`
endpoint rejects that domain, so a signup attempt against it returns
`email_address_invalid` and is **not** evidence that signup is disabled. Use
`auth-settings.mjs` for that question instead — it reads `disable_signup` directly.

**Remove these accounts before the project carries anything real.**
