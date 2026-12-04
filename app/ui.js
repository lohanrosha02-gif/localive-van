export const $ = (id) => document.getElementById(id);
export const el = (tag, text, parent) => {
  const n = document.createElement(tag);
  n.textContent = text ?? "";
  parent?.append(n);
  return n;
};
export const msg = (text) => {
  $("feedback").textContent = text;
};
export const formatDist = (m) =>
  Number.isFinite(m)
    ? m < 1000
      ? Math.round(m) + " m"
      : (m / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " km"
    : "—";
export const waitTime = (s) => {
  if (!Number.isFinite(s)) return "—";
  s = Math.max(0, Math.floor(s));
  return (
    (s >= 3600 ? Math.floor(s / 3600) + "h " : "") +
    (Math.floor(s / 60) % 60) +
    "min " +
    String(s % 60).padStart(2, "0") +
    "s"
  );
};
export const stamp = (s) =>
  s
    ? new Date(s).toLocaleString("pt-BR", {
        timeZone: "America/Fortaleza",
        dateStyle: "short",
        timeStyle: "medium",
      })
    : "—";
export const stateName = (s) =>
  ({
    pending: "Aguardando",
    waiting: "Em espera",
    boarded: "Embarcou",
    absent: "Ausente",
    unconfirmed: "Sem confirmação",
  })[s.state] ||
  s.state ||
  (s.finished_at
    ? "Sem confirmação"
    : s.arrived_at
      ? "Em espera"
      : "Aguardando");
export const delaySeconds = (s) =>
  s.wait_s != null
    ? Number(s.wait_s)
    : s.arrived_at
      ? Math.max(
          0,
          (Date.parse(s.finished_at || s.last_seen_at || s.arrived_at) -
            Date.parse(s.arrived_at)) /
            1000,
        )
      : null;
export function modal(title, build, label = "Confirmar") {
  const dialog = $("dialog");
  if (dialog.open) dialog.close("cancel");
  $("dialog-title").textContent = title;
  $("dialog-ok").textContent = label;
  $("dialog-body").replaceChildren();
  build($("dialog-body"));
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => resolve(dialog.returnValue === "ok"),
      { once: true },
    );
    dialog.showModal();
  });
}
export async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    msg(label + " copiado.");
  } catch {
    await modal(
      label,
      (body) => {
        const input = el("input", "", body);
        input.value = text;
        input.readOnly = true;
        setTimeout(() => input.select());
      },
      "Concluir",
    );
  }
}
export function button(label, parent, fn) {
  const b = el("button", label, parent);
  b.type = "button";
  b.onclick = () => run(b, fn);
  return b;
}
export async function run(control, fn) {
  if (control?.dataset.busy) return;
  if (control) {
    control.dataset.busy = "1";
    control.disabled = true;
  }
  try {
    return await fn();
  } catch (e) {
    msg(e.message);
    if (!$("reports").hidden) $("report-status").textContent = e.message;
  } finally {
    if (control) {
      delete control.dataset.busy;
      control.disabled = false;
    }
  }
}
export function showPage(page, auth = false) {
  for (const id of [
    "home",
    "login",
    "join",
    "route",
    "people",
    "rider",
    "reports",
  ])
    $(id).hidden = id !== page;
  $("shell").hidden = page === "reports";
  $("shell").dataset.screen = page;
  $("nav").hidden = !auth;
  $("exit").hidden = !(auth || page === "rider");
  $("telemetry").hidden = !["route", "rider"].includes(page);
  for (const b of $("nav").querySelectorAll("button"))
    b.setAttribute("aria-current", b.dataset.page === page ? "page" : "false");
  $("map-title").textContent =
    {
      route: "Mapa da viagem",
      people: "Pontos de embarque",
      rider: "Seu embarque",
    }[page] || "Mapa de Campina Grande";
  $("map-context").textContent =
    page === "rider" ? "Sua van e seu ponto" : "Campina Grande · Paraíba";
  msg("");
}
