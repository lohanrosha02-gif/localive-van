import { DB, PUBLIC_KEY } from "../app/config.js";
async function probe(path, body) {
  const r = await fetch(DB + path, {
    method: "POST",
    headers: { apikey: PUBLIC_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, code: data.code, message: data.message };
}
let missing = false;
try {
  const r = await probe("/rest/v1/rpc/van_passenger", {
    op: "choices", a: { van: "00000000-0000-0000-0000-000000000000" },
  });
  // No real trip or passenger is requested. Rejection of the fake invitation is expected.
  const ready = r.status === 400 && /Convite inválido|viagem encerrada/i.test(r.message || "");
  console.log("Banco v6:", ready ? "RPC responde e rejeita convite inválido" : "não confirmado (HTTP " + r.status + ", " + (r.code || "sem código") + ")");
  missing ||= !ready;
} catch {
  console.log("Banco v6: conexão indisponível");
  missing = true;
}
try {
  const r = await probe("/functions/v1/van-service", { action: "__health_probe__" });
  const ready = r.status === 400 && r.message === "Operação inválida.";
  console.log("Edge Function van-service:", ready ? "responde corretamente" : "não confirmada (HTTP " + r.status + ")");
  missing ||= !ready;
} catch {
  console.log("Edge Function: conexão indisponível");
  missing = true;
}
if (missing) process.exitCode = 1;
