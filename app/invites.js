const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const compactId =
  /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/i;

function readId(value) {
  const id = (value || "")
    .trim()
    .replace(/[‐‑–—]/g, "-")
    .replace(compactId, "$1-$2-$3-$4-$5");
  return uuid.test(id) ? id.toLowerCase() : "";
}

export function inviteURL(base, van, passenger, code) {
  const url = new URL(base);
  const params = new URLSearchParams({ van });
  if (passenger && code) {
    params.set("id", passenger);
    params.set("pickup", code);
  }
  url.search = "";
  url.hash = params.toString();
  return url.href;
}

export function parseInvite(value, base) {
  const plain = readId(value);
  if (plain) return { van: plain, passenger: "", code: "" };
  const site = new URL(base);
  const paths = value.trim().match(/https?:\/\/[^\s<>"']+/gi) || [value.trim()];
  const sitePath = site.pathname.replace(/\/$/, "");
  const matching = [];
  for (const path of paths) {
    try {
      const url = new URL(path.replace(/[)\].,;!?]+$/, ""), site);
      if (
        url.origin === site.origin &&
        url.pathname.replace(/\/$/, "") === sitePath
      )
        matching.push(url);
    } catch {}
  }
  if (!matching.length)
    throw Error("Use o convite deste site enviado pelo motorista.");
  const invitations = matching.filter((url) => url.hash);
  if (new Set(invitations.map((url) => url.hash)).size > 1)
    throw Error("Cole apenas um convite de viagem por vez.");
  const url = invitations[0] || matching[0];
  const params = new URLSearchParams(url.hash.slice(1));
  if (["van", "id", "pickup"].some((key) => params.getAll(key).length > 1))
    throw Error("Convite de viagem inválido.");
  const van = readId(params.get("van"));
  if (!van) throw Error("Convite de viagem inválido.");
  const passenger = readId(params.get("id"));
  const code = readId(params.get("pickup"));
  if ((params.has("id") || params.has("pickup")) && (!passenger || !code))
    throw Error(
      "Convite individual incompleto. Peça um novo link ao motorista.",
    );
  return { van, passenger, code };
}

export function passengerAccess(van, passenger, code) {
  const access = {
    van: readId(van),
    passenger: readId(passenger),
    code: readId(code),
  };
  if (!access.van || !access.passenger || !access.code)
    throw Error("Escolha seu nome e confira o código individual.");
  return access;
}
