/* Copyright(C) 2026, mCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuning.test.ts: Tests for LG Channels channel selection.
 */

import { LG_TERMS_REASON, judgeLgPageState, lgChannelsStrategyEntry, readLgPageState, writeLgDeeplink } from "./tuning.ts";
import { describe, test } from "node:test";
import type { ChannelSelectionProfile } from "../../types/index.ts";
import type { LgPageState } from "./tuning.ts";
import assert from "node:assert/strict";
import { makeFakePage } from "../../testing.helpers.ts";
import { makeProfile } from "../../config/profiles/profiles.helpers.ts";

// Runs a function with globals stood in for the page's, restoring them afterwards.
function withGlobals<T>(globals: Record<string, unknown>, run: () => T): T {

  const saved = Object.keys(globals).map((key) => [ key, Object.getOwnPropertyDescriptor(globalThis, key) ] as const);

  for(const [ key, value ] of Object.entries(globals)) {

    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  }

  try {

    return run();
  } finally {

    for(const [ key, descriptor ] of saved) {

      if(descriptor) {

        Object.defineProperty(globalThis, key, descriptor);
      } else {

        Reflect.deleteProperty(globalThis, key);
      }
    }
  }
}

// A Storage stand-in backed by a map.
function makeStorage(initial: Record<string, string> = {}): Storage & { readonly map: Map<string, string> } {

  const map = new Map(Object.entries(initial));

  return {

    clear: (): void => { map.clear(); },
    getItem: (key: string): string | null => map.get(key) ?? null,
    key: (index: number): string | null => [...map.keys()][index] ?? null,
    get length(): number { return map.size; },
    map,
    removeItem: (key: string): void => { map.delete(key); },
    setItem: (key: string, value: string): void => { map.set(key, value); }
  };
}

const BASE_STATE: LgPageState = { recentChannel: null, termAgreed: null, termsShown: false, videoReadyState: -1 };

describe("writeLgDeeplink", () => {

  test("writes the three deeplink keys on an lgchannels.com top document", () => {

    const sessionStorage = makeStorage();
    const window = {};

    Object.assign(window, { top: window });

    withGlobals({ location: { hostname: "lgchannels.com" }, sessionStorage, window }, () => { writeLgDeeplink("wildearthus_wildearthus_US"); });

    assert.deepEqual(Object.fromEntries(sessionStorage.map), { "deeplink-chId": "wildearthus_wildearthus_US", "deeplink-processed": "1", "deeplink-target": "detail" });
  });

  test("leaves other sites and frames alone", () => {

    const sessionStorage = makeStorage();
    const window = {};

    Object.assign(window, { top: window });

    withGlobals({ location: { hostname: "example.com" }, sessionStorage, window }, () => { writeLgDeeplink("FREQ938"); });
    withGlobals({ location: { hostname: "lgchannels.com" }, sessionStorage, window: { top: {} } }, () => { writeLgDeeplink("FREQ938"); });

    assert.equal(sessionStorage.map.size, 0);
  });
});

describe("readLgPageState", () => {

  test("reads the Terms popup, termAgreed, the last recent channel and the video's readiness", () => {

    class FakeElement { offsetHeight = 300; offsetWidth = 400; }

    const document = {

      querySelector: (selector: string): unknown => ((selector === ".popup.pop_agree.active") ? new FakeElement() : null),
      querySelectorAll: (): unknown[] => [ { readyState: 0 }, { readyState: 3 } ]
    };
    const localStorage = makeStorage({ "recent-program": JSON.stringify([ { channelId: "a" }, { channelId: "us-amcnetworks_bbcnews_1" } ]), termAgreed: "N" });

    const state = withGlobals({ HTMLElement: FakeElement, document, localStorage }, readLgPageState);

    assert.deepEqual(state, { recentChannel: "us-amcnetworks_bbcnews_1", termAgreed: "N", termsShown: true, videoReadyState: 3 });
  });

  test("survives unreadable storage and a page with no popup or video", () => {

    class FakeElement { offsetHeight = 0; }

    const document = { querySelector: (): null => null, querySelectorAll: (): unknown[] => [] };
    const localStorage = makeStorage({ "recent-program": "{not json" });

    const state = withGlobals({ HTMLElement: FakeElement, document, localStorage }, readLgPageState);

    assert.deepEqual(state, { recentChannel: null, termAgreed: null, termsShown: false, videoReadyState: -1 });
  });
});

describe("judgeLgPageState", () => {

  test("the popup on screen is the Terms, at any look", () => {

    assert.equal(judgeLgPageState({ ...BASE_STATE, termsShown: true }, false), "terms");
  });

  test("a playing video or accepted Terms is ready", () => {

    assert.equal(judgeLgPageState({ ...BASE_STATE, videoReadyState: 2 }, false), "ready");
    assert.equal(judgeLgPageState({ ...BASE_STATE, termAgreed: "Y" }, false), "ready");
  });

  test("termAgreed N waits for the popup, and reads as the Terms only at the last look", () => {

    assert.equal(judgeLgPageState({ ...BASE_STATE, termAgreed: "N" }, false), null);
    assert.equal(judgeLgPageState({ ...BASE_STATE, termAgreed: "N" }, true), "terms");
    assert.equal(judgeLgPageState(BASE_STATE, true), null, "a page that shows nothing is left to the video wait");
  });
});

describe("lgChannels strategy", () => {

  test("refuses a Channel Selector that is neither a channel id nor an LG link", async () => {

    const fake = makeFakePage({});
    const profile = makeProfile({ channelSelection: { strategy: "lgChannels" }, channelSelector: "  " }) as ChannelSelectionProfile;
    const result = await lgChannelsStrategyEntry.execute(fake.page, profile);

    assert.equal(result.success, false);
    assert.match(result.reason ?? "", /not a channel id/);
  });

  test("the Terms reason tells a person how to accept them", () => {

    assert.match(LG_TERMS_REASON, /noVNC/);
    assert.match(LG_TERMS_REASON, /Agree/);
  });
});
