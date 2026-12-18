/* Copyright(C) 2026, mCast contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * lgPassthrough.ts: Serving an LG Channels channel in passthrough mode: an HLS redirect, or an FFmpeg copy to MPEG-TS.
 */

import { LG_PASSTHROUGH_USER_AGENT, resolveLgRelayUrl, resolveLgStreamUrl } from "../../providers/lgchannels/passthrough.ts";
import { LOG, formatError, resolveFFmpegPath, spawnFFmpegWithArgs } from "../../utils/index.ts";
import type { Request, Response } from "express";
import type { Nullable } from "../../types/index.ts";
import type { TuneSources } from "./hls.ts";
import { lgChannelIdForChannel } from "../../providers/lgchannels/address.ts";

/* In passthrough mode (Settings > LG Channels Mode), a request for a channel whose first source is on LG Channels never reaches Chrome. An HLS request is
 * redirected to LG's own stream, so the client plays it directly. An MPEG-TS request, from an HDHomeRun client that cannot follow a redirect to HLS, is answered
 * by FFmpeg reading LG's stream and copying it to MPEG-TS, with no re-encode. Neither registers a stream: nothing holds a tuner, and nothing shows under Current
 * Streams. When LG's stream cannot be resolved, the request falls through to the ordinary capture path, so the channel's capture (and its other sources) still
 * play it.
 */

/**
 * Answers the LG channel id a tune would pass through: the first source's, when that source is on LG Channels and not locked to capture.
 * @param sources - The sources the tune walks.
 * @returns The channel id, or null when the tune is not a passthrough.
 */
export function lgPassthroughChannelId(sources: TuneSources): Nullable<string> {

  const [{ channel }] = sources;

  return (channel.forceCapture === true) ? null : lgChannelIdForChannel(channel);
}

/**
 * Redirects an HLS request to LG's own stream.
 * @param channelName - The channel key, for the log.
 * @param chId - The LG channel id.
 * @param res - Express response object.
 * @returns True when the request was answered, false when LG's stream could not be resolved and the request should be captured instead.
 */
export async function redirectToLgStream(channelName: string, chId: string, res: Response): Promise<boolean> {

  const url = await resolveLgStreamUrl(chId);

  if(!url) {

    LOG.warn("LG Channels passthrough could not find the stream for %s, so it will be captured instead.", channelName);

    return false;
  }

  LOG.info("LG Channels passthrough: sending the player straight to LG's stream for %s.", channelName);

  res.setHeader("Cache-Control", "no-cache");
  res.redirect(302, url);

  return true;
}

/**
 * Builds FFmpeg's arguments for copying an HLS stream to MPEG-TS on stdout. The output flags match the capture path's MPEG-TS remuxer, so an HDHomeRun client
 * sees the same stream shape either way.
 * @param url - The HLS address to read.
 * @returns The argv, excluding the binary.
 */
export function buildLgRelayArgs(url: string): string[] {

  return [
    "-hide_banner", "-nostats", "-loglevel", "warning",
    "-fflags", "+discardcorrupt+genpts",
    "-user_agent", LG_PASSTHROUGH_USER_AGENT,
    "-i", url,
    "-map", "0:v:0?", "-map", "0:a:0?",
    "-c", "copy",
    "-f", "mpegts",
    "-mpegts_pmt_start_pid", "0x0020",
    "-mpegts_start_pid", "0x0031",
    "-mpegts_service_type", "digital_tv",
    "-pat_period", "0.1",
    "-pcr_period", "40",
    "-flush_packets", "1",
    "pipe:1"
  ];
}

/**
 * Serves an MPEG-TS request from LG's own stream through an FFmpeg copy, for as long as the client stays connected.
 * @param channelName - The channel key, for the log.
 * @param chId - The LG channel id.
 * @param req - Express request object.
 * @param res - Express response object.
 * @returns True when the request was answered, false when LG's stream or FFmpeg could not be found and the request should be captured instead.
 */
export async function relayLgStreamAsMpegTs(channelName: string, chId: string, req: Request, res: Response): Promise<boolean> {

  const [ streamUrl, ffmpegBin ] = await Promise.all([ resolveLgStreamUrl(chId), resolveFFmpegPath() ]);

  if(!streamUrl || !ffmpegBin) {

    LOG.warn("LG Channels passthrough could not %s for %s, so it will be captured instead.", streamUrl ? "find FFmpeg" : "find the stream", channelName);

    return false;
  }

  if(req.destroyed) {

    return true;
  }

  const relayUrl = await resolveLgRelayUrl(streamUrl);

  LOG.info("LG Channels passthrough: relaying LG's stream for %s to an MPEG-TS client.", channelName);

  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "close");
  res.setHeader("Content-Type", "video/mpeg");
  res.setHeader("transferMode.dlna.org", "Streaming");
  res.flushHeaders();

  const relay = spawnFFmpegWithArgs({

    args: buildLgRelayArgs(relayUrl),
    ffmpegBin,
    label: "LG Channels relay",
    onError: (error: Error): void => {

      LOG.warn("LG Channels passthrough for %s stopped: %s.", channelName, formatError(error));
      res.end();
    }
  });

  relay.stdin.end();
  relay.stdout.pipe(res);
  relay.stdout.on("end", () => res.end());

  // The client hanging up ends the copy.
  res.on("close", () => relay.kill());

  return true;
}
