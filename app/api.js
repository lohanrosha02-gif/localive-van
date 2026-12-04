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
export const passenger = (op, a) =>
  request("/rest/v1/rpc/van_passenger", { body: { op, a } });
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
  return {
    people: list,
    history: await request(
      "/rest/v1/van_trips?select=id,started_at,ended_at,stops&order=started_at.desc&limit=75",
      { access },
    ),
  };
}
