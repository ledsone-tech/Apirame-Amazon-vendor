/**
 * Seeds three TEST staff accounts and one small PO batch into the DEV project,
 * so the RLS probes test something rather than an empty database.
 *
 * Everything created is prefixed so it can be identified and removed:
 *   emails  qa+<role>@ledsone-dev.invalid   (.invalid can never receive mail)
 *   PO      QA-PROBE-PO
 */
import { readFileSync } from "node:fs";
const keys = JSON.parse(readFileSync(process.argv[2], "utf8"));
const SERVICE = keys.find((k) => k.name === "service_role").api_key;
const BASE = "https://zwkayaywrbcuyqeudtoa.supabase.co";
const H = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "content-type": "application/json" };

const PASSWORD = "qa-" + Math.random().toString(36).slice(2) + "-Aa1!";
const ROLES = ["admin", "operator", "viewer"];
const created = {};

for (const role of ROLES) {
  const email = `qa+${role}@ledsone-dev.invalid`;
  // Auth admin API. email_confirm so no mail is sent and the account is usable.
  let r = await fetch(`${BASE}/auth/v1/admin/users`, {
    method: "POST", headers: H,
    body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }),
  });
  let b = await r.json();
  let id = b.id;
  if (!id) {
    // Already there from an earlier run: find it rather than failing.
    const list = await fetch(`${BASE}/auth/v1/admin/users?per_page=200`, { headers: H });
    const lb = await list.json();
    const found = (lb.users || []).find((u) => u.email === email);
    if (!found) { console.log(`FAILED to create ${email}:`, JSON.stringify(b).slice(0, 200)); continue; }
    id = found.id;
    await fetch(`${BASE}/auth/v1/admin/users/${id}`, {
      method: "PUT", headers: H, body: JSON.stringify({ password: PASSWORD, email_confirm: true }),
    });
  }
  created[role] = { id, email };

  // The app_user row is the membership record. Without it the account is
  // authenticated but NOT authorised - the no-self-registration rule.
  const up = await fetch(`${BASE}/rest/v1/app_user?on_conflict=id`, {
    method: "POST",
    headers: { ...H, Prefer: "resolution=merge-duplicates,return=representation" },
    body: JSON.stringify({ id, email, display_name: `QA ${role}`, role, is_active: true }),
  });
  console.log(`${role.padEnd(9)} auth user ${id}  app_user HTTP ${up.status}`);
}

// One batch + two lines + decisions, so a policy has something to hide.
const admin = created.admin;
const batch = await fetch(`${BASE}/rest/v1/po_batch`, {
  method: "POST", headers: { ...H, Prefer: "return=representation" },
  body: JSON.stringify({
    market: "UK", po_type: "Weekly", source_filename: "QA-PROBE-PO.csv",
    source_sha256: "c".repeat(64), header: ["PO", "ASIN"], line_count: 2,
    uploaded_by: admin.id,
  }),
});
const batchBody = await batch.json();
const batchId = Array.isArray(batchBody) ? batchBody[0]?.id : null;
console.log(`po_batch HTTP ${batch.status} id=${batchId}`);

if (batchId) {
  const lines = await fetch(`${BASE}/rest/v1/po_line`, {
    method: "POST", headers: { ...H, Prefer: "return=representation" },
    body: JSON.stringify([1, 2].map((n) => ({
      batch_id: batchId, row_ordinal: n, raw: { PO: "QA-PROBE-PO" },
      po: "QA-PROBE-PO", asin: `B0QA00000${n}`, amazon_fc: "BHX4 - Coventry",
      fc_code: "BHX4", external_id: `500000000000${n}`, expected_qty: 10 * n,
      unit_cost: 1.5, currency_code: "GBP",
    }))),
  });
  const lb = await lines.json();
  console.log(`po_line HTTP ${lines.status} count=${Array.isArray(lb) ? lb.length : 0}`);

  if (Array.isArray(lb) && lb[0]) {
    const d = await fetch(`${BASE}/rest/v1/line_decision`, {
      method: "POST", headers: { ...H, Prefer: "return=representation" },
      body: JSON.stringify({ po_line_id: lb[0].id, send_qty: 7, updated_by: admin.id }),
    });
    console.log(`line_decision HTTP ${d.status}`);
    const f = await fetch(`${BASE}/rest/v1/fc_decision`, {
      method: "POST", headers: { ...H, Prefer: "return=representation" },
      body: JSON.stringify({ batch_id: batchId, fc_code: "BHX4", decision: "keep", updated_by: admin.id }),
    });
    console.log(`fc_decision HTTP ${f.status}`);
  }
}

// Password is needed by the next probe. Written to the scratchpad, not printed.
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[3], JSON.stringify({ password: PASSWORD, users: created }, null, 2));
console.log("\ncredentials for the probe written to the scratchpad (not printed)");
