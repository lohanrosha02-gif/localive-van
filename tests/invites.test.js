import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inviteURL, parseInvite, passengerAccess } from "../app/invites.js";

const site = "https://example.com/localive-van/";

test("individual links prefill valid IDs and submit the passenger credentials", () => {
  const access = {
    van: randomUUID(),
    passenger: randomUUID(),
    code: randomUUID(),
  };
  const link = inviteURL(site, access.van, access.passenger, access.code);
  assert.equal(new URL(link).search, "");
  const fields = parseInvite(link, site);
  assert.deepEqual(fields, access);
  assert.deepEqual(
    passengerAccess(fields.van, fields.passenger, fields.code.toUpperCase()),
    access,
  );
});

test("shared links and pasted trip IDs preserve manual validation", () => {
  const van = randomUUID(),
    passenger = randomUUID(),
    code = randomUUID();
  const expected = { van, passenger: "", code: "" };
  assert.deepEqual(parseInvite(inviteURL(site, van), site), expected);
  assert.deepEqual(parseInvite(" " + van.toUpperCase() + " ", site), expected);
  assert.deepEqual(passengerAccess(van, passenger, " " + code + " "), {
    van,
    passenger,
    code,
  });
  const invalid = "12345678-1234-1234-1234-1234-123456789abc";
  assert.throws(
    () => passengerAccess(van, passenger, invalid),
    /código individual/,
  );
  assert.throws(() => parseInvite(site + "#van=" + invalid, site), /inválido/);
  assert.throws(
    () => parseInvite("https://example.org/localive-van/#van=" + van, site),
    /deste site/,
  );
  assert.throws(
    () => parseInvite(site + "outra/#van=" + van, site),
    /deste site/,
  );
});
