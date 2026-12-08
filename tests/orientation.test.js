import assert from "node:assert/strict";
import test from "node:test";
import {
  compassHeading,
  navigationHeading,
  headingDifference,
} from "../app/orientation.js";

test("the compass uses absolute readings and rejects uncalibrated values", () => {
  assert.equal(compassHeading({ alpha: 90, absolute: true }), 270);
  assert.equal(
    compassHeading({ alpha: 90, type: "deviceorientationabsolute" }, 90),
    0,
  );
  assert.equal(compassHeading({ alpha: 90, absolute: false }), null);
  assert.equal(
    compassHeading({ webkitCompassHeading: 42, webkitCompassAccuracy: 9 }),
    42,
  );
  assert.equal(
    compassHeading({
      webkitCompassHeading: 42,
      webkitCompassAccuracy: -1,
      absolute: true,
      alpha: 25,
    }),
    null,
  );
  assert.equal(headingDifference(359, 1), 2);
});

test("the camera uses the GPS course while moving and the compass at rest", () => {
  assert.equal(navigationHeading({ speed: 10, heading: 55 }, 130), 55);
  assert.equal(navigationHeading({ speed: 0, heading: 55 }, 130), 130);
  assert.equal(navigationHeading({ speed: 0, heading: 55 }, null), null);
});
