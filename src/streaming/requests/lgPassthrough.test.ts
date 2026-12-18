/* Copyright(C) 2026, mCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * lgPassthrough.test.ts: Tests for serving LG Channels in passthrough mode.
 */

import { buildLgRelayArgs, lgPassthroughChannelId } from "./lgPassthrough.ts";
import { describe, test } from "node:test";
import type { ResolvedChannel } from "../../types/index.ts";
import assert from "node:assert/strict";

const SHARE = "https://lgchannels.com/?" + Buffer.from("target=detail&chId=wildearthus_wildearthus_US&caller=linkcopy").toString("base64");

// A source of the given channel.
function source(channel: Omit<ResolvedChannel, "name">): { channel: ResolvedChannel; key: string } {

  return { channel: { name: "Test", ...channel }, key: "test" };
}

describe("lgPassthroughChannelId", () => {

  test("passes through an LG first source, and nothing else", () => {

    assert.equal(lgPassthroughChannelId([source({ url: SHARE })]), "wildearthus_wildearthus_US");
    assert.equal(lgPassthroughChannelId([ source({ url: "https://pluto.tv/us/live-tv/abc" }), source({ url: SHARE }) ]), null);
  });

  test("never passes through a channel locked to capture", () => {

    assert.equal(lgPassthroughChannelId([source({ forceCapture: true, url: SHARE })]), null);
  });
});

describe("buildLgRelayArgs", () => {

  test("copies the stream to MPEG-TS on stdout with no re-encode", () => {

    const args = buildLgRelayArgs("https://lg.example/playlist.m3u8");

    assert.equal(args[args.indexOf("-i") + 1], "https://lg.example/playlist.m3u8");
    assert.equal(args[args.indexOf("-c") + 1], "copy");
    assert.equal(args[args.indexOf("-f") + 1], "mpegts");
    assert.equal(args.at(-1), "pipe:1");
  });
});
