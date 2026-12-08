import { driver } from "./api.js?v=destino-2";
import {
  $,
  el,
  button,
  stamp,
  modal,
  waitTime,
  formatDist,
  delaySeconds,
  stateName,
  run,
} from "./ui.js";
let shown = [],
  cached = null,
  sequence = 0,
  afterChange;
const isoDay = (day, end = false) => {
  if (!day) return undefined;
  const d = new Date(day + "T00:00:00-03:00");
  return new Date(+d + (end ? 86400000 : 0)).toISOString();
};
const searchText = (value) =>
  value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
const dateLabel = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Fortaleza",
  dateStyle: "medium",
});
const timeLabel = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Fortaleza",
  timeStyle: "short",
});
function metrics(t, stops) {
  const waits = stops.map(delaySeconds).filter((x) => x !== null),
    sum = waits.reduce((a, b) => a + b, 0);
  return {
    sum,
    mean: waits.length ? sum / waits.length : null,
    duration: t.ended_at
      ? (Date.parse(t.ended_at) - Date.parse(t.started_at)) / 1000
      : null,
  };
}
function localValue(ts) {
  return ts
    ? new Date(Date.parse(ts) - 3 * 3600000).toISOString().slice(0, 19)
    : "";
}
async function correct(t, s) {
  let start, end, state;
  const ok = await modal(
    "Corrigir registro de " + s.name,
    (body) => {
      el(
        "p",
        "Horários de Campina Grande. Deixe a chegada vazia se ela for desconhecida.",
        body,
      );
      const field = (text, tag) => el(tag, "", el("label", text, body));
      start = field("Chegada", "input");
      end = field("Saída", "input");
      for (const [input, value] of [
        [start, s.arrived_at],
        [end, s.finished_at],
      ]) {
        input.type = "datetime-local";
        input.step = "1";
        input.value = localValue(value);
      }
      end.required = true;
      state = field("Situação", "select");
      for (const [v, title] of [
        ["unconfirmed", "Sem confirmação"],
        ["boarded", "Embarcou"],
        ["absent", "Ausente"],
      ]) {
        const o = el("option", title, state);
        o.value = v;
      }
      state.value = ["boarded", "absent"].includes(s.state)
        ? s.state
        : "unconfirmed";
    },
    "Salvar correção",
  );
  if (!ok) return;
  const iso = (input) =>
    input.value ? new Date(input.value + "-03:00").toISOString() : null;
  await driver("correct", {
    trip: t.id,
    passenger: s.id,
    arrival: iso(start),
    departure: iso(end),
    state: state.value,
  });
  await afterChange?.();
  await refresh();
}
async function refresh() {
  const seq = ++sequence,
    from = $("from").value,
    until = $("until").value,
    q = searchText($("filter-person").value.trim());
  if (from && until && from > until)
    throw Error("A data final precisa ser igual ou posterior à inicial.");
  $("report-status").textContent = "Consultando histórico…";
  $("clear-filters").hidden = !(from || until || q);
  $("export").disabled = true;
  let all = [];
  if (cached)
    all = cached.filter(
      (t) =>
        (!from || t.started_at >= isoDay(from)) &&
        (!until || t.started_at < isoDay(until, true)),
    );
  else {
    let cursor;
    for (;;) {
      const rows = await driver("history", {
        from: isoDay(from),
        until: isoDay(until, true),
        before: cursor?.started_at,
        before_id: cursor?.id,
      });
      if (seq !== sequence) return;
      all.push(...rows);
      if (rows.length < 75) break;
      cursor = rows.at(-1);
    }
  }
  shown = all
    .map((t) => ({
      t,
      stops: (t.stops || []).filter(
        (s) => !q || searchText(s.name || "").includes(q),
      ),
    }))
    .filter((x) => !q || x.stops.length);
  $("report-status").textContent = cached
    ? "Histórico disponível na estrutura anterior. A atualização do banco libera as correções."
    : "";
  const totals = $("report-totals"),
    list = $("report-list");
  totals.replaceChildren();
  list.replaceChildren();
  $("export").disabled = !shown.length;
  totals.hidden = !shown.length;
  if (!shown.length) {
    const empty = el("div", "", list);
    empty.className = "report-empty";
    el(
      "h2",
      from || until || q
        ? "Nenhuma viagem encontrada"
        : "Nenhuma viagem registrada",
      empty,
    );
    el(
      "p",
      from || until || q
        ? "Altere as datas ou o nome e filtre novamente."
        : "As próximas viagens aparecerão aqui com os detalhes de cada embarque.",
      empty,
    );
    return;
  }
  const totalWait = shown.reduce((v, x) => v + metrics(x.t, x.stops).sum, 0);
  const known = shown.filter((x) => x.t.distance_m != null);
  for (const [label, v] of [
    ["Viagens", shown.length],
    ["Passageiros nas viagens", shown.reduce((n, x) => n + x.stops.length, 0)],
    ["Espera registrada", waitTime(totalWait)],
    [
      "Distância registrada",
      known.length
        ? formatDist(known.reduce((n, x) => n + x.t.distance_m, 0))
        : "—",
    ],
  ]) {
    const c = el("div", "", totals);
    el("small", label, c);
    el("b", v, c);
  }
  for (const { t, stops } of shown) {
    const o = metrics(t, stops),
      card = el("details", "", list);
    card.className = "report-card";
    const summary = el("summary", "", card);
    summary.className = "trip-summary";
    const when = el("span", "", summary);
    el("strong", dateLabel.format(new Date(t.started_at)), when);
    el(
      "small",
      timeLabel.format(new Date(t.started_at)) +
        " · " +
        stops.length +
        (stops.length === 1 ? " passageiro" : " passageiros"),
      when,
    );
    const status = el(
      "span",
      t.ended_at ? "Finalizada" : "Em andamento",
      summary,
    );
    status.className = "trip-state";
    if (!t.ended_at) status.classList.add("is-open");
    const quick = el("span", formatDist(t.distance_m), summary);
    quick.className = "trip-distance";
    const indicator = el("span", "", summary);
    indicator.className = "trip-indicator";
    indicator.setAttribute("aria-hidden", "true");
    const details = el("div", "", card);
    details.className = "trip-detail";
    const facts = el("dl", "", details);
    facts.className = "trip-facts";
    for (const [label, value] of [
      ["Início", stamp(t.started_at)],
      ["Fim", stamp(t.ended_at)],
      ["Duração", waitTime(o.duration)],
      ["Distância", formatDist(t.distance_m)],
      ["Espera total", waitTime(o.sum)],
      ["Espera média", waitTime(o.mean)],
    ]) {
      const item = el("div", "", facts);
      el("dt", label, item);
      el("dd", value, item);
    }
    if (t.distance_partial)
      el("small", "Distância medida desde a retomada.", details);
    const wrap = el("div", "", details);
    wrap.className = "table-wrap";
    if (!stops.length) wrap.hidden = true;
    else wrap.before(el("h3", "Embarques"));
    const table = el("table", "", wrap),
      head = el("tr", "", el("thead", "", table)),
      body = el("tbody", "", table);
    for (const h of [
      "Ordem",
      "Passageiro",
      "Aviso de aproximação",
      "Chegada",
      "Saída",
      "Espera",
      "Embarque",
      "Ajuste",
    ])
      el("th", h, head).scope = "col";
    for (const s of stops) {
      const tr = el("tr", "", body);
      for (const val of [
        s.pickup_order ?? "—",
        s.name,
        stamp(s.notified_at),
        stamp(s.arrived_at),
        stamp(s.finished_at),
        waitTime(delaySeconds(s)),
        stateName(s) + (s.review ? " · revisar GPS" : ""),
      ])
        el("td", val, tr);
      const cell = el("td", "", tr);
      if (!cached && s.id) button("Corrigir", cell, () => correct(t, s));
      else cell.textContent = "—";
    }
    if (o.sum > 0) {
      const detail = el("details", "", details);
      detail.className = "wait-detail";
      el("summary", "Gráfico de espera por passageiro", detail);
      const max = Math.max(...stops.map((s) => delaySeconds(s) || 0), 1);
      for (const s of stops) {
        const n = delaySeconds(s);
        if (n === null) continue;
        const row = el("div", s.name + " · ", detail);
        const bar = el("meter", "", row);
        bar.min = 0;
        bar.max = max;
        bar.value = n;
        bar.setAttribute("aria-label", "Espera de " + s.name);
        row.append(" " + waitTime(n));
      }
    }
  }
}
function exportCsv() {
  const rows = [
    [
      "Viagem",
      "Início",
      "Fim",
      "Duração (s)",
      "Distância (m)",
      "Espera total (s)",
      "Espera média (s)",
      "Passageiros filtrados",
      "Ordem",
      "Passageiro",
      "Notificação",
      "Chegada",
      "Saída",
      "Espera (s)",
      "Embarque",
    ],
  ];
  for (const { t, stops } of shown) {
    const m = metrics(t, stops);
    for (const s of stops.length ? stops : [{}])
      rows.push([
        t.id,
        stamp(t.started_at),
        stamp(t.ended_at),
        m.duration,
        t.distance_m,
        m.sum,
        m.mean,
        stops.length,
        s.pickup_order,
        s.name,
        stamp(s.notified_at),
        stamp(s.arrived_at),
        stamp(s.finished_at),
        delaySeconds(s),
        s.name ? stateName(s) : "",
      ]);
  }
  const escape = (x) => {
    let s = String(x ?? "");
    if (/^[\s]*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const url = URL.createObjectURL(
    new Blob(
      ["\uFEFF" + rows.map((r) => r.map(escape).join(";")).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    ),
  );
  const a = el("a", "");
  a.href = url;
  a.download = "lobidrive-viagens.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function reports(history, onChange) {
  cached = history;
  afterChange = onChange;
  $("filters").onsubmit = (e) => {
    e.preventDefault();
    run(e.submitter, refresh);
  };
  $("clear-filters").onclick = () => {
    $("filters").reset();
    run($("clear-filters"), refresh);
  };
  $("export").onclick = exportCsv;
  return refresh();
}
