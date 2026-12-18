/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuning.test.ts: Tests for LG Channels channel selection.
 */

import { LG_TERMS_REASON, judgeLgPageState, lgChannelsStrategyEntry, playLgVideo, readLgPageState, readLgPlayer, writeLgDeeplink } from "./tuning.ts";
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

// A document stand-in for the deeplink script's stylesheet: it records each style element appended, found again by id.
function makePinDocument(): { readonly appended: { id: string; textContent: string }[]; readonly document: unknown } {

  const appended: { id: string; textContent: string }[] = [];
  const root = { appendChild: (element: { id: string; textContent: string }): void => { appended.push(element); } };

  return {

    appended,
    document: {

      addEventListener: (): void => { /* DOMContentLoaded never fires in the row. */ },
      createElement: (): { id: string; textContent: string } => ({ id: "", textContent: "" }),
      documentElement: root,
      getElementById: (id: string): unknown => appended.find((element) => element.id === id) ?? null,
      head: null
    }
  };
}

const BASE_STATE: LgPageState = { recentChannel: null, termAgreed: null, termsShown: false, videoReadyState: -1 };

describe("writeLgDeeplink", () => {

  test("writes the three deeplink keys on an lgchannels.com top document", () => {

    const sessionStorage = makeStorage();
    const window = {};

    Object.assign(window, { top: window });

    const pinDocument = makePinDocument();

    withGlobals({ document: pinDocument.document, location: { hostname: "lgchannels.com" }, sessionStorage, window }, () => {

      writeLgDeeplink("wildearthus_wildearthus_US");
      writeLgDeeplink("wildearthus_wildearthus_US");
    });

    assert.deepEqual(Object.fromEntries(sessionStorage.map), { "deeplink-chId": "wildearthus_wildearthus_US", "deeplink-processed": "1", "deeplink-target": "detail" });
    assert.equal(pinDocument.appended.length, 1, "the player pin stylesheet goes in once");
    assert.match(pinDocument.appended[0]?.textContent ?? "", /video\.vjs-tech[^}]*position: fixed !important/);
    const pinCss = pinDocument.appended[0]?.textContent ?? "";

    assert.match(pinCss, /body \* \{ visibility: hidden !important; animation: none !important/, "the rest of the page is hidden and still");
    assert.match(pinCss, /video\.vjs-tech, #videoPlayerMain video \{ visibility: visible !important; \}$/, "the player shows through");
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

describe("playLgVideo", () => {

  test("plays a paused video through video.js when the page has it, unmuted", () => {

    const calls: string[] = [];
    const root = {};
    const video = { closest: (): unknown => root, muted: true, paused: true, play: async (): Promise<void> => { calls.push("element"); }, volume: 0.2 };
    const player = { muted: (value: boolean): void => { calls.push("muted " + String(value)); }, play: async (): Promise<void> => { calls.push("player"); } };
    const videojs = { getPlayer: (el: unknown): unknown => ((el === root) ? player : undefined) };

    assert.equal(withGlobals({ document: { querySelector: (): unknown => video }, window: { videojs } }, playLgVideo), "videojs");
    assert.deepEqual(calls, [ "muted false", "player" ]);
    assert.deepEqual([ video.muted, video.volume ], [ false, 1 ]);
  });

  test("plays the element without video.js, and leaves a playing video or no video alone", () => {

    let plays = 0;
    const video = { closest: (): null => null, muted: true, paused: true, play: async (): Promise<void> => { plays++; }, volume: 1 };
    const document = { querySelector: (): unknown => video };

    assert.equal(withGlobals({ document, window: {} }, playLgVideo), "element");
    assert.equal(plays, 1);

    video.paused = false;
    assert.equal(withGlobals({ document, window: {} }, playLgVideo), null);
    assert.equal(withGlobals({ document: { querySelector: (): null => null }, window: {} }, playLgVideo), null);
  });
});

describe("readLgPlayer", () => {

  test("reads the player's state, and null with no video", () => {

    const video = { currentSrc: "blob:https://lgchannels.com/x", error: null, networkState: 2, paused: true, readyState: 0, srcObject: null };

    assert.deepEqual(withGlobals({ document: { querySelector: (): unknown => video } }, readLgPlayer),
      { error: null, hasSource: true, networkState: 2, paused: true, readyState: 0 });
    assert.equal(withGlobals({ document: { querySelector: (): null => null } }, readLgPlayer), null);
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
