/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * passthrough.test.ts: Tests for LG Channels passthrough address resolution.
 */

import { absolutizeHlsPlaylist, decodeLgApiBody, fetchLgPlaylist, fillLgStreamMacros, findLgStreamTemplate, pickLgVariantUrl, resetLgPassthroughForTests,
  resolveLgRelayUrl, resolveLgStreamUrl } from "./passthrough.ts";
import { beforeEach, describe, test } from "node:test";
import type { PassthroughFetch } from "./passthrough.ts";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";

const TEMPLATE = "https://wildearth-lg-us.amagi.tv/hls/x/CDN/master.m3u8?ads.deviceid=[DEVICE_ID]&ads.ifa=[IFA]&ads.ua=[UA]&ads.country=[COUNTRY]" +
  "&ads.appname=[APP_NAME]&ads.devicetype=[DEVICE_TYPE]&ads.ip=[IP]&ads.coppa=0&givn=[NONCE]";

const LINEUP = { categories: [ { categoryCode: "1", channels: [] }, { categoryCode: "2", channels: [ { channelId: "other_US", mediaStaticUrl: "https://a/b.m3u8" },
  { channelId: "wildearthus_wildearthus_US", mediaStaticUrl: TEMPLATE } ] } ], timestamp: 1 };

// LG's encoded answer: base64 of zlib-deflated JSON.
function encoded(value: unknown): string {

  return deflateSync(Buffer.from(JSON.stringify(value))).toString("base64");
}

// A fetch that answers each address from a table and counts its calls.
function fakeFetch(answers: Record<string, { body: string; status?: number; url?: string }>): PassthroughFetch & { calls: string[] } {

  const calls: string[] = [];
  const fetch = async (url: string): Promise<{ ok: boolean; status: number; text: () => Promise<string>; url: string }> => {

    calls.push(url);

    const answer = answers[url.split("?")[0] ?? url];

    if(!answer) {

      throw new Error("no answer for " + url);
    }

    const status = answer.status ?? 200;

    return Promise.resolve({ ok: (status >= 200) && (status < 300), status, text: async () => Promise.resolve(answer.body), url: answer.url ?? url });
  };

  return Object.assign(fetch, { calls });
}

describe("decodeLgApiBody", () => {

  test("reads plain JSON and LG's base64 zlib encoding alike", () => {

    assert.deepEqual(decodeLgApiBody(JSON.stringify(LINEUP)), LINEUP);
    assert.deepEqual(decodeLgApiBody(encoded(LINEUP)), LINEUP);
  });

  test("refuses text that is neither", () => {

    assert.throws(() => decodeLgApiBody("not an answer"));
  });
});

describe("findLgStreamTemplate", () => {

  test("finds a channel's address in any category", () => {

    assert.equal(findLgStreamTemplate(LINEUP, "wildearthus_wildearthus_US"), TEMPLATE);
  });

  test("answers null for a channel LG does not list, or a lineup of another shape", () => {

    assert.equal(findLgStreamTemplate(LINEUP, "missing_US"), null);
    assert.equal(findLgStreamTemplate({}, "wildearthus_wildearthus_US"), null);
    assert.equal(findLgStreamTemplate(null, "wildearthus_wildearthus_US"), null);
    assert.equal(findLgStreamTemplate({ categories: [{ channels: [{ channelId: "x", mediaStaticUrl: "http://plain/x.m3u8" }] }] }, "x"), null);
  });
});

describe("fillLgStreamMacros", () => {

  test("fills the values LG's player fills and empties the rest", () => {

    const url = new URL(fillLgStreamMacros(TEMPLATE, "device-1", "Agent/1 (Test)"));

    assert.equal(url.searchParams.get("ads.deviceid"), "device-1");
    assert.equal(url.searchParams.get("ads.ifa"), "");
    assert.equal(url.searchParams.get("ads.ua"), "Agent/1 (Test)");
    assert.equal(url.searchParams.get("ads.country"), "US");
    assert.equal(url.searchParams.get("ads.appname"), "lgchannels_web");
    assert.equal(url.searchParams.get("ads.devicetype"), "Personal Computer");
    assert.equal(url.searchParams.get("ads.ip"), "0.0.0.0");
    assert.equal(url.searchParams.get("ads.coppa"), "0");
    assert.equal(url.searchParams.get("givn"), "0");
    assert.doesNotMatch(url.href, /\[|\]/);
  });
});

describe("resolveLgStreamUrl", () => {

  beforeEach(() => resetLgPassthroughForTests());

  test("asks LG for the one channel and reuses the answer for ten minutes", async () => {

    const fetch = fakeFetch({ "https://api.lgchannels.com/api/v1.0/schedulelist": { body: encoded(LINEUP) } });
    let now = 1000;

    const first = await resolveLgStreamUrl("wildearthus_wildearthus_US", { fetch, now: () => now });

    assert.ok(first?.startsWith("https://wildearth-lg-us.amagi.tv/hls/x/CDN/master.m3u8?"));
    assert.equal(fetch.calls[0], "https://api.lgchannels.com/api/v1.0/schedulelist?channelId=wildearthus_wildearthus_US");

    now += 599000;
    assert.equal(await resolveLgStreamUrl("wildearthus_wildearthus_US", { fetch, now: () => now }), first);
    assert.equal(fetch.calls.length, 1);

    now += 2000;
    await resolveLgStreamUrl("wildearthus_wildearthus_US", { fetch, now: () => now });
    assert.equal(fetch.calls.length, 2);
  });

  test("answers null when LG fails, does not list the channel, or cannot be reached", async () => {

    assert.equal(await resolveLgStreamUrl("x", { fetch: fakeFetch({ "https://api.lgchannels.com/api/v1.0/schedulelist": { body: "", status: 503 } }) }), null);
    assert.equal(await resolveLgStreamUrl("missing_US", { fetch: fakeFetch({ "https://api.lgchannels.com/api/v1.0/schedulelist": { body: encoded(LINEUP) } }) }),
      null);
    assert.equal(await resolveLgStreamUrl("x", { fetch: fakeFetch({}) }), null);
  });
});

describe("pickLgVariantUrl", () => {

  const MASTER = [
    "#EXTM3U", "#EXT-X-VERSION:3",
    "#EXT-X-STREAM-INF:PROGRAM-ID=0,BANDWIDTH=1020588,AVERAGE-BANDWIDTH=985600,RESOLUTION=640x360", "low/playlist.m3u8",
    "#EXT-X-STREAM-INF:PROGRAM-ID=0,BANDWIDTH=5020588,AVERAGE-BANDWIDTH=4985600,RESOLUTION=1920x1080", "https://cdn.example/high/playlist.m3u8",
    "#EXT-X-STREAM-INF:PROGRAM-ID=0,BANDWIDTH=2020588,RESOLUTION=1280x720", "mid/playlist.m3u8"
  ].join("\n");

  test("picks the highest bandwidth, resolving relative addresses", () => {

    assert.equal(pickLgVariantUrl(MASTER, "https://cdn.example/master.m3u8"), "https://cdn.example/high/playlist.m3u8");
    assert.equal(pickLgVariantUrl(MASTER.replace("https://cdn.example/high/playlist.m3u8", "high.m3u8"), "https://cdn.example/a/master.m3u8"),
      "https://cdn.example/a/high.m3u8");
  });

  test("reads a media playlist or one with separate audio whole", () => {

    assert.equal(pickLgVariantUrl("#EXTM3U\n#EXTINF:6,\nseg1.ts\n", "https://cdn.example/p.m3u8"), null);
    assert.equal(pickLgVariantUrl("#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"a.m3u8\"\n" + MASTER, "https://cdn.example/m.m3u8"), null);
  });

  test("resolveLgRelayUrl reads the master after its redirect, and keeps the stream's address when it cannot", async () => {

    const fetch = fakeFetch({ "https://lg.example/master.m3u8": { body: MASTER.replace("https://cdn.example/high/playlist.m3u8", "high.m3u8"),
      url: "https://edge.example/x/playlist.m3u8" } });

    assert.equal(await resolveLgRelayUrl("https://lg.example/master.m3u8", fetch), "https://edge.example/x/high.m3u8");
    assert.equal(await resolveLgRelayUrl("https://gone.example/master.m3u8", fetch), "https://gone.example/master.m3u8");
  });
});

describe("absolutizeHlsPlaylist", () => {

  test("makes variant lines and URI attributes absolute against the playlist's final address", () => {

    const playlist = [
      "#EXTM3U", "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"audio/en.m3u8\"",
      "#EXT-X-STREAM-INF:BANDWIDTH=100", "v1/playlist.m3u8",
      "#EXT-X-STREAM-INF:BANDWIDTH=200", "https://cdn.example/v2/playlist.m3u8", ""
    ].join("\r\n");

    assert.equal(absolutizeHlsPlaylist(playlist, "https://edge.example/s/master.m3u8"), [
      "#EXTM3U", "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"https://edge.example/s/audio/en.m3u8\"",
      "#EXT-X-STREAM-INF:BANDWIDTH=100", "https://edge.example/s/v1/playlist.m3u8",
      "#EXT-X-STREAM-INF:BANDWIDTH=200", "https://cdn.example/v2/playlist.m3u8", ""
    ].join("\n"));
  });
});

describe("fetchLgPlaylist", () => {

  test("answers the playlist and its address after the redirect, and null for anything that is not a playlist", async () => {

    const fetch = fakeFetch({

      "https://lg.example/bad.m3u8": { body: "<html>", url: "https://lg.example/bad.m3u8" },
      "https://lg.example/gone.m3u8": { body: "", status: 404 },
      "https://lg.example/master.m3u8": { body: "#EXTM3U\n", url: "https://edge.example/x/playlist.m3u8" }
    });

    assert.deepEqual(await fetchLgPlaylist("https://lg.example/master.m3u8", fetch), { text: "#EXTM3U\n", url: "https://edge.example/x/playlist.m3u8" });
    assert.equal(await fetchLgPlaylist("https://lg.example/bad.m3u8", fetch), null);
    assert.equal(await fetchLgPlaylist("https://lg.example/gone.m3u8", fetch), null);
  });
});
