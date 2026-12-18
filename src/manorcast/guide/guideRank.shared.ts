/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guideRank.shared.ts: The order the Guide subtab's manual picker offers guide channels in for one mTuner channel: its current match, then the likely matches
 * by how closely their names fit, then every other guide channel A to Z.
 */

import type { GuideChannelOption } from "./guide.shared.ts";
import type { Nullable } from "../../types/common.shared.ts";

// Words that say nothing about which channel a name is.
const NOISE_WORDS: ReadonlySet<string> = new Set([ "channel", "east", "hd", "network", "pacific", "the", "tv", "us", "usa", "west" ]);

/**
 * Splits a name into its lowercase words, "&" read as "and" and "+" as "plus".
 * @param text - The name.
 * @returns The words.
 */
function wordsOf(text: string): string[] {

  return text.toLowerCase().replace(/&/g, " and ").replace(/\+/g, " plus ").split(/[^a-z0-9]+/).filter((word) => word.length > 0);
}

// The words of a name that identify it, noise left out.
function keyWords(text: string): string[] {

  return wordsOf(text).filter((word) => !NOISE_WORDS.has(word));
}

/**
 * Reports whether a call sign abbreviates a name given as its words: it starts with the name's first letter, its letters appear in the name in order, and its
 * last letter falls in the name's last word, so NIKHD abbreviates Nickelodeon but not Nick Jr.
 * @param callSign - The call sign, lowercase.
 * @param words - The name's words, lowercase.
 * @returns True when it does.
 */
function abbreviates(callSign: string, words: readonly string[]): boolean {

  const name = words.join("");
  const lastWordStart = name.length - (words.at(-1)?.length ?? 0);

  if((name.length === 0) || !name.startsWith(callSign.charAt(0))) {

    return false;
  }

  let at = 0;

  for(const letter of callSign) {

    at = name.indexOf(letter, at) + 1;

    if(at === 0) {

      return false;
    }
  }

  return (at - 1) >= lastWordStart;
}

/**
 * Scores how likely a guide channel is to be an mTuner channel's guide: an id or name equal to the channel's key or name scores highest, a name that holds
 * the other's whole name next, then a call sign that abbreviates the name (a longer one first), then each word of three or more letters the two share. Zero means not
 * likely. The containment check reads the channel's whole name, noise words included, so Travel Channel does not take Travel Escapes as likely.
 * @param channel - The mTuner channel's key and name.
 * @param channel.key - The key.
 * @param channel.name - The name.
 * @param option - The guide channel.
 * @returns The score.
 */
export function scoreGuideOption(channel: { readonly key: string; readonly name: string }, option: GuideChannelOption): number {

  const channelWords = keyWords(channel.name);
  const channelJoined = channelWords.join("") || wordsOf(channel.name).join("");
  const channelFull = wordsOf(channel.name).join("");
  const optionWords = [ ...keyWords(option.name), ...keyWords(option.id) ];
  const optionJoined = keyWords(option.name).join("");
  const key = channel.key.toLowerCase();
  let score = 0;

  if((option.id.toLowerCase() === key) || (optionJoined === key) || ((channelJoined.length > 0) && (optionJoined === channelJoined))) {

    score += 100;
  } else if((channelFull.length >= 3) && (optionJoined.length >= 3) && (optionJoined.includes(channelFull) || channelFull.includes(optionJoined))) {

    score += 50;
  }

  // A guide that names a channel by its call sign (NIKHD, NICJRHD, TNCK) spells an abbreviation of the name: the call sign, less a trailing HD, starts with the
  // name's first letter and its letters appear in the name in order.
  const callSign = (optionWords.length > 0) && (wordsOf(option.name).length === 1) ? (wordsOf(option.name)[0] ?? "").replace(/hd$/, "") : "";

  if((score === 0) && (callSign.length >= 3) && abbreviates(callSign, (channelWords.length > 0) ? channelWords : wordsOf(channel.name))) {

    score += 60 + callSign.length;
  }

  const shared = new Set(channelWords.filter((word) => (word.length >= 3) && optionWords.includes(word)));

  return score + (shared.size * 10);
}

/**
 * Compares two guide channels A to Z by name, then by id.
 * @param a - One guide channel.
 * @param b - The other.
 * @returns The order.
 */
export function compareGuideOptions(a: GuideChannelOption, b: GuideChannelOption): number {

  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id) || a.sourceId.localeCompare(b.sourceId);
}

/**
 * Orders the guide channels for one mTuner channel's picker: the channel's current match first, then the likely matches from most to least likely, then every
 * other guide channel A to Z.
 * @param channel - The mTuner channel's key, name and current match.
 * @param channel.key - The key.
 * @param channel.match - The guide channel it takes its guide from now, or null.
 * @param channel.name - The name.
 * @param options - Every guide channel.
 * @returns The guide channels in the picker's order.
 */
export function rankGuideOptions(channel: { readonly key: string; readonly match: Nullable<GuideChannelOption>; readonly name: string },
  options: readonly GuideChannelOption[]): GuideChannelOption[] {

  const isCurrent = (option: GuideChannelOption): boolean => (channel.match !== null) && (option.id === channel.match.id) &&
    (option.sourceId === channel.match.sourceId);
  const scored = options.map((option) => ({ option, score: isCurrent(option) ? Number.MAX_SAFE_INTEGER : scoreGuideOption(channel, option) }));
  const likely = scored.filter((entry) => entry.score > 0).sort((a, b) => (b.score - a.score) || compareGuideOptions(a.option, b.option));
  const rest = scored.filter((entry) => entry.score === 0).map((entry) => entry.option).sort(compareGuideOptions);

  return [ ...likely.map((entry) => entry.option), ...rest ];
}
