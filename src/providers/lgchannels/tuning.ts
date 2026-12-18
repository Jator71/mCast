/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuning.ts: LG Channels channel selection.
 */

import type { ChannelSelectionProfile, ChannelSelectorResult, ChannelStrategyEntry, DocumentLoadBudget, GuideRunOptions, Nullable } from "../../types/index.ts";
import { LG_CHANNELS_HOME, cleanLgChannelId, lgChannelIdFromUrl } from "./address.ts";
import { LOG, evaluateWithAbort, formatError, withEvaluateBound } from "../../utils/index.ts";
import type { Clock } from "homebridge-plugin-utils";
import type { Page } from "puppeteer-core";
import { loadDocument } from "../../browser/page/navigation.ts";
import { systemClock } from "homebridge-plugin-utils";

/* LG Channels' web application picks its starting channel from sessionStorage when its guide loads: deeplink-chId names the channel, deeplink-target "detail"
 * says to open it, and deeplink-processed "1" stops the application from parsing the address itself (it then deletes the first two). With no deeplink it falls
 * back to the last channel watched (localStorage "recent-program", shared by every tab of the Chrome profile), then to the first channel in the guide.
 *
 * So a tune puts a new-document script on its page that writes those three keys on every lgchannels.com document, then loads the bare home page. Loading the
 * share link instead would run LG's own reload, which drops the query before the application reads it. The script runs on every load of the page, so a
 * recovery reload comes back to the same channel, and sessionStorage is per tab, so two LG tunes at once do not disturb each other.
 *
 * A channel names its channel id in one of two places: its address (LG's share link, or https://lgchannels.com/?chId=<id>), which the navigator reads, or its
 * Channel Selector, with the bare home page as its address, which the strategy's execute hook reads after the navigator's load.
 *
 * LG blocks playback until its Terms of Use are accepted, which is kept in the profile's localStorage (termAgreed "Y" or "N"). That is a person's choice to make,
 * so mTuner never clicks Agree: a tune that meets the Terms popup fails with a reason saying to accept them once through noVNC, instead of capturing the popup.
 */

// How long a load waits for LG's application to show either its Terms popup or a playing channel, and how often it looks. The guide and the popup rendered within
// three seconds of the load event on a desktop connection (measured 2026-12-17); the wait gives a slow host room, and a page that shows neither by then is left to
// the tune's own video wait.
const SETTLE_WINDOW_MS = 12000;
const SETTLE_CADENCE_MS = 500;

// The reason a tune gives when LG's Terms of Use stand in the way.
export const LG_TERMS_REASON = "LG Channels is showing its Terms of Use, which block playback until they are accepted. Open mTuner's browser through noVNC, go to " +
  "lgchannels.com, read the Terms and click Agree once. LG asks again when its Terms change.";

/**
 * Raised by a tune's load when LG's Terms of Use popup blocks playback. A navigation retry would only meet it again, so the tune's navigation ladder passes it
 * through unretried.
 */
export class LgChannelsTermsError extends Error {

  constructor() {

    super(LG_TERMS_REASON);
    this.name = "LgChannelsTermsError";
  }
}

/**
 * What one look at an LG page reads.
 */
export interface LgPageState {

  // The channel id of the last entry in localStorage "recent-program", the channel the application selected last in this Chrome profile.
  readonly recentChannel: Nullable<string>;

  // Whether the Terms of Use popup is on screen.
  readonly termsShown: boolean;

  // localStorage "termAgreed": "Y", "N", or null before the application has written it.
  readonly termAgreed: Nullable<string>;

  // The highest readyState of any video on the page, or -1 with no video.
  readonly videoReadyState: number;
}

// The script each page carries, by page, with the channel id it writes, so a reload reuses it and a different channel replaces it.
interface InstalledDeeplink {

  readonly chId: string;
  readonly identifier: string;
}

const installed = new WeakMap<Page, InstalledDeeplink>();

// mTuner: the pages whose deeplink came from the channel's address. An address that names a channel wins over Channel Selector, so a built-in channel whose
// custom LG source keeps the built-in's own Channel Selector (Philo's "Love Nature", say) still tunes the channel its address names.
const addressed = new WeakSet<Page>();

/**
 * New-document script that hands LG's application its channel. Crosses the evaluateOnNewDocument boundary by source serialization, so it is self-contained.
 * Exported so unit tests can run it.
 * @param chId - The channel id.
 */
export function writeLgDeeplink(chId: string): void {

  if((window.top !== window) || !/(^|\.)lgchannels\.com$/i.test(location.hostname)) {

    return;
  }

  try {

    sessionStorage.setItem("deeplink-chId", chId);
    sessionStorage.setItem("deeplink-target", "detail");
    sessionStorage.setItem("deeplink-processed", "1");
  } catch {

    // Storage refused (a sandboxed document): the application falls back to its last channel, which the tune's confirmation reports.
  }

  /* Pin LG's player to the viewport from a stylesheet. LG's application rewrites the player's inline styles as it re-renders, which undid mTuner's inline
   * fullscreen styling about once a second, so the capture flipped between the full picture and LG's page layout while the monitor kept re-applying it
   * (seen 2026-12-17). Stylesheet !important rules hold through any inline rewrite. The second rule clears what would make an ancestor the containing block of
   * a fixed box (a transform, a filter, containment), so the pinned video measures against the viewport.
   *
   * The last two rules hide the rest of LG's page and stop its animations and transitions. The guide, its clocks and progress bars and LG's animated UI kept
   * repainting behind the pinned player, and with Chrome's frame-rate limit off (mTuner's wrapper default, for 60 fps capture) every repaint is drawn at once,
   * so one LG tune held the iGPU's Render engine at 94% (2026-12-17). Hidden elements keep their layout, so the Terms check still measures the popup, and a
   * visible video under hidden ancestors still renders and still takes the start's click.
   */
  const css = "video.vjs-tech, #videoPlayerMain video { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; " +
    "max-width: none !important; max-height: none !important; margin: 0 !important; padding: 0 !important; border: none !important; " +
    "object-fit: contain !important; background: #000 !important; transform: none !important; z-index: 2147483647 !important; }\n" +
    ":has(video.vjs-tech), :has(#videoPlayerMain video) { transform: none !important; filter: none !important; contain: none !important; " +
    "perspective: none !important; will-change: auto !important; }\n" +
    "body * { visibility: hidden !important; animation: none !important; transition: none !important; }\n" +
    "video.vjs-tech, #videoPlayerMain video { visibility: visible !important; }";

  const pin = (): void => {

    if(document.getElementById("mcast-lg-pin")) {

      return;
    }

    const style = document.createElement("style");

    style.id = "mcast-lg-pin";
    style.textContent = css;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- At document start the head does not exist yet, whatever the DOM types say.
    (document.head ?? document.documentElement).appendChild(style);
  };

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A new-document script can run before the root element exists.
  if(document.documentElement) {

    pin();
  }

  document.addEventListener("DOMContentLoaded", pin);
}

/**
 * Reads the parts of an LG page a tune looks at. Runs in the page. Exported so unit tests can run it.
 * @returns The page's state.
 */
export function readLgPageState(): LgPageState {

  const popup = document.querySelector(".popup.pop_agree.active");
  const termsShown = (popup instanceof HTMLElement) && (popup.offsetWidth > 0) && (popup.offsetHeight > 0);
  let recentChannel: Nullable<string> = null;
  let termAgreed: Nullable<string> = null;

  try {

    termAgreed = localStorage.getItem("termAgreed");

    const recent = JSON.parse(localStorage.getItem("recent-program") ?? "[]") as unknown;

    if(Array.isArray(recent) && (recent.length > 0)) {

      const last = recent[recent.length - 1] as { channelId?: unknown } | null;

      recentChannel = (typeof last?.channelId === "string") ? last.channelId : null;
    }
  } catch {

    // Unreadable storage leaves both unknown.
  }

  let videoReadyState = -1;

  for(const video of Array.from(document.querySelectorAll("video"))) {

    videoReadyState = Math.max(videoReadyState, video.readyState);
  }

  return { recentChannel, termAgreed, termsShown, videoReadyState };
}

/**
 * Decides what a look at the page means for the tune.
 * @param state - The page's state.
 * @param final - Whether this is the last look the wait takes.
 * @returns "terms" when the Terms block playback, "ready" when the channel is playing or the Terms are accepted, and null to keep looking.
 */
export function judgeLgPageState(state: LgPageState, final: boolean): Nullable<"ready" | "terms"> {

  if(state.termsShown) {

    return "terms";
  }

  if((state.videoReadyState >= 2) || (state.termAgreed === "Y")) {

    return "ready";
  }

  // The application writes "N" before it renders the popup, so "N" alone waits for the popup, and only the last look reads it as the Terms.
  return (final && (state.termAgreed === "N")) ? "terms" : null;
}

/**
 * Puts the deeplink script for a channel on a page, replacing the script an earlier tune of another channel put there.
 * @param page - The tune's page.
 * @param chId - The channel id.
 */
async function installDeeplink(page: Page, chId: string): Promise<void> {

  const current = installed.get(page);

  if(current?.chId === chId) {

    return;
  }

  if(current) {

    await withEvaluateBound(async () => page.removeScriptToEvaluateOnNewDocument(current.identifier));
  }

  const { identifier } = await withEvaluateBound(async () => page.evaluateOnNewDocument(writeLgDeeplink, chId));

  installed.set(page, { chId, identifier });
}

/**
 * Waits for LG's application to show its Terms popup or a playing channel, and throws when the Terms block playback.
 * @param page - The tune's page, on lgchannels.com.
 * @param chId - The channel id the tune asked for.
 * @param clock - The clock the wait runs on.
 * @throws LgChannelsTermsError when the Terms block playback.
 */
async function settle(page: Page, chId: string, clock: Clock): Promise<void> {

  const startedAt = clock.monotonic();
  let state: Nullable<LgPageState> = null;

  for(;;) {

    const final = (clock.monotonic() - startedAt) >= SETTLE_WINDOW_MS;

    try {

      // eslint-disable-next-line no-await-in-loop -- Each look follows the last by the cadence.
      state = await evaluateWithAbort(page, readLgPageState);
    } catch(error) {

      LOG.debug("tuning:lgchannels", "Could not read the LG Channels page: %s.", formatError(error));
    }

    const verdict = state ? judgeLgPageState(state, final) : null;

    if(verdict === "terms") {

      throw new LgChannelsTermsError();
    }

    if((verdict === "ready") || final) {

      break;
    }

    // eslint-disable-next-line no-await-in-loop -- The cadence between looks.
    await clock.delay(SETTLE_CADENCE_MS);
  }

  // recent-program is shared by every tab of the profile, so a second LG tune at the same moment can overwrite it: a mismatch is worth a log line, not a failure.
  if(state?.recentChannel && (state.recentChannel !== chId)) {

    LOG.debug("tuning:lgchannels", "LG Channels reports %s as its last channel after asking for %s.", state.recentChannel, chId);
  }
}

/**
 * Loads LG's home page carrying the channel's deeplink, and checks the Terms.
 * @param page - The tune's page.
 * @param chId - The channel id.
 * @param budget - The load's ceiling and clock.
 */
async function loadChannel(page: Page, chId: string, budget: DocumentLoadBudget): Promise<void> {

  await installDeeplink(page, chId);

  LOG.debug("tuning:lgchannels", "Opening LG Channels on channel %s.", chId);

  await loadDocument(page, LG_CHANNELS_HOME, { ...budget, readiness: "load" });
  await settle(page, chId, budget.clock ?? systemClock);
  await startLgPlayback(page, budget.clock ?? systemClock);
}

/**
 * What a look at LG's player reads, for the start's checks and its log line.
 */
export interface LgPlayerState {

  readonly error: Nullable<number>;
  readonly networkState: number;
  readonly paused: boolean;
  readonly readyState: number;
  readonly hasSource: boolean;
}

// How long the start waits after each attempt before it looks again, and how many looks it takes after each.
const START_CHECK_MS = 1000;
const START_CHECKS = 3;

/**
 * Reads LG's player. Runs in the page. Exported so unit tests can run it.
 * @returns The player's state, or null with no video on the page.
 */
export function readLgPlayer(): Nullable<LgPlayerState> {

  const video = document.querySelector("video");

  if(!video) {

    return null;
  }

  return { error: video.error?.code ?? null, hasSource: (video.currentSrc !== "") || (video.srcObject !== null), networkState: video.networkState,
    paused: video.paused, readyState: video.readyState };
}

/**
 * Starts LG's player the way its own code does, through video.js when the page exposes it and on the element otherwise, unmuted. Runs in the page. Exported so
 * unit tests can run it.
 * @returns Which route asked for play: "videojs", "element", or null when there is no paused video.
 */
export function playLgVideo(): Nullable<"element" | "videojs"> {

  const video = document.querySelector("video");

  if(!video?.paused) {

    return null;
  }

  video.muted = false;
  video.volume = 1;

  interface Player {

    muted: (value: boolean) => void;
    play: () => Promise<void> | undefined;
  }

  const videojs = (window as unknown as { videojs?: { getPlayer?: (el: Element) => Player | undefined } }).videojs;
  const root = video.closest(".video-js");
  const player = root ? videojs?.getPlayer?.(root) : undefined;

  if(player) {

    player.muted(false);
    player.play()?.catch((): void => { /* The click below is the next attempt. */ });

    return "videojs";
  }

  video.play().catch((): void => { /* The click below is the next attempt. */ });

  return "element";
}

/**
 * Starts LG's player, which loads its channel paused behind a poster until it is clicked (seen 2026-12-17: a play() on the element alone left it on the poster
 * and the tune timed out, while a click in noVNC started it). The start asks for play through video.js, then, when the player is still not playing, clicks the
 * video with a real mouse click as a person would. Each step's state is logged, so a tune that still sits on the poster says why.
 * @param page - The tune's page, on lgchannels.com.
 * @param clock - The clock the waits run on.
 */
async function startLgPlayback(page: Page, clock: Clock): Promise<void> {

  const playing = (state: Nullable<LgPlayerState>): boolean => (state !== null) && !state.paused && (state.readyState >= 2);

  const watch = async (): Promise<Nullable<LgPlayerState>> => {

    let state: Nullable<LgPlayerState> = null;

    for(let look = 0; look < START_CHECKS; look++) {

      // eslint-disable-next-line no-await-in-loop -- Each look follows the last by the check interval.
      await clock.delay(START_CHECK_MS);

      // eslint-disable-next-line no-await-in-loop -- As above.
      state = await evaluateWithAbort(page, readLgPlayer);

      if(playing(state)) {

        break;
      }
    }

    return state;
  };

  try {

    const before = await evaluateWithAbort(page, readLgPlayer);

    if(playing(before)) {

      return;
    }

    const route = await evaluateWithAbort(page, playLgVideo);
    const afterPlay = await watch();

    LOG.info("LG Channels player after play() via %s: %s.", route ?? "nothing (not paused)", JSON.stringify(afterPlay));

    if(playing(afterPlay)) {

      return;
    }

    // A real click, the gesture that started the player by hand. The pinned video fills the viewport, so its center is on the video.
    const handle = await page.$("video");

    if(!handle) {

      return;
    }

    try {

      await handle.click();
    } finally {

      void handle.dispose();
    }

    LOG.info("LG Channels player after a click: %s.", JSON.stringify(await watch()));
  } catch(error) {

    LOG.warn("Could not start LG Channels' player: %s.", formatError(error));
  }
}

/**
 * The strategy's navigator. Reads the channel id from the address (or, on a reload, from the script the page already carries), and loads LG's home page with it.
 * An address that names no channel (the bare home page, for a channel that keeps its id in Channel Selector) loads the home page as it stands and leaves the
 * channel to the execute hook.
 * @param page - The tune's page.
 * @param url - The channel's address, or the page's own address on a reload.
 * @param budget - The load's ceiling and clock.
 */
async function navigateLgChannels(page: Page, url: string, budget: DocumentLoadBudget): Promise<void> {

  const fromAddress = lgChannelIdFromUrl(url);
  const chId = fromAddress ?? installed.get(page)?.chId ?? null;

  if(fromAddress) {

    addressed.add(page);
  } else if(!chId) {

    addressed.delete(page);
  }

  if(chId) {

    await loadChannel(page, chId, budget);

    return;
  }

  await loadDocument(page, LG_CHANNELS_HOME, { ...budget, readiness: "load" });
}

/**
 * The strategy's execute hook, for a channel whose Channel Selector holds its channel id (or a share link). The navigator has already loaded LG's home page; when
 * the page does not already carry this channel's deeplink, it is installed and the home page loaded again. When the channel's address named a channel, the
 * address wins and Channel Selector is not read.
 * @param page - The tune's page.
 * @param profile - The profile, whose channel selector is the channel id.
 * @param options - The clock the load runs on.
 * @returns The selection result.
 */
async function lgChannelsStrategy(page: Page, profile: ChannelSelectionProfile, { clock = systemClock }: GuideRunOptions = {}): Promise<ChannelSelectorResult> {

  const selector = profile.channelSelector;
  const fromAddress = addressed.has(page) ? installed.get(page)?.chId : undefined;

  // The channel's address already named the channel the page is on, so Channel Selector has nothing to add.
  if(fromAddress) {

    if(selector.trim() !== fromAddress) {

      LOG.debug("tuning:lgchannels", "The address names LG channel %s, so Channel Selector \"%s\" is not used.", fromAddress, selector);
    }

    return { success: true };
  }

  const chId = lgChannelIdFromUrl(selector) ?? cleanLgChannelId(selector);

  if(!chId) {

    return { reason: "The LG Channels channel selector \"" + selector + "\" is not a channel id or an LG Channels link.", success: false };
  }

  if(installed.get(page)?.chId === chId) {

    return { success: true };
  }

  try {

    await loadChannel(page, chId, { clock });
  } catch(error) {

    return { cause: error, reason: (error instanceof LgChannelsTermsError) ? LG_TERMS_REASON : "Failed to open LG Channels: " + formatError(error) + ".",
      success: false };
  }

  return { success: true };
}

/**
 * The LG Channels strategy. Not a provider module: LG needs no sign-in and has no lineup mTuner reads, so it registers beside the generic strategies.
 */
export const lgChannelsStrategyEntry: ChannelStrategyEntry = {

  execute: lgChannelsStrategy,
  navigate: navigateLgChannels
};
