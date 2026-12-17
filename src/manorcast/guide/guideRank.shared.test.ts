/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guideRank.shared.test.ts: Tests for the order the Guide subtab's manual picker offers guide channels in.
 */

import { describe, test } from "node:test";
import type { GuideChannelOption } from "./guide.shared.ts";
import assert from "node:assert/strict";
import { rankGuideOptions } from "./guideRank.shared.ts";

const option = (id: string, name: string): GuideChannelOption => ({ id, name, sourceId: "s1" });

const OPTIONS = [
  option("pluto-1", "Pluto TV Trending Now"),
  option("59432", "NIKHD"),
  option("plex-1", "Nick Jr. Club"),
  option("pluto-2", "Pluto TV Spotlight"),
  option("60964", "MTVHD"),
  option("plex-2", "Paws & Claws"),
  option("22561", "MTVCLAS"),
  option("stirr-1", "Travel Escapes"),
  option("59303", "TRAVHD")
];

describe("guide picker order", () => {

  test("lists every guide channel A to Z when none is likely", () => {

    const names = rankGuideOptions({ key: "zzz", match: null, name: "Zzz" }, OPTIONS).map((entry) => entry.name);

    assert.deepEqual(names, [ "MTVCLAS", "MTVHD", "Nick Jr. Club", "NIKHD", "Paws & Claws", "Pluto TV Spotlight", "Pluto TV Trending Now",
      "Travel Escapes", "TRAVHD" ]);
  });

  test("puts likely matches first, then the rest A to Z", () => {

    const names = rankGuideOptions({ key: "nickjr", match: null, name: "Nick Jr." }, OPTIONS).map((entry) => entry.name);

    assert.equal(names[0], "Nick Jr. Club");
    assert.deepEqual(names.slice(1), [ "MTVCLAS", "MTVHD", "NIKHD", "Paws & Claws", "Pluto TV Spotlight", "Pluto TV Trending Now", "Travel Escapes", "TRAVHD" ]);
  });

  test("an exact name ranks above a name that only shares a word", () => {

    const names = rankGuideOptions({ key: "pawsclaws", match: null, name: "Paws & Claws" }, OPTIONS).map((entry) => entry.name);

    assert.equal(names[0], "Paws & Claws");
  });

  test("a name that holds the channel's whole name is likely", () => {

    const names = rankGuideOptions({ key: "mtv", match: null, name: "MTV" }, OPTIONS).map((entry) => entry.name);

    assert.deepEqual(names.slice(0, 2), [ "MTVCLAS", "MTVHD" ]);
  });

  test("a call sign that abbreviates the channel's name is likely", () => {

    assert.equal(rankGuideOptions({ key: "nick", match: null, name: "Nickelodeon" }, OPTIONS)[0]?.name, "NIKHD");
    assert.equal(rankGuideOptions({ key: "travel", match: null, name: "Travel Channel" }, OPTIONS)[0]?.name, "TRAVHD");
    assert.deepEqual(rankGuideOptions({ key: "nicktoons", match: null, name: "Nicktoons" }, [ ...OPTIONS, option("30420", "NIKTON") ]).slice(0, 2)
      .map((entry) => entry.name), [ "NIKTON", "NIKHD" ]);
  });

  test("the current match always comes first", () => {

    const names = rankGuideOptions({ key: "travel", match: option("stirr-1", "Travel Escapes"), name: "Travel Channel" }, OPTIONS).map((entry) => entry.name);

    assert.equal(names[0], "Travel Escapes");
  });
});
