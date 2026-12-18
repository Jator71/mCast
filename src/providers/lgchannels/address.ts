/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * address.ts: LG Channels channel addresses.
 */

import type { Nullable } from "../../types/index.ts";

/* LG Channels (lgchannels.com) is LG's free ad-supported TV service on the web. It has no working address per channel: its "copy link" button builds
 *
 *   https://lgchannels.com/?<base64 of "target=detail&chId=<channel id>&caller=linkcopy">
 *
 * but an inline script in the page's head reloads the page without the query string before the application reads it, so the link opens the default channel.
 * mTuner reads the channel id out of such a link itself and hands it to the application through the sessionStorage keys the application reads on load (see
 * tuning.ts). This file only reads addresses, so the configuration and streaming layers can ask about an LG address without importing browser code.
 */

// The site's registrable domain, and the bare address every LG tune loads.
export const LG_CHANNELS_DOMAIN = "lgchannels.com";
export const LG_CHANNELS_HOME = "https://lgchannels.com/";

// The longest channel id we accept. LG's ids seen so far are under 60 characters; the bound only keeps a garbled link from reaching the page.
const MAX_CHANNEL_ID_LENGTH = 200;

/**
 * Reports whether an address is on LG Channels.
 * @param url - Any address.
 * @returns True when the address's host is lgchannels.com or one of its subdomains.
 */
export function isLgChannelsUrl(url: string): boolean {

  const host = URL.parse(url)?.hostname.toLowerCase();

  return (host !== undefined) && ((host === LG_CHANNELS_DOMAIN) || host.endsWith("." + LG_CHANNELS_DOMAIN));
}

/**
 * Cleans a channel id: trims it, and refuses an empty one, one with control characters, or one longer than any real id.
 * @param value - A candidate channel id.
 * @returns The id, or null when it is not one.
 */
export function cleanLgChannelId(value: Nullable<string> | undefined): Nullable<string> {

  const id = value?.trim() ?? "";

  // eslint-disable-next-line no-control-regex -- A control character marks a garbled decode rather than a channel id.
  if((id === "") || (id.length > MAX_CHANNEL_ID_LENGTH) || /[\u0000-\u001f\u007f]/.test(id)) {

    return null;
  }

  return id;
}

/**
 * Reads a chId parameter from a query string, plain or base64-encoded as LG's share links carry it.
 * @param query - The query string, with or without its leading "?".
 * @returns The channel id, or null when the query carries none.
 */
function chIdFromQuery(query: string): Nullable<string> {

  const raw = query.replace(/^\?/, "");

  if(raw === "") {

    return null;
  }

  // A plain query: https://lgchannels.com/?chId=<id>.
  const plain = cleanLgChannelId(new URLSearchParams(raw).get("chId"));

  if(plain) {

    return plain;
  }

  // LG's share link: the whole query is base64 (sometimes URL-encoded, sometimes base64url) of a query string holding chId.
  let encoded: string;

  try {

    encoded = decodeURIComponent(raw);
  } catch {

    return null;
  }

  if(!/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded)) {

    return null;
  }

  const decoded = Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

  return cleanLgChannelId(new URLSearchParams(decoded).get("chId"));
}

/**
 * Reads the channel id an LG Channels address names. Accepts LG's own share link (https://lgchannels.com/?<base64>), a plain chId parameter
 * (https://lgchannels.com/?chId=<id>), and either of those after the application's hash route (https://lgchannels.com/#/?chId=<id>).
 * @param url - An address on LG Channels.
 * @returns The channel id, or null when the address is not on LG Channels or names no channel (the bare home page, for one).
 */
export function lgChannelIdFromUrl(url: string): Nullable<string> {

  const parsed = URL.parse(url);

  if(!parsed || !isLgChannelsUrl(url)) {

    return null;
  }

  const fromSearch = chIdFromQuery(parsed.search);

  if(fromSearch) {

    return fromSearch;
  }

  const hashQuery = parsed.hash.indexOf("?");

  return (hashQuery === -1) ? null : chIdFromQuery(parsed.hash.slice(hashQuery));
}

/**
 * Builds LG's own share link for a channel id, the form mTuner recommends as a channel's address because it is what LG's "copy link" button gives a person.
 * @param chId - The channel id.
 * @returns The share link.
 */
export function lgChannelsShareLink(chId: string): string {

  return LG_CHANNELS_HOME + "?" + Buffer.from("target=detail&chId=" + chId + "&caller=linkcopy", "utf8").toString("base64");
}

/**
 * How mTuner serves LG Channels: by capturing LG's web player in Chrome (capture), or by handing the player LG's own stream, with no Chrome at all
 * (passthrough). Chosen for the whole service in Settings; a channel with Force capture on is always captured.
 */
export type LgChannelsMode = "capture" | "passthrough";

// The modes, for the settings catalog.
export const LG_CHANNELS_MODES: readonly LgChannelsMode[] = [ "capture", "passthrough" ];

/**
 * Reads the channel id a channel names: from its address, else from its Channel Selector (an id, or a share link).
 * @param channel - The channel's address and Channel Selector.
 * @param channel.channelSelector - The channel's Channel Selector, if any.
 * @param channel.url - The channel's address.
 * @returns The channel id, or null when the channel is not on LG Channels or names no channel.
 */
export function lgChannelIdForChannel(channel: { readonly channelSelector?: string; readonly url: string }): Nullable<string> {

  if(!isLgChannelsUrl(channel.url)) {

    return null;
  }

  const selector = channel.channelSelector;

  return lgChannelIdFromUrl(channel.url) ?? ((selector === undefined) ? null : (lgChannelIdFromUrl(selector) ?? cleanLgChannelId(selector)));
}
