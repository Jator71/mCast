/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guide.test.ts: Tests for resolving each channel's guide, the merged XMLTV guide, and the playlist's guide attributes.
 */

import { afterEach, describe, test } from "node:test";
import { buildMergedGuide, getGuidedChannelKeys, resolveGuideRows, setGuideStateForTesting } from "./guide.ts";
import type { GuideSource } from "./guide.shared.ts";
import assert from "node:assert/strict";
import { generatePlaylistContent } from "../../routes/endpoints/playlist.ts";
import { getAllChannels } from "../../config/channels/userChannels.ts";

// The first channel the playlist lists, and its display name, which the tests match a guide channel to.
const [ FIRST_KEY, FIRST ] = Object.entries(getAllChannels())[0] ?? [ "", undefined ];
const FIRST_NAME = FIRST?.guideTitle ?? FIRST?.name ?? FIRST_KEY;

const SOURCE: GuideSource = { addedAt: 0, channelCount: 1, error: null, fetchedAt: 0, id: "abc123", kind: "url", name: "Test", programmeCount: 1,
  url: "http://guide.test/epg.xml" };

const XML = "<tv><channel id=\"guide-one\"><display-name>" + FIRST_NAME + "</display-name></channel>" +
  "<programme start=\"20261214180000 +0000\" stop=\"20261214190000 +0000\" channel=\"guide-one\"><title>Show</title></programme></tv>";

afterEach(() => {

  setGuideStateForTesting({});
});

describe("guide resolution", () => {

  test("lists no guided channels and leaves the playlist untouched while no source is set", () => {

    assert.equal(getGuidedChannelKeys().size, 0);

    const playlist = generatePlaylistContent("http://host:3222");

    assert.ok(playlist.startsWith("#EXTM3U\n"));
    assert.ok(!playlist.includes("tvg-id="));
  });

  test("matches a channel by name automatically and marks it in the playlist", () => {

    setGuideStateForTesting({ catalogs: { [SOURCE.id]: [{ displayNames: [FIRST_NAME], icon: "", id: "guide-one" }] }, sources: [SOURCE] });

    const row = resolveGuideRows().find((entry) => entry.key === FIRST_KEY);

    assert.equal(row?.mode, "auto");
    assert.equal(row.match?.id, "guide-one");

    const playlist = generatePlaylistContent("http://host:3222", { kind: "mpegts" });

    assert.ok(playlist.startsWith("#EXTM3U url-tvg=\"http://host:3222/epg.xml\" x-tvg-url=\"http://host:3222/epg.xml\""));
    assert.ok(playlist.includes("tvg-id=\"" + FIRST_KEY + "\""));
  });

  test("a person's No guide pick wins over a match", () => {

    setGuideStateForTesting({ catalogs: { [SOURCE.id]: [{ displayNames: [FIRST_NAME], icon: "", id: "guide-one" }] }, mappings: { [FIRST_KEY]: { mode: "none" } },
      sources: [SOURCE] });

    assert.equal(resolveGuideRows().find((entry) => entry.key === FIRST_KEY)?.mode, "none");
    assert.ok(!getGuidedChannelKeys().has(FIRST_KEY));
  });

  test("a manual pick names the guide channel the person chose", () => {

    setGuideStateForTesting({ catalogs: { [SOURCE.id]: [{ displayNames: ["Something Else"], icon: "", id: "other" }] },
      mappings: { [FIRST_KEY]: { channelId: "other", mode: "manual", sourceId: SOURCE.id } }, sources: [SOURCE] });

    const row = resolveGuideRows().find((entry) => entry.key === FIRST_KEY);

    assert.equal(row?.mode, "manual");
    assert.equal(row.match?.id, "other");
  });

  test("the merged guide lists the channel under its mTuner key with the guide channel's programmes", async () => {

    setGuideStateForTesting({ catalogs: { [SOURCE.id]: [{ displayNames: [FIRST_NAME], icon: "http://x/logo.png", id: "guide-one" }] }, sources: [SOURCE] });

    const xml = await buildMergedGuide(resolveGuideRows(), async () => Promise.resolve(XML), Date.UTC(2026, 11, 14, 12));

    assert.ok(xml.includes("<channel id=\"" + FIRST_KEY + "\">"));
    assert.ok(xml.includes("<icon src=\"http://x/logo.png\" />"));
    assert.ok(xml.includes("channel=\"" + FIRST_KEY + "\""));
    assert.ok(xml.includes("<title>Show</title>"));
    assert.ok(xml.trimEnd().endsWith("</tv>"));
  });
});
