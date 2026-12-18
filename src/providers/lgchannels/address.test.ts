/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * address.test.ts: Tests for LG Channels channel addresses.
 */

import { cleanLgChannelId, isLgChannelsUrl, lgChannelIdForChannel, lgChannelIdFromUrl, lgChannelsShareLink } from "./address.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

// LG's share link for a channel, built the way LG's "copy link" button builds it.
function shareLink(chId: string): string {

  return "https://lgchannels.com/?" + Buffer.from("target=detail&chId=" + chId + "&caller=linkcopy").toString("base64");
}

describe("isLgChannelsUrl", () => {

  test("matches lgchannels.com and its subdomains, and nothing else", () => {

    assert.equal(isLgChannelsUrl("https://lgchannels.com/"), true);
    assert.equal(isLgChannelsUrl("https://www.lgchannels.com/#/"), true);
    assert.equal(isLgChannelsUrl("https://notlgchannels.com/"), false);
    assert.equal(isLgChannelsUrl("https://pluto.tv/us/live-tv/abc"), false);
    assert.equal(isLgChannelsUrl("not a url"), false);
  });
});

describe("lgChannelIdFromUrl", () => {

  test("decodes the channel id from LG's share link", () => {

    assert.equal(lgChannelIdFromUrl(shareLink("wildearthus_wildearthus_US")), "wildearthus_wildearthus_US");
    assert.equal(lgChannelIdFromUrl(shareLink("us-amcnetworks_bbcnews_1")), "us-amcnetworks_bbcnews_1");
  });

  test("decodes a share link whose base64 was URL-encoded or written as base64url", () => {

    const encoded = Buffer.from("target=detail&chId=FREQ1209-US&caller=linkcopy").toString("base64");

    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/?" + encodeURIComponent(encoded)), "FREQ1209-US");
    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/?" + encoded.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")), "FREQ1209-US");
  });

  test("keeps a space in a channel id", () => {

    assert.equal(lgChannelIdFromUrl(shareLink("MovieSphere LG US_MOVSPLGUS_US")), "MovieSphere LG US_MOVSPLGUS_US");
  });

  test("reads a plain chId parameter, before or after the hash route", () => {

    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/?chId=99992106"), "99992106");
    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/#/?chId=FREQ938"), "FREQ938");
  });

  test("answers null for the home page, another site, and a garbled query", () => {

    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/"), null);
    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/#/"), null);
    assert.equal(lgChannelIdFromUrl("https://pluto.tv/?chId=abc"), null);
    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/?not-base64!"), null);
    assert.equal(lgChannelIdFromUrl("https://lgchannels.com/?" + Buffer.from("target=detail").toString("base64")), null);
  });

  test("round-trips the share link mTuner builds", () => {

    assert.equal(lgChannelIdFromUrl(lgChannelsShareLink("bbcearth_bbce5_US")), "bbcearth_bbce5_US");
  });
});

describe("cleanLgChannelId", () => {

  test("trims an id and refuses an empty, overlong or control-character id", () => {

    assert.equal(cleanLgChannelId("  FREQ796 "), "FREQ796");
    assert.equal(cleanLgChannelId(""), null);
    assert.equal(cleanLgChannelId(null), null);
    assert.equal(cleanLgChannelId("a".repeat(201)), null);
    assert.equal(cleanLgChannelId("bad\u0001id"), null);
  });
});

describe("lgChannelIdForChannel", () => {

  test("reads the address first, then the Channel Selector, and nothing off LG Channels", () => {

    assert.equal(lgChannelIdForChannel({ url: shareLink("bbcearth_bbce5_US") }), "bbcearth_bbce5_US");
    assert.equal(lgChannelIdForChannel({ channelSelector: "FREQ938", url: "https://lgchannels.com/" }), "FREQ938");
    assert.equal(lgChannelIdForChannel({ channelSelector: shareLink("99992106"), url: "https://lgchannels.com/" }), "99992106");
    assert.equal(lgChannelIdForChannel({ url: "https://lgchannels.com/" }), null);
    assert.equal(lgChannelIdForChannel({ channelSelector: "FREQ938", url: "https://pluto.tv/us/live-tv/abc" }), null);
  });
});
