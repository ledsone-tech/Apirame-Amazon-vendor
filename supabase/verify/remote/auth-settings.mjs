import { readFileSync } from "node:fs";
const keys = JSON.parse(readFileSync(process.argv[2], "utf8"));
const ANON = keys.find((k) => k.name === "anon").api_key;
const r = await fetch("https://zwkayaywrbcuyqeudtoa.supabase.co/auth/v1/settings",
  { headers: { apikey: ANON } });
const j = await r.json();
console.log("GET /auth/v1/settings (HTTP " + r.status + ")");
console.log("  disable_signup        :", j.disable_signup);
console.log("  mailer_autoconfirm    :", j.mailer_autoconfirm);
console.log("  external email enabled:", j.external?.email);
console.log("  external providers on :",
  Object.entries(j.external || {}).filter(([, v]) => v).map(([k]) => k).join(", ") || "(none)");
console.log("\n>>> public self-registration is " +
  (j.disable_signup === true ? "DISABLED" : "ENABLED — anyone with the anon key can create an account"));
