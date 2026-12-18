/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guide.shared.ts: The wire shape of mTuner's guide data: the XMLTV sources a person adds, each channel's guide pick and the state the Guide subtab renders.
 */

import type { Nullable } from "../../types/common.shared.ts";

/**
 * The path mTuner serves the merged XMLTV guide at.
 */
export const GUIDE_XMLTV_PATH = "/epg.xml";

/**
 * The refresh intervals, in hours, a person can pick for the guide sources mTuner downloads.
 */
export const GUIDE_REFRESH_CHOICES = [ 6, 12, 24, 48 ] as const;

/**
 * The refresh interval a new install starts with, in hours.
 */
export const GUIDE_REFRESH_DEFAULT_HOURS = 12;

/**
 * An XMLTV source: a URL mTuner downloads on a schedule, or a file a person uploaded.
 */
export interface GuideSource {

  // When the source was added, in epoch milliseconds.
  readonly addedAt: number;

  // How many channels the source's last download listed.
  readonly channelCount: number;

  // The last download or read's failure, or null when it succeeded.
  readonly error: Nullable<string>;

  // When the source was last downloaded or uploaded, in epoch milliseconds, or null before the first.
  readonly fetchedAt: Nullable<number>;

  // The source's id, which names its cached file.
  readonly id: string;

  // Where the source comes from.
  readonly kind: "file" | "url";

  // The name the person gave it.
  readonly name: string;

  // How many programmes the source's last download listed.
  readonly programmeCount: number;

  // The URL, for a URL source, or the uploaded file's name.
  readonly url: string;
}

/**
 * A person's guide pick for one channel. Absent means automatic matching.
 */
export type GuideMapping = { readonly channelId: string; readonly mode: "manual"; readonly sourceId: string } | { readonly mode: "none" };

/**
 * A channel the guide sources list, as the Guide subtab offers it.
 */
export interface GuideChannelOption {

  // The XMLTV channel id.
  readonly id: string;

  // The channel's first display name, or its id when it has none.
  readonly name: string;

  // The source that lists it.
  readonly sourceId: string;
}

/**
 * How one mTuner channel's guide resolves.
 */
export interface GuideChannelRow {

  // The mTuner channel's key.
  readonly key: string;

  // The guide channel it takes its guide from, or null when it has none.
  readonly match: Nullable<GuideChannelOption>;

  // How the match was made: automatically, by the person's pick, turned off by the person, or no match found.
  readonly mode: "auto" | "manual" | "none" | "unmatched";

  // The mTuner channel's display name.
  readonly name: string;
}

/**
 * The Guide subtab's state.
 */
export interface GuideState {

  // Every channel the sources list.
  readonly guideChannels: readonly GuideChannelOption[];

  // How often URL sources refresh, in hours.
  readonly refreshHours: number;

  // Every channel in the playlist and how its guide resolves.
  readonly rows: readonly GuideChannelRow[];

  // The sources, in the order matching reads them.
  readonly sources: readonly GuideSource[];
}
