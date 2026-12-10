// The gateway accepts guests. Each operation below authenticates the driver or the individual invitation.
import webpush from "npm:web-push@3.6.7";

const base = Deno.env.get("SUPABASE_URL")!;
const publicKey =
  Deno.env.get("SUPABASE_ANON_KEY") ||
  (Object.values(
    JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}"),
  )[0] as string);
const serviceKey =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  (Object.values(
    JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"),
  )[0] as string);
const cors = {
  "Access-Control-Allow-Origin": "https://lohanrosha02-gif.github.io",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
async function rpc(
  name: string,
  op: string,
  a: unknown,
  key: string,
  bearer?: string | null,
) {
  const headers: Record<string, string> = {
    apikey: key,
    "Content-Type": "application/json",
  };
  if (bearer) headers.Authorization = bearer;
  else if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key;
  const r = await fetch(base + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers,
    body: JSON.stringify({ op, a }),
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok)
    throw new Error(
      name === "van_push_worker"
        ? "O serviço de avisos está indisponível."
        : "Acesso à viagem recusado.",
    );
  return r.json();
}
const worker = (op: string, a: unknown = {}) =>
  rpc("van_push_worker", op, a, serviceKey);
async function keys() {
  return (
    (await worker("keys")) ||
    (await worker("keys", { new: webpush.generateVAPIDKeys() }))
  );
}
function trusted(endpoint: string) {
  const u = new URL(endpoint);
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    !u.search &&
    !u.hash &&
    (u.hostname === "fcm.googleapis.com" ||
      /(^|\.)(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/.test(
        u.hostname,
      ))
  );
}
// Isolated diagnostic, with no trip, GPS or arrival record changes.
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return reply({ message: "Método inválido." }, 405);
  try {
    const a = await req.json();
    if (!a || typeof a.endpoint !== "string" || a.endpoint.length > 2048)
      return reply({ message: "Ative as notificações neste aparelho." }, 400);
    const reserved = await rpc("van_push_test", "reserve", { endpoint: a.endpoint, ticket: a.ticket, access: a.access }, serviceKey);
    if (!reserved) return reply({ message: "Teste indisponível: confirme a ativação ou aguarde um minuto entre testes." }, 429);
    EdgeRuntime.waitUntil((async () => {
      try {
        await new Promise(resolve => setTimeout(resolve, 5100));
        const job = await rpc("van_push_test", "claim", reserved, serviceKey);
        if (!job || !trusted(job.subscription.endpoint)) return;
        const pair = await keys();
        await webpush.sendNotification(job.subscription, JSON.stringify({
          type: "test", test: reserved.token, passenger: job.passenger, at: new Date().toISOString()
        }), {
          TTL: 45, urgency: "high", timeout: 6000,
          vapidDetails: { subject: "https://github.com/lohanrosha02-gif/localive-van", ...pair }
        });
        console.info("Push diagnostic accepted by provider");
      } catch {
        console.warn("Push diagnostic could not be delivered");
      }
    })());
    return reply({ scheduled: true, delay: 5 });
  } catch {
    return reply({ message: "Não foi possível agendar o teste. Confira seu acesso e tente novamente." }, 400);
  }
});
