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
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return reply({ message: "Método inválido." }, 405);
  try {
    const { action, access, trip } = await req.json();
    if (action === "key") {
      await rpc("van_passenger", "view", access, publicKey);
      return reply({ key: (await keys()).publicKey });
    }
    if (action === "route") {
      const host = Deno.env.get("OSRM_BASE_URL");
      if (!host)
        return reply(
          {
            message:
              "O ponto está fora da malha local ou sem ligação por via acessível. Confira o embarque. Para outras regiões, configure o OSRM da operadora.",
          },
          422,
        );
      const endpoint = new URL(host);
      if (
        endpoint.protocol !== "https:" ||
        ["router.project-osrm.org", "routing.openstreetmap.de"].includes(
          endpoint.hostname,
        )
      )
        return reply(
          {
            message:
              "Configure um servidor de rotas autorizado pela operadora.",
          },
          422,
        );
      const auth = req.headers.get("Authorization");
      if (!auth) return reply({ message: "Entre como motorista." }, 401);
      const ctx = await rpc(
        "van_driver",
        "route_context",
        { trip },
        publicKey,
        auth,
      );
      if (!ctx.stops.length)
        return reply({ message: "Paradas concluídas." }, 409);
      const coords = [ctx.origin, ...ctx.stops]
        .map((p: number[]) => p.join(","))
        .join(";");
      const routeURL =
        host.replace(/\/$/, "") +
        "/route/v1/driving/" +
        coords +
        "?steps=true&overview=false&geometries=geojson";
      const res = await fetch(routeURL, { signal: AbortSignal.timeout(10000) });
      if (!res.ok)
        return reply(
          { message: "O servidor de rotas da operadora está indisponível." },
          503,
        );
      const data = await res.json();
      const route = data.routes?.[0];
      if (data.code !== "Ok" || !route?.legs?.length)
        return reply(
          { message: "Não há ligação pelas ruas entre os pontos." },
          422,
        );
      const legs = route.legs.map(
        (
          leg: {
            distance: number;
            duration: number;
            steps: { geometry: { coordinates: number[][] } }[];
          },
          i: number,
        ) => ({
          distance: leg.distance,
          duration: leg.duration,
          ...(i === 0
            ? {
                coordinates: leg.steps.flatMap((s, j) =>
                  j ? s.geometry.coordinates.slice(1) : s.geometry.coordinates,
                ),
              }
            : {}),
        }),
      );
      return reply({ legs, next: ctx.next });
    }
    if (action !== "dispatch")
      return reply({ message: "Operação inválida." }, 400);
    const auth = req.headers.get("Authorization");
    if (!auth) return reply({ message: "Entre como motorista." }, 401);
    await rpc("van_driver", "dispatch", { trip }, publicKey, auth);
    const job = await worker("claim", { trip });
    if (!job) return reply({ sent: 0 });
    let status = "retry";
    try {
      if (!trusted(job.subscription.endpoint)) status = "gone";
      else {
        const pair = await keys();
        await webpush.sendNotification(
          job.subscription,
          JSON.stringify({
            trip: job.trip,
            passenger: job.passenger,
            at: job.at,
          }),
          {
            TTL: 45,
            urgency: "high",
            timeout: 6000,
            vapidDetails: {
              subject: "https://github.com/lohanrosha02-gif/localive-van",
              ...pair,
            },
          },
        );
        status = "sent";
      }
    } catch (e) {
      if ([404, 410].includes((e as { statusCode: number }).statusCode))
        status = "gone";
    }
    await worker("ack", {
      trip,
      passenger: job.passenger,
      claim: job.claim,
      status,
      endpoint: job.subscription.endpoint,
    });
    return reply({ sent: status === "sent" ? 1 : 0 });
  } catch (e) {
    return reply(
      {
        message:
          e instanceof Error
            ? e.message
            : "Não foi possível processar o aviso.",
      },
      400,
    );
  }
});
