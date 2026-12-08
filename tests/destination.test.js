import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDestination, navigationStops } from "../app/destination.js";
test("destino final é validado e vem depois dos embarques", () => {
 const d=normalizeDestination({address:"  Terminal  ",latitude:-7.23,longitude:-35.88});
 assert.equal(d.address,"Terminal");
 assert.equal(d.isDestination,true);
 const p={id:"a"};
 assert.deepEqual(navigationStops([p],d),[p,d]);
 assert.deepEqual(navigationStops([],d),[d]);
 assert.deepEqual(navigationStops([p],null),[p]);
 assert.equal(normalizeDestination({address:"",latitude:0,longitude:0}),null);
 assert.equal(normalizeDestination({address:"A",latitude:100,longitude:0}),null);
});
