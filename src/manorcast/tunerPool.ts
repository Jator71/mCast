/* mTuner addition (not part of PrismCast).
 *
 * tunerPool.ts: The running process's one dedicated-screen tuner pool, wired to the real Xvfb, Chrome and main browser. See tuners.ts for what a tuner is.
 */

import { LOG, formatError } from "../utils/index.ts";
import { TunerPool, readTunerPoolSettings } from "./tuners.ts";
import { closeBrowser, getBrowserInstance } from "../browser/chrome/browserAccess.ts";
import { recordPageRelease, recordPageTuner } from "./pageTuner.ts";
import { captureModeFor } from "./captureMode.ts";
import type { Nullable } from "../types/index.ts";
import type { Page } from "puppeteer-core";
import { buildLaunchOptions } from "../browser/chrome/launchOptions.ts";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { getChromeDataDir, getDataDir } from "../config/paths.ts";
import { emitCurrentSystemStatus } from "../streaming/systemStatus.ts";
import { installConfiguredIdentity } from "./browserIdentity.ts";
import { copyLoginProfile, loginStamp } from "./profileCopy.ts";
import type { ChangeRejection, ConfigChange } from "../config/settings/reactivity.ts";
import { CONFIG } from "../config/settings/configuration.ts";
import type { Config } from "../types/index.ts";
import { registerConfigChangeHandler } from "../config/settings/reactivity.ts";
import { getPresetViewportFor } from "../config/settings/presets.ts";
import { getResolvedChannel } from "../config/services/services.ts";
import { launch } from "puppeteer-core";
import { launchWithCaptureExtension } from "../capture/index.ts";
import path from "node:path";
import { seedProfilePreferences } from "../browser/chrome/profileSeed.ts";
import { createConnection } from "node:net";
import { spawn } from "node:child_process";
import { systemClock } from "homebridge-plugin-utils";

let pool: Nullable<TunerPool> = null;

/**
 * Whether an X server answers on a display's socket: a connection that opens means a server is listening.
 * @param socket - The display's Unix socket.
 * @returns True when a connection opens within half a second.
 */
export async function probeDisplay(socket: string): Promise<boolean> {

  const { promise, resolve } = Promise.withResolvers<boolean>();
  const connection = createConnection({ path: socket });
  const giveUp = new AbortController();

  connection.once("connect", () => resolve(true));
  connection.once("error", () => resolve(false));
  systemClock.delay(500, { signal: giveUp.signal }).then(() => resolve(false), () => undefined);

  const answer = await promise;

  giveUp.abort();
  connection.destroy();

  return answer;
}

// Whether a process is alive.
function isAlive(pid: number): boolean {

  try {

    process.kill(pid, 0);

    return true;
  } catch {

    return false;
  }
}

/**
 * Frees a tuner's display before its Xvfb starts: ends an Xvfb an earlier run left holding the display, then removes its lock and socket, which Xvfb refuses to
 * start over.
 * @param display - The display number.
 */
export async function clearStaleDisplay(display: number): Promise<void> {

  const lock = "/tmp/.X" + String(display) + "-lock";
  const socket = "/tmp/.X11-unix/X" + String(display);
  let pid = Number.NaN;

  try {

    pid = Number.parseInt(readFileSync(lock, "utf8").trim(), 10);
  } catch {

    // No lock file: nothing holds the display.
  }

  if(Number.isInteger(pid) && (pid > 0) && (pid !== process.pid) && isAlive(pid)) {

    LOG.warn("Display :%d is still held by an earlier X server (process %d). Ending it so a dedicated-screen tuner can start there.", display, pid);

    try {

      process.kill(pid, "SIGTERM");
    } catch {

      // Gone already.
    }

    for(let waited = 0; isAlive(pid) && (waited < 3000); waited += 100) {

      await systemClock.delay(100);
    }

    if(isAlive(pid)) {

      try {

        process.kill(pid, "SIGKILL");
      } catch {

        // Gone already.
      }

      await systemClock.delay(200);
    }
  }

  rmSync(lock, { force: true });
  rmSync(socket, { force: true });
}

/**
 * The process's tuner pool, created on first use from the environment.
 * @returns The pool.
 */
export function getTunerPool(): TunerPool {

  pool ??= new TunerPool({ ...readTunerPoolSettings(), tuners: CONFIG.streaming.tuners }, {

    clearStaleDisplay,
    copyLogins: (profileDir: string): number => copyLoginProfile(getChromeDataDir(CONFIG), profileDir),
    delay: async (ms: number): Promise<void> => systemClock.delay(ms),
    exists: existsSync,
    installIdentity: installConfiguredIdentity,
    launch,
    launchCapture: launchWithCaptureExtension,
    launchOptions: buildLaunchOptions,
    loginStamp: (): number => loginStamp(getChromeDataDir(CONFIG)),
    mainBrowser: getBrowserInstance,
    platform: process.platform,
    probeDisplay,
    profileRoot: () => path.join(getDataDir(), "tuners"),
    seedProfile: (profileDir: string): void => {

      seedProfilePreferences(profileDir, false);
    },
    spawnXvfb: (args: string[]) => spawn("Xvfb", args, { detached: false, stdio: "ignore" })
  });

  return pool;
}

/**
 * Applies a saved Dedicated Tuners setting to the running pool, so the count changes without a restart.
 * @param _changes - The changes the save made.
 * @param next - The configuration after the save.
 * @returns No rejections.
 */
export async function applyTunerCountChange(_changes: readonly ConfigChange[], next: Readonly<Config>): Promise<readonly ChangeRejection[]> {

  await getTunerPool().resize(next.streaming.tuners);

  // The Dashboard's tuner count reads the pool's size from the system status, so a change reaches open pages at once.
  void emitCurrentSystemStatus();

  return [];
}

// Module-load side effect: register the handler once per process, as every config-change handler registers.
registerConfigChangeHandler("streaming.tuners", applyTunerCountChange);

/**
 * Opens a stream's page on a free dedicated-screen tuner when the channel is set to one.
 * @param qualityPreset - The stream's quality preset, from its settings snapshot, which sets the tuner's screen size.
 * @param channelKey - The channel's key, whose Use dedicated tuner box and the Dedicated-Screen Channels setting decide, or null for an ad-hoc URL.
 * @returns The page, or null when the channel is not set to a dedicated tuner, the pool is off, or no free tuner starts, so the caller opens the page in the shared
 *   window.
 */
export async function openTunerPage(qualityPreset: string, channelKey: Nullable<string> = null): Promise<Nullable<Page>> {

  const tuners = getTunerPool();
  const flagged = channelKey ? (getResolvedChannel(channelKey)?.dedicatedTuner === true) : false;

  if(captureModeFor(channelKey, flagged, CONFIG.playback.dedicatedChannels) === "shared") {

    return null;
  }

  const lease = await tuners.acquire(getPresetViewportFor(qualityPreset));

  if(!lease) {

    // A tuner that could not start has already said so, so "none is free" is said only when every tuner really is busy.
    const { busy, total } = tuners.status();

    if(tuners.enabled && (busy >= total)) {

      LOG.warn("%s is set to a dedicated-screen tuner, but none is free, so it uses the shared window. Set fewer channels to a dedicated tuner, or add tuners " +
        "under Settings > Streams > Dedicated Tuners.", channelKey ?? "This stream");
    }

    return null;
  }

  try {

    const page = await tuners.openPage(lease);

    recordPageTuner(page, lease.index + 1);
    recordPageRelease(page, lease.release);
    LOG.info("Capturing on dedicated-screen tuner %d.", lease.index + 1);

    return page;
  } catch(error) {

    LOG.warn("Could not open a page on dedicated-screen tuner %d, so this stream uses the shared window: %s.", lease.index + 1, formatError(error));

    return null;
  }
}

/**
 * Stops the tuner pool, if one was created. Called during shutdown.
 */
export async function closeTunerPool(): Promise<void> {

  await pool?.close();
}

/**
 * Closes the dedicated-screen tuners and then the main Chrome, the exit sequence's browser close step.
 */
export async function closeTunersAndBrowser(): Promise<void> {

  await closeTunerPool();
  await closeBrowser();
}
