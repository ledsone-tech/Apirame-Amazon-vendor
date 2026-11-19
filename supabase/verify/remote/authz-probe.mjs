/**
 * Authorisation against the REAL Supabase project, with real JWTs.
 * Data now exists, so a 0-row answer means a policy hid it.
 */
import { readFileSync } from "node:fs";
const keys = JSON.parse(readFileSync(process.argv[2], "utf8"));
const qa = JSON.parse(readFileSync(process.argv[3], "utf8"));
const ANON = keys.find((k) => k.name === "anon").api_key;
const SERVICE = keys.find((k) => k.name === "service_role").api_key;
const BASE = "https://zwkayaywrbcuyqeudtoa.supabase.co";

let pass = 0, fail = 0;
const t = (name, ok, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok ? "" : "  <-- " + detail}`);
  ok ? pass++ : fail++;
};

async function signIn(email, password) {
  const r = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const b = await r.json();
  return b.access_token || null;
}

const as = (tok) => ({ apikey: ANON, Authorization: `Bearer ${tok}`, "content-type": "application/json" });

async function rows(tok, path) {
  const r = await fetch(`${BASE}/rest/v1/${path}`, { headers: as(tok) });
  const body = await r.text();
  let n = null;
  try { const j = JSON.parse(body); if (Array.isArray(j)) n = j.length; } catch {}
  return { status: r.status, n, body };
}

// --- baseline: the data really is there (service_role bypasses RLS) ----------
console.log("\n0. the seeded data exists (service_role, bypasses RLS)");
{
  const r = await fetch(`${BASE}/rest/v1/po_batch?select=id,po_type&limit=5`,
    { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
  const j = await r.json();
  t("po_batch has rows", Array.isArray(j) && j.length > 0, JSON.stringify(j).slice(0, 120));
  const l = await fetch(`${BASE}/rest/v1/po_line?select=id&limit=5`,
    { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
  const lj = await l.json();
  t("po_line has rows", Array.isArray(lj) && lj.length > 0);
}

// --- anon, now that data exists ---------------------------------------------
console.log("\n1. anon key sees nothing, with data present");
for (const tbl of ["po_batch", "po_line", "line_decision", "app_user", "audit_event"]) {
  const r = await fetch(`${BASE}/rest/v1/${tbl}?select=*&limit=5`,
    { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } });
  const body = await r.text();
  let n = -1;
  try { const j = JSON.parse(body); if (Array.isArray(j)) n = j.length; } catch {}
  t(`anon reads 0 rows from ${tbl}`, n === 0 || r.status >= 400, `HTTP ${r.status} ${body.slice(0, 100)}`);
}
{
  const r = await fetch(`${BASE}/rest/v1/mapping_resolved?select=*&limit=1`,
    { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } });
  t("anon cannot reach mapping_resolved at all", r.status === 401 || r.status === 403, `HTTP ${r.status}`);
}

// --- an authenticated user who is NOT approved staff ------------------------
console.log("\n2. authenticated but not approved staff (no app_user row)");
{
  const email = "qa+outsider@ledsone-dev.invalid";
  const H = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "content-type": "application/json" };
  await fetch(`${BASE}/auth/v1/admin/users`, {
    method: "POST", headers: H,
    body: JSON.stringify({ email, password: qa.password, email_confirm: true }),
  });
  const tok = await signIn(email, qa.password);
  t("the outsider CAN sign in to Supabase Auth", !!tok);
  if (tok) {
    for (const tbl of ["po_batch", "po_line", "line_decision", "app_user"]) {
      const r = await rows(tok, `${tbl}?select=*&limit=5`);
      t(`outsider reads 0 rows from ${tbl}`, r.n === 0, `HTTP ${r.status} n=${r.n}`);
    }
    // This is the no-self-registration rule: signing up is not joining.
    console.log("    (signing up is therefore NOT joining - the app_user row is membership)");
  }
}

// --- the three approved roles ----------------------------------------------
for (const role of ["admin", "operator", "viewer"]) {
  console.log(`\n3.${role} — approved staff, role = ${role}`);
  const u = qa.users[role];
  const tok = await signIn(u.email, qa.password);
  t("signs in", !!tok);
  if (!tok) continue;

  const b = await rows(tok, "po_batch?select=*&limit=5");
  t("reads the PO batch", b.n > 0, `HTTP ${b.status} n=${b.n}`);

  const d = await rows(tok, "line_decision?select=*&limit=5");
  t("reads operator decisions", d.n > 0, `HTTP ${d.status} n=${d.n}`);

  // audit_event is admin-only by policy.
  const a = await rows(tok, "audit_event?select=*&limit=5");
  if (role === "admin") t("admin reads the audit log", a.n > 0, `HTTP ${a.status} n=${a.n}`);
  else t(`${role} is denied the audit log`, a.n === 0, `HTTP ${a.status} n=${a.n}`);

  // No write policy exists on the business tables: every write must be refused,
  // for every role, because writes go through a server function.
  const w = await fetch(`${BASE}/rest/v1/line_decision`, {
    method: "POST", headers: as(tok),
    body: JSON.stringify({ po_line_id: 1, send_qty: 999, updated_by: u.id }),
  });
  t(`${role} cannot write line_decision directly`, w.status >= 400, `HTTP ${w.status}`);

  // PostgREST answers 204 both when it updated rows and when it matched none,
  // so the status alone proves nothing. `return=representation` makes it list
  // the rows it actually changed: an empty list is the real assertion, and the
  // value is re-read afterwards to be certain.
  const up = await fetch(`${BASE}/rest/v1/po_line?id=eq.1`, {
    method: "PATCH",
    headers: { ...as(tok), Prefer: "return=representation" },
    body: JSON.stringify({ expected_qty: 1 }),
  });
  const upBody = await up.text();
  let changed = null;
  try { const j = JSON.parse(upBody); if (Array.isArray(j)) changed = j.length; } catch {}
  t(`${role} changes no imported PO line`, up.status >= 400 || changed === 0,
    `HTTP ${up.status} changed=${changed} ${upBody.slice(0, 120)}`);

  const after = await fetch(`${BASE}/rest/v1/po_line?id=eq.1&select=expected_qty`,
    { headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` } });
  const ab = await after.json();
  t(`${role}: expected_qty still 10 when re-read as service_role`,
    Array.isArray(ab) && ab[0] && ab[0].expected_qty === 10, JSON.stringify(ab).slice(0, 120));

  // The one permitted client write: the user's OWN settings row.
  const own = await fetch(`${BASE}/rest/v1/user_setting`, {
    method: "POST",
    headers: { ...as(tok), Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({ user_id: u.id, stock_limit: 55 }),
  });
  t(`${role} may write its OWN user_setting`, own.status < 400, `HTTP ${own.status} ${(await own.text()).slice(0,120)}`);

  // ...and nobody else's.
  const other = qa.users[role === "admin" ? "viewer" : "admin"];
  const foreign = await fetch(`${BASE}/rest/v1/user_setting`, {
    method: "POST",
    headers: { ...as(tok), Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({ user_id: other.id, stock_limit: 99 }),
  });
  t(`${role} may NOT write another user's settings`, foreign.status >= 400, `HTTP ${foreign.status}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
