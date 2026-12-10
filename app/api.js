import { DB, PUBLIC_KEY } from "./config.js";
const SESSION = "localive.driver.v6";
let auth, renewal;
try {
  auth = JSON.parse(sessionStorage.getItem(SESSION));
} catch {}
export const signed = () => Boolean(auth?.access_token);
function setSession(value) {
  auth = value;
  if (value) sessionStorage.setItem(SESSION, JSON.stringify(value));
  else sessionStorage.removeItem(SESSION);
}
export async function request(
  path,
  { body, access, method, headers: more, signal } = {},
) {
  const headers = { apikey: PUBLIC_KEY, ...more };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (access) headers.Authorization = "Bearer " + access;
  let response;
  try {
    response = await fetch(DB + path, {
      method: method || (body === undefined ? "GET" : "POST"),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: signal || AbortSignal.timeout(12000),
    });
  } catch {
    throw Error(
      "Sem resposta do servidor. Verifique a conexão e tente novamente.",
    );
  }
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {}
  if (!response.ok) {
    const code = data?.code || data?.error_code;
    let msg =
      data?.message ||
      data?.msg ||
      data?.error_description ||
      "Falha de conexão com o serviço.";
    if (code === "PGRST202")
      msg = "A atualização do banco da van ainda precisa ser ativada.";
    if (code === "invalid_credentials" || msg === "Invalid login credentials")
      msg = "E-mail ou senha incorretos.";
    throw Object.assign(Error(msg), { code, status: response.status });
  }
  return data;
}
export async function login(email, password) {
  setSession(
    await request("/auth/v1/token?grant_type=password", {
      body: { email, password },
    }),
  );
}
export async function token() {
  if (!signed()) throw Error("Entre como motorista.");
  if (auth.expires_at * 1000 > Date.now() + 60000) return auth.access_token;
  if (!renewal) {
    renewal = request("/auth/v1/token?grant_type=refresh_token", {
      body: { refresh_token: auth.refresh_token },
    })
      .then((v) => {
        setSession(v);
        return v.access_token;
      })
      .catch((e) => {
        if (e.status === 400 || e.status === 401) setSession(null);
        throw e;
      })
      .finally(() => (renewal = null));
  }
  return renewal;
}
export async function logout() {
  try {
    if (signed())
      await request("/auth/v1/logout?scope=local", {
        method: "POST",
        access: await token(),
      });
  } finally {
    setSession(null);
  }
}
export const driver = async (op, a = {}) =>
  request("/rest/v1/rpc/van_driver", {
    access: await token(),
    body: { op, a },
  });
export const testNotification = (a) => request("/functions/v1/van-push-test", { body: a });
export const notification = (op, a) =>
  request("/rest/v1/rpc/van_notification", { body: { op, a } });
export const passenger = (op, a) =>
  request("/rest/v1/rpc/van_passenger", { body: { op, a } });
export const passengerWithCode = (code) =>
  request("/rest/v1/rpc/van_enter_pickup_code", { body: { input_code: code } });
export const passengerWaiting = (ticket) =>
  request("/rest/v1/rpc/van_wait_pickup_code", { body: { ticket_id: ticket } });
export const passengerCodes = async (trip) =>
  request("/rest/v1/rpc/van_issue_pickup_codes", {
    access: await token(), body: { trip },
  });
export const push = async (action, params, driverOnly = false) =>
  request("/functions/v1/van-service", {
    access: driverOnly ? await token() : null,
    body: { action, ...params },
  });
export async function oldRecords() {
  const access = await token(),
    list = await request(
      "/rest/v1/van_passengers?select=id,name,latitude,longitude,created_at&order=created_at",
      { access },
    );
  let before = "",
    history = [];
  for (;;) {
    const rows = await request(
      "/rest/v1/van_trips?select=id,started_at,ended_at,stops&order=started_at.desc,id.desc&limit=100" +
        before,
      { access },
    );
    history.push(...rows);
    if (rows.length < 100) break;
    const last = rows.at(-1),
      time = encodeURIComponent(last.started_at);
    before =
      "&or=(started_at.lt." +
      time +
      ",and(started_at.eq." +
      time +
      ",id.lt." +
      last.id +
      "))";
  }
  return { people: list, history };
}

export async function closeOlderTrip(id) {
  const access = await token();
  const current = await request(
    "/rest/v1/van_trips?select=id,driver_id,ended_at&id=eq." +
      encodeURIComponent(id),
    { access },
  );
  if (!current.length) throw Error("Viagem indisponível.");
  if (current[0].ended_at) return;
  const end = new Date().toISOString();
  await request(
    "/rest/v1/van_locations?driver_id=eq." +
      encodeURIComponent(current[0].driver_id),
    {
      method: "PATCH",
      access,
      body: {
        active: false,
        share_token: crypto.randomUUID(),
        latitude: null,
        longitude: null,
        speed: null,
        accuracy: null,
        heading: null,
        updated_at: end,
      },
    },
  );
  const saved = await request(
    "/rest/v1/van_trips?id=eq." + encodeURIComponent(id) + "&ended_at=is.null",
    {
      method: "PATCH",
      access,
      headers: { Prefer: "return=representation" },
      body: { ended_at: end },
    },
  );
  if (!saved?.length) {
    const rows = await request(
      "/rest/v1/van_trips?select=ended_at&id=eq." + encodeURIComponent(id),
      { access },
    );
    if (!rows[0]?.ended_at)
      throw Error("O servidor ainda não confirmou o encerramento.");
  }
}

// Only the signed-in driver's own preference is read or changed.
export async function readDestination() {
  const user = await request("/auth/v1/user", {access: await token()});
  return user?.user_metadata?.lobidrive_destination ?? null;
}
export async function saveDestination(value) {
  const user = await request("/auth/v1/user", {
    method: "PUT", access: await token(), body: {data: {lobidrive_destination: value}}
  });
  return user?.user_metadata?.lobidrive_destination ?? null;
}
