/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * passthrough.ts: LG Channels passthrough: a channel id to LG's own stream address, with no Chrome.
 */

import { LOG, formatError, timeoutSignal } from "../../utils/index.ts";
import type { Nullable } from "../../types/index.ts";
import { inflateSync } from "node:zlib";
import { randomUUID } from "node:crypto";

/* LG Channels' web application reads its lineup from LG's API: GET https://api.lgchannels.com/api/v1.0/schedulelist, optionally with ?channelId=<id> for one
 * channel, with three headers naming the country, the language and the device type. The answer is JSON, sent either plain or as base64 of zlib-deflated JSON.
 * Each channel in it carries mediaStaticUrl, the address of its unencrypted HLS stream (most are on Amagi), with [MACRO] placeholders the player fills in with
 * ad-targeting values before playing it. LG's own player leaves most of them empty and fills a handful (application name, country, device type, user agent, a
 * device id and so on); we fill the same handful with values of our own and empty the rest.
 *
 * Passthrough hands that address to the client (an HLS redirect), or relays it through FFmpeg as MPEG-TS for an HDHomeRun client, so an LG channel costs no
 * Chrome tab, no capture and no encode. The resolved address is cached for a while so a client that reconnects does not ask LG again each time.
 */

// LG's lineup API, and the headers its web application sends with every request.
const LG_SCHEDULE_URL = "https://api.lgchannels.com/api/v1.0/schedulelist";
const LG_API_HEADERS: Readonly<Record<string, string>> = { "X-Device-Country": "US", "X-Device-Language": "en", "X-Device-Type": "WEB" };

// The user agent passthrough presents to LG's API and its stream hosts: desktop Chrome on Windows, as a person watching on lgchannels.com would.
export const LG_PASSTHROUGH_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";

// How long a resolved stream address is reused, and how long one request to LG's API may take.
const STREAM_URL_CACHE_MS = 600000;
const API_TIMEOUT_MS = 8000;

// One device id for the life of the process, as one browser would keep one.
const DEVICE_ID = randomUUID();

/**
 * The fetch passthrough uses, narrowed to what it calls, so tests can hand in their own.
 */
export type PassthroughFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number;
  text: () => Promise<string>; url: string; }>;

/**
 * Decodes an answer from LG's API: plain JSON, or base64 of zlib-deflated JSON.
 * @param body - The answer's text.
 * @returns The decoded value.
 * @throws When the text is neither.
 */
export function decodeLgApiBody(body: string): unknown {

  const text = body.trim();

  if(text.startsWith("{") || text.startsWith("[")) {

    return JSON.parse(text) as unknown;
  }

  return JSON.parse(inflateSync(Buffer.from(text.replace(/^"|"$/g, ""), "base64")).toString("utf8")) as unknown;
}

/**
 * Finds a channel's stream address template in a decoded lineup.
 * @param lineup - The decoded answer of the schedulelist API.
 * @param chId - The channel id.
 * @returns The channel's mediaStaticUrl, macros unfilled, or null when the lineup does not carry the channel or it has no address.
 */
export function findLgStreamTemplate(lineup: unknown, chId: string): Nullable<string> {

  const categories = (lineup as Nullable<{ categories?: unknown }>)?.categories;

  if(!Array.isArray(categories)) {

    return null;
  }

  for(const category of categories as { channels?: unknown }[]) {

    if(!Array.isArray(category.channels)) {

      continue;
    }

    for(const channel of category.channels as { channelId?: unknown; mediaStaticUrl?: unknown }[]) {

      if((channel.channelId === chId) && (typeof channel.mediaStaticUrl === "string") && /^https:\/\//i.test(channel.mediaStaticUrl)) {

        return channel.mediaStaticUrl;
      }
    }
  }

  return null;
}

/**
 * Fills the [MACRO] placeholders of a stream address template: the handful LG's web player fills, with the values a desktop browser in the US would give, and
 * every other placeholder emptied.
 * @param template - The mediaStaticUrl.
 * @param deviceId - The device id to send.
 * @param userAgent - The user agent to send.
 * @returns The playable address.
 */
export function fillLgStreamMacros(template: string, deviceId: string = DEVICE_ID, userAgent: string = LG_PASSTHROUGH_USER_AGENT): string {

  const values: Readonly<Record<string, string>> = {

    APP_NAME: "lgchannels_web",
    CONTENT_LIVE: "1",
    COUNTRY: "US",
    DEVICE_ID: encodeURIComponent(deviceId),
    DEVICE_TYPE: encodeURIComponent("Personal Computer"),
    DNS: "0",
    IP: "0.0.0.0",
    LMT: "0",
    NONCE: "0",
    UA: encodeURIComponent(userAgent),
    URL: encodeURIComponent("https://lgchannels.com")
  };

  return template.replace(/\[([A-Za-z_]+)\]/g, (_match, name: string) => values[name.toUpperCase()] ?? "");
}

// Resolved addresses by channel id, with the time each was resolved, and the lookups in flight so simultaneous requests ask LG once.
const resolved = new Map<string, { at: number; url: string }>();
const inFlight = new Map<string, Promise<Nullable<string>>>();

/**
 * Resolves an LG channel id to its playable stream address through LG's API, reusing an address resolved in the last ten minutes.
 * @param chId - The channel id.
 * @param deps - The fetch and the clock, for tests.
 * @param deps.fetch - The fetch to call.
 * @param deps.now - The current time in milliseconds.
 * @returns The address, or null when LG does not list the channel or could not be reached.
 */
export async function resolveLgStreamUrl(chId: string, deps: { fetch?: PassthroughFetch; now?: () => number } = {}): Promise<Nullable<string>> {

  const now = deps.now ?? Date.now;
  const cached = resolved.get(chId);

  if(cached && ((now() - cached.at) < STREAM_URL_CACHE_MS)) {

    return cached.url;
  }

  let lookup = inFlight.get(chId);

  if(!lookup) {

    lookup = lookUpStreamUrl(chId, deps.fetch ?? globalThis.fetch).finally(() => inFlight.delete(chId));
    inFlight.set(chId, lookup);
  }

  const url = await lookup;

  if(url) {

    resolved.set(chId, { at: now(), url });
  }

  return url;
}

/**
 * Asks LG's API for one channel and fills its address.
 * @param chId - The channel id.
 * @param fetchImpl - The fetch to call.
 * @returns The address, or null when LG does not list the channel or could not be reached.
 */
async function lookUpStreamUrl(chId: string, fetchImpl: PassthroughFetch): Promise<Nullable<string>> {

  const bound = timeoutSignal(API_TIMEOUT_MS);

  try {

    const response = await fetchImpl(LG_SCHEDULE_URL + "?channelId=" + encodeURIComponent(chId),
      { headers: { ...LG_API_HEADERS, "User-Agent": LG_PASSTHROUGH_USER_AGENT }, signal: bound.signal });

    if(!response.ok) {

      LOG.warn("LG Channels' lineup could not be read for %s: HTTP %s.", chId, String(response.status));

      return null;
    }

    const template = findLgStreamTemplate(decodeLgApiBody(await response.text()), chId);

    if(!template) {

      LOG.warn("LG Channels does not list a stream for channel %s.", chId);

      return null;
    }

    return fillLgStreamMacros(template);
  } catch(error) {

    LOG.warn("LG Channels' lineup could not be read for %s: %s.", chId, formatError(error));

    return null;
  } finally {

    bound.cancel();
  }
}

/**
 * Picks the variant an MPEG-TS relay reads from an HLS master playlist: the highest bandwidth. A playlist with separate audio renditions, or one that is not a
 * master playlist, is read whole, so FFmpeg gets the address it was given.
 * @param playlist - The playlist's text.
 * @param baseUrl - The playlist's own address, after any redirect, which relative variant addresses resolve against.
 * @returns The variant's address, or null to read the playlist as it is.
 */
export function pickLgVariantUrl(playlist: string, baseUrl: string): Nullable<string> {

  if(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI=/i.test(playlist)) {

    return null;
  }

  const lines = playlist.split(/\r?\n/).map((line) => line.trim());
  let best: Nullable<{ bandwidth: number; uri: string }> = null;

  for(let index = 0; index < lines.length; index++) {

    const line = lines[index] ?? "";

    if(!line.startsWith("#EXT-X-STREAM-INF:")) {

      continue;
    }

    const uri = lines.slice(index + 1).find((next) => (next !== "") && !next.startsWith("#"));
    const bandwidth = Number(/[:,]BANDWIDTH=(\d+)/i.exec(line)?.[1] ?? "0");

    if(uri && (!best || (bandwidth > best.bandwidth))) {

      best = { bandwidth, uri };
    }
  }

  return best ? (URL.parse(best.uri, baseUrl)?.href ?? null) : null;
}

/**
 * Rewrites every address in an HLS playlist as an absolute one, resolved against the playlist's own address: the variant and segment lines, and the URI="..."
 * attributes of tags such as #EXT-X-MEDIA, #EXT-X-KEY and #EXT-X-MAP. A playlist served from mTuner's address then still points at LG's hosts.
 * @param playlist - The playlist's text.
 * @param baseUrl - The playlist's own address, after any redirect.
 * @returns The playlist with absolute addresses.
 */
export function absolutizeHlsPlaylist(playlist: string, baseUrl: string): string {

  const absolute = (uri: string): string => URL.parse(uri, baseUrl)?.href ?? uri;

  return playlist.split(/\r?\n/).map((line) => {

    const trimmed = line.trim();

    if(trimmed === "") {

      return trimmed;
    }

    if(trimmed.startsWith("#")) {

      return trimmed.replace(/URI="([^"]*)"/g, (_match, uri: string) => "URI=\"" + absolute(uri) + "\"");
    }

    return absolute(trimmed);
  }).join("\n");
}

/**
 * Fetches an LG stream's playlist, following its redirects.
 * @param streamUrl - The stream's address.
 * @param fetchImpl - The fetch to call.
 * @returns The playlist's text and its final address, or null when it could not be read or is not an HLS playlist.
 */
export async function fetchLgPlaylist(streamUrl: string, fetchImpl: PassthroughFetch = globalThis.fetch): Promise<Nullable<{ text: string; url: string }>> {

  const bound = timeoutSignal(API_TIMEOUT_MS);

  try {

    const response = await fetchImpl(streamUrl, { headers: { "User-Agent": LG_PASSTHROUGH_USER_AGENT }, signal: bound.signal });

    if(!response.ok) {

      LOG.warn("LG Channels' stream answered HTTP %s.", String(response.status));

      return null;
    }

    const text = await response.text();

    if(!text.trimStart().startsWith("#EXTM3U")) {

      LOG.warn("LG Channels' stream did not answer with an HLS playlist.");

      return null;
    }

    return { text, url: response.url || streamUrl };
  } catch(error) {

    LOG.warn("Could not read LG Channels' stream: %s.", formatError(error));

    return null;
  } finally {

    bound.cancel();
  }
}

/**
 * Resolves the address an MPEG-TS relay reads: the best variant of the stream's master playlist, or the stream's own address when it has no variant to pick or
 * could not be read.
 * @param streamUrl - The stream's address.
 * @param fetchImpl - The fetch to call.
 * @returns The address to read.
 */
export async function resolveLgRelayUrl(streamUrl: string, fetchImpl: PassthroughFetch = globalThis.fetch): Promise<string> {

  const playlist = await fetchLgPlaylist(streamUrl, fetchImpl);

  return (playlist ? pickLgVariantUrl(playlist.text, playlist.url) : null) ?? streamUrl;
}

/**
 * Clears the address cache, for tests.
 */
export function resetLgPassthroughForTests(): void {

  resolved.clear();
  inFlight.clear();
}
