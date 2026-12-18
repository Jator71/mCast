/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guidePanel.ts: The Channels tab's Guide subtab: the XMLTV guide address players read, the guide sources a person adds by URL or upload, how often they refresh,
 * and the guide each channel takes, which the page fills from the guide's state.
 */

import { GUIDE_IDS, GUIDE_REFRESH_LABEL } from "./guidePanel.shared.ts";
import { escapeHtml, html } from "../../utils/index.ts";
import { GUIDE_REFRESH_CHOICES } from "../../manorcast/guide/guide.shared.ts";
import type { Markup } from "../../utils/index.ts";

/**
 * Renders a Guide section: its title chip and what it holds.
 * @param id - The heading's id.
 * @param title - The heading's words.
 * @param aside - What stands at the heading's end.
 * @param body - What the section holds.
 * @returns The section.
 */
function section(id: string, title: Markup, aside: Markup, body: Markup): Markup {

  return html("<section class=\"overview-section guide-section\" aria-labelledby=\"", escapeHtml(id), "\"><div class=\"overview-head\"><h2 id=\"",
    escapeHtml(id), "\">", title, "</h2>", aside, "</div>", body, "</section>");
}

/**
 * Generates the Guide subtab's panel. The sources' list and the channel table are written by the page from the guide's state.
 * @returns The panel's markup.
 */
export function generateGuidePanel(): Markup {

  const refreshOptions = GUIDE_REFRESH_CHOICES.map((hours) => html("<option value=\"", hours, "\">Every ", hours, " hours</option>"));

  return html(
    "<div id=\"", GUIDE_IDS.panel, "\" class=\"guide-panel\">",
    "<p class=\"services-intro guide-intro\">Add XMLTV guide data from any URL or file, such as your own guide tool or a guide service you use. mTuner matches ",
    "it to your channels, merges it into one guide and links it from both playlists, so Plex, Jellyfin, Emby and Channels DVR pick it up.</p>",

    section("guide-address-title", html("Guide Link"), html(), html(
      "<div class=\"card guide-card\"><div class=\"guide-address-row\"><code id=\"", GUIDE_IDS.address, "\" class=\"guide-address\"></code>",
      "<button type=\"button\" class=\"btn btn-tinted btn-sm\" id=\"", GUIDE_IDS.copyAddress, "\">Copy</button></div>",
      "<p class=\"guide-note\">XMLTV guide for every channel with a match below. The HLS and MPEG-TS playlists name it in their header (url-tvg) and tag ",
      "each matched channel with a tvg-id, so most players find it on their own.</p></div>")),

    section("guide-sources-title", html("Guide Sources"), html("<label class=\"guide-refresh\">", GUIDE_REFRESH_LABEL, " <select id=\"",
      GUIDE_IDS.refresh, "\">", ...refreshOptions, "</select></label>"), html(
      "<div class=\"card guide-card\"><div id=\"", GUIDE_IDS.sources, "\" class=\"guide-sources\"></div>",
      "<form id=\"", GUIDE_IDS.addForm, "\" class=\"guide-add\" autocomplete=\"off\">",
      "<input type=\"text\" id=\"", GUIDE_IDS.name, "\" class=\"guide-input guide-input-name\" placeholder=\"Name (optional)\" aria-label=\"Source name\">",
      "<input type=\"url\" id=\"", GUIDE_IDS.url, "\" class=\"guide-input guide-input-url\" placeholder=\"https://example.com/guide.xml or .xml.gz\" ",
      "aria-label=\"XMLTV URL\">",
      "<button type=\"submit\" class=\"btn btn-primary btn-sm\">Add URL</button>",
      "<button type=\"button\" class=\"btn btn-secondary btn-sm\" id=\"", GUIDE_IDS.upload, "\">Upload File</button>",
      "<input type=\"file\" id=\"", GUIDE_IDS.file, "\" accept=\".xml,.gz,.xmltv,application/xml,text/xml,application/gzip\" hidden>",
      "</form><p class=\"guide-note\">Sources are read top to bottom: where two match a channel, the higher one wins. Use only guide data you are ",
      "allowed to use; mTuner does not ship or fetch any guide on its own.</p></div>")),

    section("guide-channels-title", html("Channel Matching"), html("<span id=\"", GUIDE_IDS.summary, "\"></span>"), html(
      "<div class=\"card guide-card\"><div class=\"guide-filter-row\"><input type=\"search\" id=\"", GUIDE_IDS.filter, "\" class=\"guide-input\" ",
      "placeholder=\"Filter channels\" aria-label=\"Filter channels\"><label class=\"guide-unmatched\"><input type=\"checkbox\" id=\"", GUIDE_IDS.unmatchedOnly,
      "\"> Unmatched only</label></div>",
      "<p class=\"guide-note\">Each channel matches automatically by its key, Gracenote station ID or name. Type in a row to pick a guide channel ",
      "yourself, or choose No guide.</p>",
      "<div class=\"table-scroll guide-table-scroll\"><table class=\"guide-table\"><thead><tr><th scope=\"col\">Channel</th><th scope=\"col\">Guide channel</th>",
      "<th scope=\"col\">Match</th></tr></thead><tbody id=\"", GUIDE_IDS.rows, "\"></tbody></table></div>",
      "<datalist id=\"", GUIDE_IDS.options, "\"></datalist></div>")),
    "</div>"
  );
}
