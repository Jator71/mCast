/* mTuner addition (not part of PrismCast).
 *
 * tuners.shared.test.ts: Unit tests for the Dashboard's dedicated-screen tuner count.
 */

import { countBusyTuners, renderTunerCount } from "./tuners.shared.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

describe("countBusyTuners", () => {

  test("counts each tuner once and skips the shared window", () => {

    assert.equal(countBusyTuners([ 1, null, 2, undefined, 1 ]), 2);
    assert.equal(countBusyTuners([]), 0);
  });
});

describe("renderTunerCount", () => {

  test("reads busy of total, and nothing while the pool is off", () => {

    assert.equal(String(renderTunerCount(1, 2)), " · tuners 1 of 2 busy");
    assert.equal(String(renderTunerCount(0, 0)), "");
  });

  test("never reads more busy than the pool has: a removed tuner still holding a stream is named apart", () => {

    assert.equal(String(renderTunerCount(3, 2)), " · tuners 2 of 2 busy, 1 removed tuner finishing a stream");
    assert.equal(String(renderTunerCount(2, 0)), " · 2 removed tuners finishing a stream");
  });
});
