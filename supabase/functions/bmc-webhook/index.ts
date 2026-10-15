// bmc-webhook: unlocks API access when someone buys the API Extra on
// buymeacoffee.com/skrunkle.
//
// BMC posts every event here, signed. This checks the signature, then hands
// extra purchases (and their refunds) to public.bmc_record() (part35), which
// matches the friend code the buyer typed and unlocks that account. Purchases
// it can't match wait in the admin panel's API access tab.
//
// Setup:
//   1. Deploy with JWT verification OFF (BMC doesn't send a Supabase login):
//        supabase functions deploy bmc-webhook --no-verify-jwt
//      or paste it in the dashboard and untick "Enforce JWT verification".
//   2. On BMC: Settings > Webhooks, add
//        https://<project>.supabase.co/functions/v1/bmc-webhook
//      with the extra_purchase.created, .updated and .refunded events.
//   3. Copy the webhook's signing secret into the function's secrets as
//      BMC_WEBHOOK_SECRET (Edge Functions > Secrets).
//   4. Optional: BMC_EXTRA_IDS = the API Extra's id (comma separated if more
//      than one). Without it, any Extra with "API" in its title counts.
//   5. "Send Test" on BMC: it shows up in the admin panel as a test purchase
//      and never unlocks anything.

const enc = new TextEncoder();

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant time, so the response time says nothing about how close a guess was. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signatureOk(secret: string, body: string, header: string | null): Promise<boolean> {
  if (!secret || !header) return false;
  const given = header.trim().toLowerCase().replace(/^sha256=/, "");
  return sameText(await hmacHex(secret, body), given);
}

interface Extra { id?: number; title?: string }

/** Is any extra in this purchase the API one? */
export function qualifies(extras: Extra[] | undefined, idList: string | undefined): boolean {
  const list = extras ?? [];
  const ids = (idList ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (ids.length) return list.some((e) => ids.includes(String(e.id)));
  return list.some((e) => /\bapi\b/i.test(e.title ?? ""));
}

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export interface Env { secret: string; extraIds?: string; record: (event: unknown, qualifies: boolean) => Promise<unknown> }

export async function handle(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return reply(405, { error: "POST only" });
  const body = await req.text();
  const header = req.headers.get("x-signature-sha256") ?? req.headers.get("x-bmc-signature");
  if (!(await signatureOk(env.secret, body, header))) return reply(401, { error: "bad signature" });

  let event: { type?: string; data?: { extras?: Extra[] } };
  try { event = JSON.parse(body); } catch { return reply(400, { error: "not JSON" }); }

  // Donations, memberships and the rest: nothing to do, but say thanks so
  // BMC doesn't retry them or count them as failures.
  if (!String(event.type ?? "").startsWith("extra_purchase.")) return reply(200, { ignored: event.type ?? null });

  // A failure here is a 500 so BMC tries again later (it retries 4 times).
  const result = await env.record(event, qualifies(event.data?.extras, env.extraIds));
  return reply(200, result);
}

declare const Deno: any;
if (typeof Deno !== "undefined" && Deno.serve) {
  const url = String(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const env: Env = {
    secret: Deno.env.get("BMC_WEBHOOK_SECRET") ?? "",
    extraIds: Deno.env.get("BMC_EXTRA_IDS") ?? undefined,
    async record(event, q) {
      const r = await fetch(url + "/rest/v1/rpc/bmc_record", {
        method: "POST",
        headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ p_event: event, p_qualifies: q }),
      });
      if (!r.ok) throw new Error(`bmc_record ${r.status}: ${await r.text()}`);
      return r.json();
    },
  };
  if (!env.secret) console.error("BMC_WEBHOOK_SECRET isn't set: every request will be refused.");
  Deno.serve((req: Request) =>
    handle(req, env).catch((e) => {
      console.error(e);
      return reply(500, { error: "server" });
    }),
  );
}
