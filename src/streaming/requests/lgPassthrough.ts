/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * lgPassthrough.ts: Serving an LG Channels channel in passthrough mode: an HLS redirect, or an FFmpeg copy to MPEG-TS.
 */

import { LG_PASSTHROUGH_USER_AGENT, absolutizeHlsPlaylist, fetchLgPlaylist, resolveLgStreamUrl } from "../../providers/lgchannels/passthrough.ts";
import { LOG, formatError, resolveNetworkFFmpegPath, spawnFFmpegWithArgs } from "../../utils/index.ts";
import type { Request, Response } from "express";
import type { Nullable } from "../../types/index.ts";
import type { TuneSources } from "./hls.ts";
import { lgChannelIdForChannel } from "../../providers/lgchannels/address.ts";
import { pumpHls } from "./hlsPump.ts";
import { systemClock } from "homebridge-plugin-utils";

/* In passthrough mode (Settings > LG Channels Mode), a request for a channel whose first source is on LG Channels never reaches Chrome. An HLS request is
 * answered with LG's own master playlist, fetched by mTuner and rewritten with absolute addresses, so the client plays LG's variants and segments directly. It is
 * served rather than redirected to because some players (Emby's and Channels DVR's tuners among them) resolve a playlist's relative addresses against the
 * address they asked for, not the one a redirect landed on. An MPEG-TS request, from an HDHomeRun client that cannot follow a redirect to HLS, is answered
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
 * Answers an HLS request with LG's own master playlist, its addresses made absolute; a redirect to LG's stream when the playlist cannot be read.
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

  const playlist = await fetchLgPlaylist(url);

  res.setHeader("Cache-Control", "no-cache");

  if(!playlist) {

    LOG.info("LG Channels passthrough: sending the player straight to LG's stream for %s.", channelName);
    res.redirect(302, url);

    return true;
  }

  LOG.info("LG Channels passthrough: serving LG's playlist for %s.", channelName);

  res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
  res.send(absolutizeHlsPlaylist(playlist.text, playlist.url));

  return true;
}

/**
 * Builds FFmpeg's arguments for remuxing the segments mTuner feeds it on stdin to MPEG-TS on stdout, with no re-encode. The output flags match the capture path's
 * MPEG-TS remuxer, so an HDHomeRun client sees the same stream shape either way.
 * @returns The argv, excluding the binary.
 */
export function buildLgRelayArgs(): string[] {

  return [
    "-hide_banner", "-nostats", "-loglevel", "warning",
    "-fflags", "+discardcorrupt+genpts",
    "-i", "pipe:0",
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

  const [ streamUrl, ffmpegBin ] = await Promise.all([ resolveLgStreamUrl(chId), resolveNetworkFFmpegPath() ]);

  if(!streamUrl || !ffmpegBin) {

    LOG.warn("LG Channels passthrough could not %s for %s, so it will be captured instead.", streamUrl ? "find FFmpeg" : "find the stream", channelName);

    return false;
  }

  if(req.destroyed) {

    return true;
  }

  LOG.info("LG Channels passthrough: relaying LG's stream for %s to an MPEG-TS client with %s, from %s.", channelName, ffmpegBin, new URL(streamUrl).host);

  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "close");
  res.setHeader("Content-Type", "video/mpeg");
  res.setHeader("transferMode.dlna.org", "Streaming");
  res.flushHeaders();

  const stop = new AbortController();
  const relay = spawnFFmpegWithArgs({

    args: buildLgRelayArgs(),
    ffmpegBin,
    label: "LG Channels relay",
    onError: (error: Error): void => {

      LOG.warn("LG Channels passthrough for %s stopped: %s.", channelName, formatError(error));
      stop.abort();
      res.end();
    }
  });

  const startedAt = systemClock.now();
  let firstData = true;

  relay.stdout.on("data", () => {

    if(firstData) {

      firstData = false;
      LOG.info("LG Channels passthrough for %s: first data after %s ms.", channelName, String(systemClock.now() - startedAt));
    }
  });
  relay.stdout.pipe(res);
  relay.stdout.on("end", () => res.end());

  // FFmpeg's own complaints go to the log as warnings, so a relay that never starts says why without debug logging.
  relay.process.stderr?.on("data", (data: Buffer) => {

    const message = data.toString().trim();

    if((message !== "") && !relay.isShuttingDown()) {

      LOG.warn("LG Channels relay for %s: %s", channelName, message);
    }
  });

  // A write to FFmpeg after it exits is not worth a crash.
  relay.stdin.on("error", (error: Error) => LOG.debug("streaming:ffmpeg", "LG Channels relay input for %s: %s.", channelName, formatError(error)));

  // The client hanging up ends the copy and the downloads.
  res.on("close", () => {

    stop.abort();
    relay.kill();
  });

  // mTuner reads LG's playlist and segments itself and feeds them to FFmpeg, whose own HLS reader refuses LG's streams.
  void pumpHls(relay.stdin, { label: channelName, signal: stop.signal, url: streamUrl, userAgent: LG_PASSTHROUGH_USER_AGENT }).then((reason) => {

    if(reason !== "aborted") {

      LOG.warn("LG Channels passthrough for %s ended: the stream %s.", channelName, (reason === "ended") ? "finished" : "could not be read");
    }

    relay.stdin.end();
  });

  return true;
}
