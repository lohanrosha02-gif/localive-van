const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function readId(value) {
  const id = (value || "").trim();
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
  let url;
  try {
    url = new URL(value, site);
  } catch {
    throw Error("Convite de viagem inválido.");
  }
  if (url.origin !== site.origin || url.pathname !== site.pathname)
    throw Error("Use o convite deste site enviado pelo motorista.");
  const params = new URLSearchParams(url.hash.slice(1));
  const van = readId(params.get("van"));
  if (!van) throw Error("Convite de viagem inválido.");
  return {
    van,
    passenger: readId(params.get("id")),
    code: readId(params.get("pickup")),
  };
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
