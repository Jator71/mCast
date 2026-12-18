/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * xmltv.ts: Reading and writing XMLTV for mTuner's guide data: decoding a download, listing its channels, lifting its programmes for the channels mTuner maps and
 * matching mTuner's channels to the channels a source lists.
 */

import type { Nullable } from "../../types/common.shared.ts";
import { gunzipSync } from "node:zlib";

/* XMLTV files run from a few hundred kilobytes to well over a hundred megabytes, so they are read with a scan of their elements rather than a full XML tree:
 * every element mTuner reads (channel, display-name, icon and programme) is flat, and a programme is copied through whole with only its channel attribute
 * rewritten, so nothing inside it needs to be understood.
 */

/**
 * A channel an XMLTV file lists.
 */
export interface XmltvChannel {

  // Its display names, in the file's order.
  readonly displayNames: readonly string[];

  // Its icon URL, or an empty string when it has none.
  readonly icon: string;

  // Its id, which its programmes name.
  readonly id: string;
}

/**
 * What one scan of an XMLTV file read.
 */
export interface XmltvSummary {

  readonly channels: readonly XmltvChannel[];
  readonly programmeCount: number;
}

/**
 * An mTuner channel as matching reads it.
 */
export interface MatchCandidate {

  readonly guideTitle?: string;
  readonly key: string;
  readonly name?: string;
  readonly stationId?: string;
}

const CHANNEL_PATTERN = /<channel\b([^>]*?)(?:\/>|>([\s\S]*?)<\/channel>)/g;
const DISPLAY_NAME_PATTERN = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g;
const ICON_PATTERN = /<icon\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const PROGRAMME_PATTERN = /<programme\b([^>]*?)(?:\/>|>[\s\S]*?<\/programme>)/g;
const CHANNEL_ATTRIBUTE_PATTERN = /\bchannel\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const ID_ATTRIBUTE_PATTERN = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const STOP_ATTRIBUTE_PATTERN = /\bstop\s*=\s*(?:"([^"]*)"|'([^']*)')/;

// The words a channel name may end with that say nothing about which channel it is.
const TRAILING_WORDS: ReadonlySet<string> = new Set([ "channel", "east", "hd", "network", "tv", "us", "usa" ]);

// The full network names Gracenote-based guides list among a local station's display names, normalized, and the network each stands for.
const NETWORK_AFFILIATIONS: ReadonlyMap<string, string> = new Map([
  [ "americanbroadcastingcompany", "abc" ], [ "cbstelevision", "cbs" ], [ "foxentertainment", "fox" ], [ "nationalbroadcastingcompany", "nbc" ],
  [ "publicbroadcastingservice", "pbs" ], [ "thecwtelevision", "cw" ]
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: "&", apos: "'", gt: ">", lt: "<", quot: "\"" };

/**
 * Decodes a downloaded or uploaded guide into text, unpacking it first when it is gzip, and refuses one that is not XMLTV.
 * @param bytes - The file's bytes.
 * @returns The XMLTV text.
 * @throws An Error with a sentence a person can read when the file is not XMLTV.
 */
export function decodeXmltv(bytes: Uint8Array): string {

  const raw = ((bytes[0] === 0x1f) && (bytes[1] === 0x8b)) ? gunzipSync(bytes) : bytes;
  const head = Buffer.from(raw.subarray(0, 512)).toString("latin1");
  const latin1 = /<\?xml[^>]*encoding\s*=\s*["'](?:iso-8859-1|latin-?1|windows-1252)["']/i.test(head);
  const text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString(latin1 ? "latin1" : "utf8");

  if(!/<tv[\s>]/.test(text.slice(0, 65536))) {

    throw new Error("The file is not XMLTV guide data (no <tv> element)");
  }

  return text;
}

/**
 * Replaces the XML entities in a text with the characters they stand for.
 * @param text - The text.
 * @returns The text with its entities resolved.
 */
export function unescapeXml(text: string): string {

  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {

    if(entity.startsWith("#x") || entity.startsWith("#X")) {

      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }

    if(entity.startsWith("#")) {

      return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    }

    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

/**
 * Escapes a text for an XML attribute or element.
 * @param text - The text.
 * @returns The escaped text.
 */
export function escapeXml(text: string): string {

  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

// Reads one quoted attribute's value from an element's attribute text.
function readAttribute(attributes: string, pattern: RegExp): Nullable<string> {

  const found = pattern.exec(attributes);

  return found ? unescapeXml(found[1] ?? found[2] ?? "") : null;
}

/**
 * Lists the channels an XMLTV text names and counts its programmes.
 * @param xml - The XMLTV text.
 * @returns The channels and the programme count.
 */
export function summarizeXmltv(xml: string): XmltvSummary {

  const channels: XmltvChannel[] = [];
  const seen = new Set<string>();

  for(const found of xml.matchAll(CHANNEL_PATTERN)) {

    const id = readAttribute(found[1] ?? "", ID_ATTRIBUTE_PATTERN);

    if(!id || seen.has(id)) {

      continue;
    }

    seen.add(id);

    const body = found[2] ?? "";
    const displayNames = [...body.matchAll(DISPLAY_NAME_PATTERN)].map((name) => unescapeXml((name[1] ?? "").trim())).filter((name) => name.length > 0);
    const icon = ICON_PATTERN.exec(body);

    channels.push({ displayNames, icon: icon ? unescapeXml(icon[1] ?? icon[2] ?? "") : "", id });
  }

  let programmeCount = 0;

  for(const _found of xml.matchAll(PROGRAMME_PATTERN)) {

    programmeCount++;
  }

  return { channels, programmeCount };
}

/**
 * Reads an XMLTV time ("20261214180000 +0000", the offset optional and UTC when absent) as epoch milliseconds.
 * @param value - The time.
 * @returns The time in epoch milliseconds, or null when it cannot be read.
 */
export function parseXmltvTime(value: string): Nullable<number> {

  const found = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?\s*(?:([+-])(\d{2}):?(\d{2}))?/.exec(value.trim());

  if(!found) {

    return null;
  }

  const [ , year, month, day, hour = "0", minute = "0", second = "0", sign, offsetHours = "0", offsetMinutes = "0" ] = found;
  const utc = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  const offset = ((Number(offsetHours) * 60) + Number(offsetMinutes)) * 60000;

  return (sign === "-") ? (utc + offset) : (utc - offset);
}

/**
 * Lifts the programmes of the guide channels mTuner maps out of an XMLTV text, each with its channel attribute rewritten to the mTuner channel it guides. A
 * guide channel two mTuner channels map is copied once for each. Programmes that ended before the cutoff are left out.
 * @param xml - The XMLTV text.
 * @param targets - Each guide channel id and the mTuner channel keys it guides.
 * @param cutoff - The epoch milliseconds before which an ended programme is dropped, or null to keep every programme.
 * @returns The programme elements, in the file's order.
 */
export function extractProgrammes(xml: string, targets: ReadonlyMap<string, readonly string[]>, cutoff: Nullable<number>): string[] {

  const programmes: string[] = [];

  if(targets.size === 0) {

    return programmes;
  }

  for(const found of xml.matchAll(PROGRAMME_PATTERN)) {

    const attributes = found[1] ?? "";
    const channel = readAttribute(attributes, CHANNEL_ATTRIBUTE_PATTERN);
    const keys = (channel === null) ? undefined : targets.get(channel);

    if(!keys) {

      continue;
    }

    if(cutoff !== null) {

      const stop = readAttribute(attributes, STOP_ATTRIBUTE_PATTERN);
      const stopAt = (stop === null) ? null : parseXmltvTime(stop);

      if((stopAt !== null) && (stopAt < cutoff)) {

        continue;
      }
    }

    const element = found[0];

    for(const key of keys) {

      programmes.push(element.replace(CHANNEL_ATTRIBUTE_PATTERN, "channel=\"" + escapeXml(key) + "\""));
    }
  }

  return programmes;
}

/**
 * Normalizes a channel name for matching: lowercase, "&" read as "and", trailing words HD, East, US, Channel, Network and TV dropped while another word stays,
 * then every character but letters and digits dropped.
 * @param name - The name.
 * @returns The normalized name, empty when nothing is left.
 */
export function normalizeChannelName(name: string): string {

  const words = name.toLowerCase().replace(/&/g, " and ").replace(/\+/g, " plus ").split(/[^a-z0-9]+/).filter((word) => word.length > 0);

  while((words.length > 1) && TRAILING_WORDS.has(words.at(-1) ?? "")) {

    words.pop();
  }

  return words.join("");
}

/**
 * Finds the guide channel that matches an mTuner channel, reading in order: a guide id equal to the channel's key, its Gracenote station id or a guide id that
 * holds the station id as a token, then a display name equal to the channel's guide title or name after normalizing.
 * @param candidate - The mTuner channel.
 * @param index - The lookup built by indexGuideChannels for one source.
 * @returns The guide channel's id, or null when none matches.
 */
export function matchGuideChannel(candidate: MatchCandidate, index: GuideIndex): Nullable<string> {

  const byKey = index.byId.get(candidate.key.toLowerCase());

  if(byKey) {

    return byKey;
  }

  if(candidate.stationId) {

    const station = index.byId.get(candidate.stationId.toLowerCase()) ?? index.byToken.get(candidate.stationId.toLowerCase());

    if(station) {

      return station;
    }
  }

  for(const name of [ candidate.guideTitle, candidate.name ]) {

    const normal = name ? normalizeChannelName(name) : "";
    const found = normal ? index.byName.get(normal) : undefined;

    if(found) {

      return found;
    }
  }

  return null;
}

/**
 * The lookups matching reads for one source.
 */
export interface GuideIndex {

  readonly byId: ReadonlyMap<string, string>;
  readonly byName: ReadonlyMap<string, string>;
  readonly byToken: ReadonlyMap<string, string>;
}

/**
 * Builds the lookups matching reads from the channels one source lists. Where two channels share a name or token, the first one the file lists wins.
 * @param channels - The channels.
 * @returns The lookups.
 */
export function indexGuideChannels(channels: readonly XmltvChannel[]): GuideIndex {

  const byId = new Map<string, string>();
  const byName = new Map<string, string>();
  const byToken = new Map<string, string>();

  for(const channel of channels) {

    const id = channel.id.toLowerCase();

    if(!byId.has(id)) {

      byId.set(id, channel.id);
    }

    // Schedules Direct and the grabbers built on it name a channel "I<station id>.json.schedulesdirect.org", so a token of an I and digits also stands for the
    // digits alone, the Gracenote station id.
    for(const token of id.split(/[^a-z0-9]+/).flatMap((part) => (/^i\d+$/.test(part) ? [ part, part.slice(1) ] : [part]))) {

      if((token.length > 0) && !byToken.has(token)) {

        byToken.set(token, channel.id);
      }
    }

    // XMLTV generators often put the call sign or the station number among the display names, so each one is a token as well as a name. A local station
    // whose display names include its network's full name also stands for the network itself, so ABC, CBS, NBC, FOX, PBS and The CW find the local affiliate.
    for(const displayName of channel.displayNames) {

      const normal = normalizeChannelName(displayName);

      for(const name of [ normal, NETWORK_AFFILIATIONS.get(normal) ?? "" ]) {

        if(name && !byName.has(name)) {

          byName.set(name, channel.id);
        }
      }

      const token = displayName.trim().toLowerCase();

      if(/^[a-z0-9]+$/.test(token) && !byToken.has(token)) {

        byToken.set(token, channel.id);
      }
    }
  }

  return { byId, byName, byToken };
}
