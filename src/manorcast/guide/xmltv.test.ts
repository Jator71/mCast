/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * xmltv.test.ts: Tests for reading, matching and rewriting XMLTV guide data.
 */

import { decodeXmltv, extractProgrammes, indexGuideChannels, matchGuideChannel, normalizeChannelName, parseXmltvTime, summarizeXmltv } from "./xmltv.ts";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

const SAMPLE = [
  "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
  "<tv>",
  "  <channel id=\"ESPN.us\"><display-name>ESPN</display-name><display-name>32645</display-name><icon src=\"http://x/espn.png\"/></channel>",
  "  <channel id='I10179.json.schedulesdirect.org'><display-name>Food Network HD</display-name></channel>",
  "  <channel id=\"amc\"><display-name>A&amp;E</display-name></channel>",
  "  <programme start=\"20261214180000 +0000\" stop=\"20261214190000 +0000\" channel=\"ESPN.us\"><title>SportsCenter</title></programme>",
  "  <programme start=\"20261214100000 +0000\" stop=\"20261214110000 +0000\" channel=\"ESPN.us\"><title>Old</title></programme>",
  "  <programme start=\"20261214180000 +0000\" stop=\"20261214190000 +0000\" channel=\"amc\"><title>Movie</title></programme>",
  "</tv>"
].join("\n");

describe("XMLTV reading", () => {

  test("decodes plain and gzip files and refuses one that is not XMLTV", () => {

    assert.equal(decodeXmltv(Buffer.from(SAMPLE)), SAMPLE);
    assert.equal(decodeXmltv(gzipSync(Buffer.from(SAMPLE))), SAMPLE);
    assert.throws(() => decodeXmltv(Buffer.from("<html><body>nope</body></html>")), /not XMLTV/);
  });

  test("lists channels with names, icons and entities resolved, and counts programmes", () => {

    const summary = summarizeXmltv(SAMPLE);

    assert.equal(summary.programmeCount, 3);
    assert.deepEqual(summary.channels.map((channel) => channel.id), [ "ESPN.us", "I10179.json.schedulesdirect.org", "amc" ]);
    assert.deepEqual(summary.channels[0]?.displayNames, [ "ESPN", "32645" ]);
    assert.equal(summary.channels[0].icon, "http://x/espn.png");
    assert.equal(summary.channels[2]?.displayNames[0], "A&E");
  });

  test("reads XMLTV times with and without an offset", () => {

    assert.equal(parseXmltvTime("20261214180000 +0000"), Date.UTC(2026, 11, 14, 18));
    assert.equal(parseXmltvTime("20261214130000 -0500"), Date.UTC(2026, 11, 14, 18));
    assert.equal(parseXmltvTime("20261214180000"), Date.UTC(2026, 11, 14, 18));
    assert.equal(parseXmltvTime("soon"), null);
  });
});

describe("channel matching", () => {

  const index = indexGuideChannels(summarizeXmltv(SAMPLE).channels);

  test("normalizes names, dropping trailing words that do not identify a channel", () => {

    assert.equal(normalizeChannelName("Food Network HD"), "food");
    assert.equal(normalizeChannelName("A&E"), "aande");
    assert.equal(normalizeChannelName("MTV"), "mtv");
    assert.equal(normalizeChannelName("TV Land"), "tvland");
  });

  test("matches by key, by Gracenote station id and by name", () => {

    assert.equal(matchGuideChannel({ key: "amc" }, index), "amc");
    assert.equal(matchGuideChannel({ key: "espn-alt", stationId: "32645" }, index), "ESPN.us");
    assert.equal(matchGuideChannel({ key: "food", stationId: "10179" }, index), "I10179.json.schedulesdirect.org", "a Schedules Direct id carries the station id");
    assert.equal(matchGuideChannel({ key: "food", stationId: "1017" }, index), null, "a station id is matched as a whole token only");
    assert.equal(matchGuideChannel({ key: "foodnet", name: "Food Network" }, index), "I10179.json.schedulesdirect.org");
    assert.equal(matchGuideChannel({ key: "espn2", name: "ESPN2" }, index), null);
  });
});

describe("local network affiliates", () => {

  test("a local station listing its network's full name matches the network's channel", () => {

    const index = indexGuideChannels([
      { displayNames: [ "WGALDT", "8.1 WGALDT", "NATIONAL BROADCASTING COMPANY", "8.1" ], icon: "", id: "25544" },
      { displayNames: [ "WHPDT", "21.1 WHPDT", "CBS TELEVISION NETWORK", "21.1" ], icon: "", id: "30783" },
      { displayNames: [ "WHPDT3", "21.3 WHPDT3", "THE CW TELEVISION NETWORK", "21.3" ], icon: "", id: "97889" }
    ]);

    assert.equal(matchGuideChannel({ key: "nbc", name: "NBC" }, index), "25544");
    assert.equal(matchGuideChannel({ key: "cbs", name: "CBS" }, index), "30783");
    assert.equal(matchGuideChannel({ key: "cw", name: "CW" }, index), "97889");
    assert.equal(matchGuideChannel({ key: "abc", name: "ABC" }, index), null);
  });
});

describe("programme extraction", () => {

  test("copies a mapped channel's programmes under each mTuner key, dropping ended ones", () => {

    const programmes = extractProgrammes(SAMPLE, new Map([[ "ESPN.us", [ "espn", "espn-backup" ] ]]), Date.UTC(2026, 11, 14, 12));

    assert.equal(programmes.length, 2);
    assert.match(programmes[0] ?? "", /channel="espn"/);
    assert.match(programmes[1] ?? "", /channel="espn-backup"/);
    assert.match(programmes[0] ?? "", /SportsCenter/);
  });

  test("returns nothing when no channel is mapped", () => {

    assert.deepEqual(extractProgrammes(SAMPLE, new Map(), null), []);
  });
});
