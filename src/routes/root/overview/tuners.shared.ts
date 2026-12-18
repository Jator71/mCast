/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * tuners.shared.ts: mTuner's dedicated-screen tuner marks on the Dashboard: the capsule a captured stream's row shows for where its page plays, a tuner of its own
 * or the shared window, and the count beside Current streams' playing count of the tuners in use. The server's render and the page's status display share them.
 */

import { escapeHtml, html } from "../../../utils/rules/markup.shared.ts";
import type { Markup } from "../../../utils/rules/markup.shared.ts";
import type { Nullable } from "../../../types/common.shared.ts";

/**
 * The id of the place the tuner count is written into, which carries the pool's size in TUNERS_TOTAL_ATTRIBUTE.
 */
export const TUNERS_PLACE = "dashboard-tuners";

/**
 * The attribute the tuner count's place carries the pool's size in, as the server rendered the page. The system status carries the live size once it arrives,
 * since the Dedicated Tuners setting changes the pool while mTuner runs.
 */
export const TUNERS_TOTAL_ATTRIBUTE = "data-tuners-total";

/**
 * Renders the capsule a captured stream's row shows: "Tuner N" for a page on dedicated-screen tuner N, and "Shared" for a page in the shared window.
 * @param tuner - The tuner's number, counted from 1, or null for the shared window.
 * @param total - How many tuners the pool has, which the hover title names.
 * @returns The capsule.
 */
export function renderTunerPill(tuner: Nullable<number>, total: number): Markup {

  if(tuner === null) {

    return html("<span class=\"source-pill tuner-pill tuner-shared\" title=\"Captured in the shared window\">Shared</span>");
  }

  const title = "Dedicated-screen tuner " + String(tuner) + ((total > 0) ? " of " + String(total) : "");

  return html("<span class=\"source-pill tuner-pill\" title=\"", escapeHtml(title), "\">Tuner ", tuner, "</span>");
}

/**
 * Counts the tuners the streams hold: each distinct tuner number once, so two statuses naming one tuner while its page hands over count it once.
 * @param tuners - Each stream's tuner number, or null for a stream in the shared window or a native stream.
 * @returns How many tuners hold a stream.
 */
export function countBusyTuners(tuners: Iterable<Nullable<number> | undefined>): number {

  const busy = new Set<number>();

  for(const tuner of tuners) {

    if((tuner !== null) && (tuner !== undefined)) {

      busy.add(tuner);
    }
  }

  return busy.size;
}

/**
 * Renders the tuner count beside Current streams' playing count: how many of the pool's tuners hold a stream, or nothing while the pool is off and no stream
 * holds one. A tuner the Dedicated Tuners setting removed keeps its stream until the stream ends, so the count never reads more busy than the pool has: such a
 * tuner is named apart as finishing its stream.
 * @param busy - How many tuners hold a stream.
 * @param total - How many tuners the pool has.
 * @returns The count.
 */
export function renderTunerCount(busy: number, total: number): Markup {

  const extra = Math.max(busy - total, 0);
  const finishing = (extra > 0) ? String(extra) + ((extra === 1) ? " removed tuner" : " removed tuners") + " finishing a stream" : "";

  if(total === 0) {

    return (extra > 0) ? escapeHtml(" · " + finishing) : html();
  }

  return escapeHtml(" · tuners " + String(Math.min(busy, total)) + " of " + String(total) + " busy" + ((extra > 0) ? ", " + finishing : ""));
}
