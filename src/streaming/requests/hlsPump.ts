/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * hlsPump.ts: Reads a live HLS media playlist in Node and writes its segments, in order, to a stream.
 */

import { LOG, formatError, timeoutSignal } from "../../utils/index.ts";
import type { Nullable } from "../../types/index.ts";
import type { Writable } from "node:stream";
import { systemClock } from "homebridge-plugin-utils";

/* mTuner: FFmpeg's own HLS reader refuses some services' streams ("Invalid data found when processing input" on LG Channels' Amagi streams, which VLC and Node read
 * without trouble). So the LG Channels MPEG-TS copy reads the stream here instead: it polls the media playlist, downloads each new segment once, and writes the
 * segments in order to FFmpeg's stdin, where FFmpeg only remuxes. It starts a few segments behind the live edge, as players do, and stops when the destination
 * closes, the caller aborts, or the playlist stays unreadable.
 */

// How many segments behind the live edge the pump starts.
const START_SEGMENTS_BEHIND = 3;

// How many reads in a row may fail before the pump gives up.
const MAX_CONSECUTIVE_FAILURES = 5;

// How long one playlist or segment request may take.
const REQUEST_TIMEOUT_MS = 15000;

/**
 * A media playlist as the pump reads it.
 */
export interface MediaPlaylist {

  // Whether the playlist ends (a finished stream rather than a live one).
  ended: boolean;

  // The initialization segment's address, for an fMP4 stream, or null.
  initUrl: Nullable<string>;

  // The segments' absolute addresses with their media sequence numbers, in order.
  segments: { sequence: number; url: string }[];

  // The target duration in seconds.
  targetDuration: number;

  // The variants a master playlist lists, absolute, highest bandwidth first; empty for a media playlist.
  variants: string[];
}

/**
 * Parses an HLS playlist: a media playlist's segments, or a master playlist's variants.
 * @param text - The playlist's text.
 * @param baseUrl - The playlist's own address, after any redirect.
 * @returns The playlist.
 */
export function parseMediaPlaylist(text: string, baseUrl: string): MediaPlaylist {

  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const absolute = (uri: string): string => URL.parse(uri, baseUrl)?.href ?? uri;
  const playlist: MediaPlaylist = { ended: false, initUrl: null, segments: [], targetDuration: 6, variants: [] };
  const variants: { bandwidth: number; url: string }[] = [];
  let sequence = 0;
  let pendingSegment = false;
  let pendingVariant: Nullable<number> = null;

  for(const line of lines) {

    if(line.startsWith("#EXT-X-TARGETDURATION:")) {

      playlist.targetDuration = Number(line.slice(22)) || playlist.targetDuration;
    } else if(line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {

      sequence = Number(line.slice(22)) || 0;
    } else if(line.startsWith("#EXT-X-MAP:")) {

      const uri = /URI="([^"]*)"/.exec(line)?.[1];

      playlist.initUrl = uri ? absolute(uri) : null;
    } else if(line.startsWith("#EXT-X-ENDLIST")) {

      playlist.ended = true;
    } else if(line.startsWith("#EXTINF:")) {

      pendingSegment = true;
    } else if(line.startsWith("#EXT-X-STREAM-INF:")) {

      pendingVariant = Number(/[:,]BANDWIDTH=(\d+)/i.exec(line)?.[1] ?? "0");
    } else if(!line.startsWith("#")) {

      if(pendingVariant !== null) {

        variants.push({ bandwidth: pendingVariant, url: absolute(line) });
        pendingVariant = null;
      } else if(pendingSegment) {

        playlist.segments.push({ sequence, url: absolute(line) });
        sequence++;
        pendingSegment = false;
      }
    }
  }

  playlist.variants = variants.toSorted((a, b) => b.bandwidth - a.bandwidth).map((variant) => variant.url);

  return playlist;
}

/**
 * Options for pumping a live HLS stream.
 */
export interface HlsPumpOptions {

  // The fetch to call, for tests.
  fetch?: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

  // A label for log lines.
  label: string;

  // Ends the pump when aborted.
  signal: AbortSignal;

  // The playlist address: a master playlist (its highest-bandwidth variant is read) or a media playlist.
  url: string;

  // The user agent to send.
  userAgent: string;

  // Waits between playlist reads, for tests.
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Waits for a time, or until the signal aborts.
 * @param ms - The time in milliseconds.
 * @param signal - Ends the wait early.
 */
async function sleep(ms: number, signal: AbortSignal): Promise<void> {

  await systemClock.delay(ms, { signal }).catch(() => undefined);
}

/**
 * Writes a chunk, waiting for the destination to drain when it asks.
 * @param destination - The destination.
 * @param chunk - The bytes.
 * @param signal - Ends the wait early.
 */
async function write(destination: Writable, chunk: Buffer, signal: AbortSignal): Promise<void> {

  if(destination.write(chunk) || signal.aborted) {

    return;
  }

  await new Promise<void>((resolve) => {

    const done = (): void => {

      destination.off("drain", done);
      destination.off("close", done);
      resolve();
    };

    destination.on("drain", done);
    destination.on("close", done);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Pumps a live HLS stream's segments, in order, into a destination until the signal aborts, the destination closes, the stream ends, or reads keep failing.
 * @param destination - Where the segment bytes go (FFmpeg's stdin).
 * @param options - The stream and how to read it.
 * @returns The reason the pump stopped.
 */
export async function pumpHls(destination: Writable, options: HlsPumpOptions): Promise<"aborted" | "ended" | "failed"> {

  const { label, signal, userAgent } = options;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const wait = options.wait ?? sleep;

  const get = async (url: string): Promise<{ body: Buffer; url: string }> => {

    const bound = timeoutSignal(REQUEST_TIMEOUT_MS);

    try {

      const response = await fetchImpl(url, { headers: { "User-Agent": userAgent }, signal: AbortSignal.any([ signal, bound.signal ]) });

      if(!response.ok) {

        throw new Error("HTTP " + String(response.status) + " from " + new URL(url).host);
      }

      return { body: Buffer.from(await response.arrayBuffer()), url: response.url || url };
    } finally {

      bound.cancel();
    }
  };

  let playlistUrl = options.url;
  let nextSequence: Nullable<number> = null;
  let initSent = false;
  let failures = 0;

  const stopped = (): boolean => signal.aborted || destination.destroyed;

  while(!stopped()) {

    let playlist: MediaPlaylist;

    try {

      // eslint-disable-next-line no-await-in-loop -- Each read follows the last.
      const answer = await get(playlistUrl);

      playlist = parseMediaPlaylist(answer.body.toString("utf8"), answer.url);

      // A master playlist: read its best variant from here on.
      if(playlist.variants.length > 0) {

        playlistUrl = playlist.variants[0] ?? playlistUrl;

        continue;
      }

      playlistUrl = answer.url;

      if(!initSent && playlist.initUrl) {

        // eslint-disable-next-line no-await-in-loop -- The initialization segment goes first.
        await write(destination, (await get(playlist.initUrl)).body, signal);
        initSent = true;
      }

      nextSequence ??= playlist.segments.at(-Math.min(START_SEGMENTS_BEHIND, playlist.segments.length))?.sequence ?? 0;

      // A playlist whose numbering started over (a restarted stream) is followed from its new numbers.
      const last = playlist.segments.at(-1);

      if(last && ((last.sequence + START_SEGMENTS_BEHIND + 10) < nextSequence)) {

        nextSequence = playlist.segments.at(-Math.min(START_SEGMENTS_BEHIND, playlist.segments.length))?.sequence ?? last.sequence;
      }

      for(const segment of playlist.segments) {

        if((segment.sequence < nextSequence) || stopped()) {

          continue;
        }

        // eslint-disable-next-line no-await-in-loop -- Segments go in order.
        await write(destination, (await get(segment.url)).body, signal);
        nextSequence = segment.sequence + 1;
      }

      failures = 0;
    } catch(error) {

      if(stopped()) {

        break;
      }

      failures++;
      LOG.warn("LG Channels relay for %s could not read the stream (%s of %s): %s.", label, String(failures), String(MAX_CONSECUTIVE_FAILURES), formatError(error));

      if(failures >= MAX_CONSECUTIVE_FAILURES) {

        return "failed";
      }

      // eslint-disable-next-line no-await-in-loop -- A pause before trying again.
      await wait(2000, signal);

      continue;
    }

    if(playlist.ended) {

      return "ended";
    }

    // eslint-disable-next-line no-await-in-loop -- A live playlist is read again after about half a target duration.
    await wait(Math.max(1000, (playlist.targetDuration * 1000) / 2), signal);
  }

  return "aborted";
}
