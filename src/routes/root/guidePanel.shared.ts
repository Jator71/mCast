/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guidePanel.shared.ts: The ids of the Guide subtab's elements, which the server's markup writes and the page's code reads.
 */

/**
 * The ids of the Guide subtab's elements.
 */
export const GUIDE_IDS = {

  addForm: "guide-add-form",
  address: "guide-address",
  copyAddress: "guide-copy-address",
  file: "guide-file",
  filter: "guide-filter",
  name: "guide-source-name",
  options: "guide-channel-options",
  panel: "guide-panel",
  refresh: "guide-refresh",
  rows: "guide-rows",
  sources: "guide-sources",
  summary: "guide-summary",
  unmatchedOnly: "guide-unmatched-only",
  upload: "guide-upload",
  url: "guide-source-url"
} as const;

/**
 * The label beside the refresh interval.
 */
export const GUIDE_REFRESH_LABEL = "Refresh";

/**
 * What a guide row's input reads for a channel with no guide.
 */
export const GUIDE_NONE_LABEL = "No guide";
