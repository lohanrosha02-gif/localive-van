import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
const file = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const first = "10000000-0000-4000-8000-000000000001",
  second = "20000000-0000-4000-8000-000000000002";
const aId = "30000000-0000-4000-8000-000000000001",
  bId = "30000000-0000-4000-8000-000000000002";
const bootstrap = `create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
 create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
 insert into auth.users values ('${first}'),('${second}');`;
async function setup(legacy) {
  const db = new PGlite();
  await db.exec(bootstrap);
  if (legacy) {
    await db.exec(file("upgrade-v3.sql"));
    await db.exec(
      `insert into public.van_passengers(id,driver_id,name,latitude,longitude) values ('${aId}','${first}','Parada A',-7.217,-35.883);`,
    );
    if (legacy === 5) {
      await db.exec(
        "create table public.van_locations(driver_id uuid primary key,share_token uuid,active boolean,latitude float8,longitude float8,speed float8,accuracy float8,heading float8,updated_at timestamptz);",
      );
      await db.exec(file("upgrade-v4.sql"));
      await db.exec(file("upgrade-v5.sql"));
    }
  }
  await db.exec(file("upgrade-v6.sql"));
  await db.exec(file("upgrade-v6.sql"));
  return db;
}
test("single upgrade installs on an empty schema and on v5 with its legacy grants", async () => {
  for (const legacy of [0, 5]) {
    const db = await setup(legacy);
    await db.exec("set role anon");
    await assert.rejects(db.query("select name from public.van_passengers"));
    await assert.rejects(db.query("select latitude from public.van_locations"));
    await db.close();
  }
});
test("six-digit codes stay private, work only for an active trip, and limit guessing", async () => {
  const db = await setup(3);
  const migration = file("upgrade-passenger-codes.sql");
  await db.exec(migration);
  await db.exec(migration);
  const role = async (name, id = "") => {
    await db.exec("reset role; set role " + name);
    await db.query("select set_config('test.uid',$1,false)", [id]);
  };
  const call = async (sql, args) => (await db.query(sql, args)).rows[0].v;
  const driver = (mode, args = {}) =>
    call("select public.van_driver($1,$2::jsonb) v", [
      mode,
      JSON.stringify(args),
    ]);
  const codesFor = (trip) =>
    call("select public.van_issue_pickup_codes($1) v", [trip]);
  const enter = (code) =>
    call("select public.van_enter_pickup_code($1) v", [code]);
  try {
    await role("authenticated", first);
    const snapshot = await driver("snapshot");
    await driver("roster", {
      op: "save",
      id: bId,
      version: snapshot.version,
      order: 2,
      name: "Segundo embarque",
      address: "Endereço privativo",
      latitude: -7.222,
      longitude: -35.882,
    });
    const { trip } = await driver("open", { sender: crypto.randomUUID() });
    const codes = await codesFor(trip.id);
    assert.match(codes[aId], /^\d{6}$/);
    assert.match(codes[bId], /^\d{6}$/);
    assert.notEqual(codes[aId], codes[bId]);
    assert.deepEqual(await codesFor(trip.id), codes);
    await role("authenticated", second);
    await assert.rejects(codesFor(trip.id));
    await role("anon");
    await assert.rejects(codesFor(trip.id));
    await assert.rejects(db.query("select code from van_private.pickup_codes"));
    assert.equal((await enter("")).status, "invalid");
    const rider = await enter(codes[bId]);
    assert.equal(rider.status, "ok");
    assert.equal(rider.access.passenger, bId);
    assert.equal(rider.view.stop.name, "Segundo embarque");
    assert.equal("address" in rider.view.stop, false);
    assert.ok(!JSON.stringify(rider).includes("Endereço privativo"));
    const wrong = ["000000", "999999", "123456"].find(
      (n) => !Object.values(codes).includes(n),
    );
    for (let i = 0; i < 12; i++)
      assert.equal((await enter(wrong)).status, "invalid");
    assert.equal((await enter(codes[bId])).status, "limited");
    await role("postgres");
    await db.exec(
      "update van_private.code_failures set attempted_at = now() - interval '16 minutes'",
    );
    await role("anon");
    assert.equal((await enter(codes[bId])).status, "ok");
    await role("authenticated", first);
    await driver("close", { trip: trip.id });
    await role("anon");
    assert.equal((await enter(codes[bId])).status, "invalid");
  } finally {
    await db.close();
  }
});
test("a short code admits a passenger before departure and follows only the next trip", async () => {
  const db = await setup(3);
  await db.exec(file("upgrade-passenger-codes.sql"));
  const upgrade = file("upgrade-pre-embarque.sql");
  await db.exec(upgrade);
  await db.exec(upgrade);
  const role = async (name, id = "") => {
    await db.exec("reset role; set role " + name);
    await db.query("select set_config('test.uid',$1,false)", [id]);
  };
  const call = async (sql, args) => (await db.query(sql, args)).rows[0].v;
  const driver = (op, a = {}) =>
    call("select public.van_driver($1,$2::jsonb) v", [op, JSON.stringify(a)]);
  const issues = (trip) =>
    call("select public.van_issue_pickup_codes($1) v", [trip]);
  const enter = (code) =>
    call("select public.van_enter_pickup_code($1) v", [code]);
  const wait = (ticket) =>
    call("select public.van_wait_pickup_code($1) v", [ticket]);
  try {
    await role("authenticated", first);
    const snapshot = await driver("snapshot");
    await driver("roster", {
      op: "save",
      id: bId,
      version: snapshot.version,
      order: 2,
      name: "Segunda parada",
      address: "Somente o motorista vê",
      latitude: -7.222,
      longitude: -35.882,
    });
    const codes = await issues(null);
    const code = codes[bId];
    assert.match(code, /^\d{6}$/);
    assert.notEqual(code, codes[aId]);
    assert.deepEqual(await issues(null), codes);
    await role("authenticated", second);
    assert.deepEqual(await issues(null), {});

    await role("anon");
    assert.equal((await wait(null)).status, "invalid");
    await assert.rejects(issues(null));
    await assert.rejects(
      db.query("select code from van_private.pretrip_codes"),
    );
    const waiting = await enter(code);
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.view.started_at, null);
    assert.equal(waiting.view.stop.id, bId);
    assert.equal(waiting.view.stop.pickup_order, 2);
    assert.equal(waiting.access, undefined);
    assert.ok(!JSON.stringify(waiting).includes("Somente o motorista vê"));
    assert.deepEqual(await wait(waiting.ticket), waiting);
    assert.equal((await wait(crypto.randomUUID())).status, "invalid");

    await role("authenticated", first);
    const { trip } = await driver("open", { sender: crypto.randomUUID() });
    assert.deepEqual(await issues(trip.id), codes);
    await assert.rejects(issues(null), /em andamento/);
    await role("anon");
    const started = await wait(waiting.ticket);
    assert.equal(started.status, "ok");
    assert.equal(started.view.stop.id, bId);
    assert.equal(started.view.trip, trip.id);
    assert.equal(typeof started.view.started_at, "string");
    assert.equal((await enter(code)).status, "ok");

    await role("authenticated", first);
    await driver("close", { trip: trip.id });
    const nextCodes = await issues(null);
    assert.notEqual(nextCodes[bId], code);
    await driver("open", { sender: crypto.randomUUID() });
    await role("anon");
    assert.equal((await enter(code)).status, "invalid");
    assert.equal((await wait(waiting.ticket)).status, "invalid");
    assert.equal((await enter(nextCodes[bId])).status, "ok");
  } finally {
    await db.close();
  }
});
test("v3 data, ordered roster, private access, GPS, alerts, wait, correction, close and history", async () => {
  const db = await setup(3);
  const rpc = async (name, op, a = {}) =>
    (
      await db.query("select public." + name + "($1,$2::jsonb) as v", [
        op,
        JSON.stringify(a),
      ])
    ).rows[0].v;
  const role = async (r, uid) => {
    await db.exec("reset role;set role " + r);
    await db.query("select set_config('test.uid',$1,false)", [uid || ""]);
  };
  const d = (op, a) => rpc("van_driver", op, a),
    p = (op, a) => rpc("van_passenger", op, a),
    w = (op, a) => rpc("van_push_worker", op, a);
  await role("authenticated", first);
  let snap = await d("snapshot");
  assert.equal(snap.people[0].id, aId);
  let roster = await d("roster", {
    op: "save",
    id: aId,
    version: snap.version,
    order: 1,
    name: "Parada A",
    address: "Ponto A",
    latitude: -7.217,
    longitude: -35.883,
  });
  roster = await d("roster", {
    op: "save",
    id: bId,
    version: roster.version,
    order: 1,
    name: "Parada B",
    address: "Ponto B",
    latitude: -7.22,
    longitude: -35.893,
  });
  assert.deepEqual(
    roster.people.map((x) => x.id),
    [bId, aId],
  );
  roster = await d("roster", {
    op: "move",
    id: aId,
    version: roster.version,
    order: 1,
  });
  assert.deepEqual(
    roster.people.map((x) => x.id),
    [aId, bId],
  );
  await assert.rejects(
    d("roster", { op: "remove", id: aId, version: "stale" }),
  );
  const sender = crypto.randomUUID();
  snap = await d("open", { sender });
  const trip = snap.trip.id,
    van = snap.trip.share_id,
    code = roster.people[0].pickup_token,
    access = { van, code, passenger: aId };
  assert.equal((await d("open", { sender })).trip.id, trip);
  await assert.rejects(d("open", { sender: crypto.randomUUID() }));
  await role("authenticated", second);
  assert.equal((await d("snapshot")).trip, null);
  await assert.rejects(d("close", { trip }));
  await role("anon");
  const choices = await p("choices", { van });
  assert.deepEqual(Object.keys(choices[0]).sort(), ["id", "name", "order"]);
  await assert.rejects(p("view", { ...access, passenger: bId }));
  await assert.rejects(w("keys"));
  await assert.rejects(d("snapshot"));
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/fixture",
    keys: { p256dh: "x".repeat(87), auth: "x".repeat(22) },
  };
  await p("subscribe", { ...access, subscription });
  assert.equal((await p("view", access)).location, null);
  await role("service_role");
  await w("keys", {
    new: { publicKey: "test-public", privateKey: "test-private" },
  });
  assert.equal((await w("keys")).publicKey, "test-public");
  await role("authenticated", first);
  const now = Date.now(),
    at = (off) => new Date(now + off * 1000).toISOString(),
    fix = (off, speed = 0, lng = -35.883, extra = {}) => ({
      trip,
      sender,
      at: at(off),
      latitude: -7.217,
      longitude: lng,
      speed,
      accuracy: 4,
      ...extra,
    });
  await role("postgres");
  await db.query("update public.van_trips set started_at=$1 where id=$2", [
    at(-60),
    trip,
  ]);
  await role("authenticated", first);
  await assert.rejects(d("gps", fix(-35)));
  await assert.rejects(d("gps", fix(-8, 0, -35.883, { accuracy: 90 })));
  let v = await d("gps", fix(-8));
  assert.equal(v.dispatch, true);
  assert.ok(v.trip.stops[0].notified_at);
  assert.equal(v.trip.stops[1].notified_at, undefined);
  assert.equal((await d("gps", fix(-8))).accepted, false);
  await assert.rejects(d("gps", fix(-7, 0, -36.883)));
  v = await d("gps", fix(-4));
  assert.equal(v.trip.stops[0].state, "waiting");
  assert.equal(v.trip.stops[0].wait_s, 4);
  await role("anon");
  const view = await p("view", access);
  assert.equal(view.stop.id, aId);
  assert.ok(view.location);
  assert.ok(!JSON.stringify(view).includes("Parada B"));
  await role("service_role");
  const job = await w("claim", { trip });
  assert.ok(job.claim);
  assert.equal(await w("claim", { trip }), null);
  await w("ack", {
    trip,
    passenger: aId,
    claim: job.claim,
    status: "sent",
    endpoint: subscription.endpoint,
  });
  assert.equal(await w("claim", { trip }), null);
  await role("authenticated", first);
  await d("gps", fix(-3, 0));
  await d("gps", fix(-2, 3, -35.88295));
  v = await d("gps", fix(1, 3, -35.8828));
  assert.equal(v.trip.stops[0].state, "unconfirmed");
  assert.ok(v.trip.distance_m > 0);
  const end = await d("close", { trip });
  assert.ok(end.ended_at);
  await d("close", { trip });
  await assert.rejects(d("gps", fix(2)));
  const corrected = await d("correct", {
    trip,
    passenger: aId,
    state: "boarded",
    arrival: at(-8),
    departure: at(-2),
  });
  assert.equal(corrected.stops[0].wait_s, 6);
  assert.equal((await d("history"))[0].stops[0].state, "boarded");
  roster = await d("roster", {
    op: "remove",
    id: aId,
    version: roster.version,
  });
  assert.equal(roster.people.length, 1);
  assert.equal((await d("history"))[0].stops.length, 2);
  await role("anon");
  await assert.rejects(p("view", access));
  await assert.rejects(p("choices", { van }));
  await db.close();
});

test("trip presence is private, filters departure and codes, and resets for the next trip", async () => {
  const db = await setup(3);
  const role = async (name, id = "") => {
    await db.exec("reset role; set role " + name);
    await db.query("select set_config('test.uid',$1,false)", [id]);
  };
  const call = async (sql, args) => (await db.query(sql, args)).rows[0].v;
  const driver = (op, args = {}) =>
    call("select public.van_driver($1,$2::jsonb) v", [op, JSON.stringify(args)]);
  const codes = (trip = null) => call("select public.van_issue_pickup_codes($1) v", [trip]);
  const enter = (code) => call("select public.van_enter_pickup_code($1) v", [code]);
  const wait = (ticket) => call("select public.van_wait_pickup_code($1) v", [ticket]);
  const presence = (id, going, version) => driver("roster", { op: "presence", id, going, version });
  try {
    await db.exec(file("upgrade-passenger-codes.sql"));
    await db.exec(file("upgrade-pre-embarque.sql"));
    const upgrade = file("upgrade-trip-presence.sql");
    await db.exec(upgrade);
    await db.exec(upgrade);

    await role("authenticated", first);
    let snapshot = await driver("snapshot");
    assert.equal(snapshot.people[0].next_trip_going, true);
    snapshot = await driver("roster", {
      op: "save",
      id: bId,
      version: snapshot.version,
      order: 2,
      name: "Parada B",
      address: "Embarque B",
      latitude: -7.222,
      longitude: -35.882,
    });
    const before = await codes();
    await role("anon");
    const skippedTicket = (await enter(before[aId])).ticket;
    assert.equal((await wait(skippedTicket)).status, "waiting");
    await assert.rejects(db.query("select next_trip_going from public.van_passengers"));

    await role("authenticated", second);
    await assert.rejects(presence(aId, false, (await driver("snapshot")).version), /inválida/);

    await role("authenticated", first);
    await assert.rejects(presence(aId, "false", snapshot.version), /Selecione/);
    let saved = await presence(aId, false, snapshot.version);
    assert.equal(saved.people[0].next_trip_going, false);
    assert.deepEqual((await driver("snapshot")).people.map((p) => p.next_trip_going), [false, true]);
    await assert.rejects(driver("open", { sender: crypto.randomUUID(), version: snapshot.version }), /lista mudou/);
    saved = await presence(bId, false, saved.version);
    await assert.rejects(driver("open", { sender: crypto.randomUUID(), version: saved.version }), /Marque pelo menos um/);
    assert.equal((await driver("snapshot")).trip, null);
    saved = await presence(bId, true, saved.version);
    await assert.rejects(driver("open", { version: saved.version }), /transmissor ausente/);
    assert.deepEqual((await driver("snapshot")).people.map((p) => p.next_trip_going), [false, true]);
    assert.deepEqual(await codes(), { [bId]: before[bId] });

    await role("anon");
    assert.equal((await wait(skippedTicket)).status, "invalid");
    const rider = await enter(before[bId]);
    assert.equal(rider.status, "waiting");
    assert.equal(rider.view.stop.pickup_order, 1);

    await role("authenticated", first);
    const opened = await driver("open", { sender: crypto.randomUUID(), version: saved.version });
    assert.deepEqual(opened.trip.stops.map((p) => [p.id, p.pickup_order]), [[bId, 1]]);
    assert.equal("next_trip_going" in opened.trip.stops[0], false);
    assert.deepEqual(opened.people.map((p) => [p.id, p.pickup_order, p.next_trip_going]),
      [[aId, 1, true], [bId, 2, true]]);
    assert.equal(opened.version, (await driver("snapshot")).version);
    await assert.rejects(presence(bId, false, opened.version), /Encerre a viagem/);
    assert.deepEqual(await codes(opened.trip.id), { [bId]: before[bId] });
    await role("anon");
    assert.equal((await wait(skippedTicket)).status, "invalid");
    assert.equal((await wait(rider.ticket)).status, "ok");

    await role("authenticated", first);
    await driver("close", { trip: opened.trip.id });
    assert.deepEqual((await driver("history"))[0].stops.map((p) => p.id), [bId]);
    assert.equal(Object.keys(await codes()).length, 2);
    const next = await driver("open", { sender: crypto.randomUUID() });
    assert.deepEqual(next.trip.stops.map((p) => p.id), [aId, bId]);
  } finally {
    await db.close();
  }
});

test("a fixed code preserves existing numbers and renews only the trip session", async () => {
  const db = await setup(3);
  const role = async (name, id = "") => {
    await db.exec("reset role; set role " + name);
    await db.query("select set_config('test.uid',$1,false)", [id]);
  };
  const call = async (sql, args) => (await db.query(sql, args)).rows[0].v;
  const driver = (op, a = {}) => call("select public.van_driver($1,$2::jsonb) v", [op, JSON.stringify(a)]);
  const codes = (trip = null) => call("select public.van_issue_pickup_codes($1) v", [trip]);
  const enter = (code) => call("select public.van_enter_pickup_code($1) v", [code]);
  const wait = (ticket) => call("select public.van_wait_pickup_code($1) v", [ticket]);
  const fixed = "001327";

  try {
    for (const name of ["upgrade-passenger-codes.sql", "upgrade-pre-embarque.sql", "upgrade-trip-presence.sql"])
      await db.exec(file(name));
    await role("authenticated", first);
    await codes();
    await role("postgres");
    await db.query(
      "update van_private.pretrip_codes set code=$1, expires_at=now()-interval '1 minute' where passenger_id=$2",
      [fixed, aId],
    );
    const upgrade = file("upgrade-fixed-passenger-codes.sql");
    await db.exec(upgrade);
    await db.exec(upgrade);

    await role("authenticated", first);
    const snapshot = await driver("snapshot");
    await driver("roster", {
      op: "save", id: bId, version: snapshot.version, order: 2, name: "Embarque B",
      address: "Endereço de teste", latitude: -7.222, longitude: -35.882,
    });
    const initial = await codes();
    assert.equal(initial[aId], fixed);
    assert.match(initial[bId], /^\d{6}$/);
    assert.notEqual(initial[bId], fixed);
    assert.deepEqual(await codes(), initial);

    await role("authenticated", second);
    assert.deepEqual(await codes(), {});
    await assert.rejects(db.query("select code from van_private.fixed_pickup_codes"));
    await role("anon");
    await assert.rejects(codes());
    await assert.rejects(db.query("select code from van_private.fixed_pickup_codes"));
    const waiting = await enter(fixed);
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.view.stop.id, aId);
    assert.equal((await enter(fixed)).ticket, waiting.ticket);

    await role("authenticated", first);
    const { trip } = await driver("open", { sender: crypto.randomUUID() });
    assert.deepEqual(await codes(trip.id), initial);
    await role("anon");
    assert.equal((await enter(fixed)).view.trip, trip.id);
    assert.equal((await wait(waiting.ticket)).status, "ok");

    await role("authenticated", first);
    await driver("close", { trip: trip.id });
    const latest = await driver("snapshot");
    await driver("roster", { op: "presence", id: aId, going: false, version: latest.version });
    assert.deepEqual(await codes(), { [bId]: initial[bId] });
    await role("anon");
    assert.equal((await enter(fixed)).status, "invalid");
    assert.equal((await wait(waiting.ticket)).status, "invalid");

    await role("authenticated", first);
    const skipped = await driver("open", { sender: crypto.randomUUID() });
    assert.deepEqual(await codes(skipped.trip.id), { [bId]: initial[bId] });
    await role("anon");
    assert.equal((await enter(fixed)).status, "invalid");
    await role("authenticated", first);
    await driver("close", { trip: skipped.trip.id });

    await role("anon");
    const nextWaiting = await enter(fixed);
    assert.equal(nextWaiting.status, "waiting");
    assert.notEqual(nextWaiting.ticket, waiting.ticket);
    assert.equal((await wait(waiting.ticket)).status, "invalid");

    await role("authenticated", first);
    const following = await driver("open", { sender: crypto.randomUUID() });
    assert.deepEqual(await codes(following.trip.id), initial);
    await role("anon");
    assert.equal((await enter(fixed)).view.trip, following.trip.id);

    const invalid = ["000000", "999999", "123456"].find((code) => !Object.values(initial).includes(code));
    for (let i = 0; i < 10; i++) assert.equal((await enter(invalid)).status, "invalid");
    assert.equal((await enter(fixed)).status, "limited");
  } finally {
    await db.close();
  }
});
