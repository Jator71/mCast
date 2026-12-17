/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guide.ts: The Guide subtab: the guide link, the guide sources with their add, upload, refresh, order and removal, the refresh interval and each channel's
 * guide pick, written from the guide's state the server answers every change with.
 */

import { GUIDE_IDS, GUIDE_NONE_LABEL } from "../../routes/root/guidePanel.shared.ts";
import type { GuideChannelOption, GuideChannelRow, GuideSource, GuideState } from "../../manorcast/guide/guide.shared.ts";
import { compareGuideOptions, rankGuideOptions } from "../../manorcast/guide/guideRank.shared.ts";
import { escapeHtml, html, joinMarkup } from "../../utils/rules/markup.shared.ts";
import { extractErrorMessage, readBody, sendBodiless, sendJson, thrownMessage } from "../kit/answers.ts";
import type { Answer } from "../kit/answers.ts";
import { CHANNELS_SUBTAB_GROUP } from "../../routes/root/tabGroups.shared.ts";
import { GUIDE_XMLTV_PATH } from "../../manorcast/guide/guide.shared.ts";
import type { Markup } from "../../utils/rules/markup.shared.ts";
import type { Nullable } from "../../types/common.shared.ts";
import { copyToClipboard } from "../kit/clipboard.ts";
import { placeMarkup } from "../kit/dom.ts";
import { showToast } from "../kit/toast.ts";

type StateAnswer = Answer<{ readonly state: GuideState }>;

// The state the page last heard, null before the first answer.
let current: Nullable<GuideState> = null;

// Each datalist label and the guide channel it names, rebuilt with the state.
let optionsByLabel = new Map<string, GuideChannelOption>();

// Reads an element of the panel by id, or null when the page has no Guide subtab.
function byId<T extends HTMLElement>(id: string, type: new () => T): Nullable<T> {

  const element = document.getElementById(id);

  return (element instanceof type) ? element : null;
}

// Names a guide channel the way the datalist offers it: its name, its id and its source.
function labelOf(option: GuideChannelOption, sources: readonly GuideSource[]): string {

  const source = sources.find((entry) => entry.id === option.sourceId)?.name ?? option.sourceId;

  return option.name + " · " + option.id + " (" + source + ")";
}

// Words how long ago a time was.
function agoWords(at: Nullable<number>): string {

  if(at === null) {

    return "never";
  }

  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));

  if(minutes < 1) {

    return "just now";
  }

  if(minutes < 60) {

    return String(minutes) + " min ago";
  }

  const hours = Math.round(minutes / 60);

  return (hours < 48) ? (String(hours) + " h ago") : (String(Math.round(hours / 24)) + " days ago");
}

// Renders one source's row: its name and where it comes from, what it lists or why it failed, and its acts.
function renderSource(source: GuideSource, index: number, count: number): Markup {

  const status = source.error ? html("<span class=\"guide-source-error\">", escapeHtml(source.error), "</span>") :
    html(escapeHtml(source.channelCount.toLocaleString() + " channels · " + source.programmeCount.toLocaleString() + " programmes"));
  const button = (act: string, label: string, disabled = false): Markup => html("<button type=\"button\" class=\"btn btn-secondary btn-sm\" data-guide-act=\"",
    escapeHtml(act), "\" data-guide-source=\"", escapeHtml(source.id), "\"", disabled ? " disabled" : "", ">", escapeHtml(label), "</button>");

  return html("<div class=\"guide-source\"><div class=\"guide-source-text\"><span class=\"guide-source-name\">", escapeHtml(source.name),
    "</span><span class=\"guide-source-kind\">", (source.kind === "url") ? "URL" : "File", "</span><span class=\"guide-source-where\">",
    escapeHtml(source.url), "</span><span class=\"guide-source-status\">", status, " · updated ", escapeHtml(agoWords(source.fetchedAt)), "</span></div>",
    "<div class=\"guide-source-acts\">", button("up", "↑", index === 0), button("down", "↓", index === (count - 1)),
    button("refresh", (source.kind === "url") ? "Refresh" : "Replace File"), button("remove", "Remove"), "</div></div>");
}

// The match column's capsule for a row.
function matchCapsule(row: GuideChannelRow): Markup {

  switch(row.mode) {

    case "auto": {

      return html("<span class=\"guide-match guide-match-auto\">Auto</span>");
    }

    case "manual": {

      return html("<span class=\"guide-match guide-match-manual\">", row.match ? "Manual" : "Missing", "</span>");
    }

    case "none": {

      return html("<span class=\"guide-match guide-match-none\">Off</span>");
    }

    default: {

      return html("<span class=\"guide-match guide-match-unmatched\">No match</span>");
    }
  }
}

// Renders one channel's row.
function renderRow(row: GuideChannelRow, sources: readonly GuideSource[]): Markup {

  const value = (row.mode === "none") ? GUIDE_NONE_LABEL : (row.match ? labelOf(row.match, sources) : "");

  return html("<tr data-guide-key=\"", escapeHtml(row.key), "\"><td><span class=\"guide-channel-name\">", escapeHtml(row.name),
    "</span><span class=\"guide-channel-key\">", escapeHtml(row.key), "</span></td><td><input type=\"text\" class=\"guide-input guide-pick\" list=\"",
    GUIDE_IDS.options, "\" value=\"", escapeHtml(value), "\" placeholder=\"Automatic (no match)\" aria-label=\"Guide channel for ", escapeHtml(row.name),
    "\"></td><td>", matchCapsule(row), (row.mode === "manual") || (row.mode === "none") ? html(" <button type=\"button\" class=\"btn btn-quiet btn-sm\" ",
      "data-guide-auto=\"", escapeHtml(row.key), "\">Use Auto</button>") : html(), "</td></tr>");
}

// Writes the channel rows the filter keeps.
function renderRows(): void {

  const body = byId(GUIDE_IDS.rows, HTMLElement);

  if(!body || !current) {

    return;
  }

  const filter = (byId(GUIDE_IDS.filter, HTMLInputElement)?.value ?? "").trim().toLowerCase();
  const unmatchedOnly = byId(GUIDE_IDS.unmatchedOnly, HTMLInputElement)?.checked ?? false;
  const sources = current.sources;
  const rows = current.rows.filter((row) => (!unmatchedOnly || (row.match === null)) &&
    (!filter || row.name.toLowerCase().includes(filter) || row.key.includes(filter) || (row.match?.name.toLowerCase().includes(filter) ?? false)));

  placeMarkup(body, (rows.length === 0) ? html("<tr><td colspan=\"3\" class=\"guide-empty\">No channels to show.</td></tr>") :
    joinMarkup(rows.map((row) => renderRow(row, sources))));
}

// Writes the picker's list: No guide, then the guide channels in the order given.
function writeOptions(list: HTMLElement, order: readonly GuideChannelOption[]): void {

  const sources = current?.sources ?? [];

  placeMarkup(list, joinMarkup([ html("<option value=\"", GUIDE_NONE_LABEL, "\"></option>"),
    ...order.map((option) => html("<option value=\"", escapeHtml(labelOf(option, sources)), "\"></option>")) ]));
}

// Orders the picker's list for the row whose input took the focus: its current match, its likely matches, then every other guide channel A to Z.
function onFocusIn(event: Event): void {

  const target = event.target;
  const list = byId(GUIDE_IDS.options, HTMLElement);

  if(!(target instanceof HTMLInputElement) || !target.classList.contains("guide-pick") || !list || !current) {

    return;
  }

  const key = target.closest<HTMLElement>("[data-guide-key]")?.dataset["guideKey"] ?? "";
  const row = current.rows.find((entry) => entry.key === key);

  if(row) {

    writeOptions(list, rankGuideOptions(row, current.guideChannels));
  }
}

// Writes the whole subtab from a state.
function render(state: GuideState): void {

  current = state;

  const sources = byId(GUIDE_IDS.sources, HTMLElement);
  const options = byId(GUIDE_IDS.options, HTMLElement);
  const refresh = byId(GUIDE_IDS.refresh, HTMLSelectElement);
  const summary = byId(GUIDE_IDS.summary, HTMLElement);

  if(sources) {

    placeMarkup(sources, (state.sources.length === 0) ? html("<p class=\"guide-empty\">No guide sources yet. Add an XMLTV URL or upload a file below.</p>") :
      joinMarkup(state.sources.map((source, index) => renderSource(source, index, state.sources.length))));
  }

  optionsByLabel = new Map(state.guideChannels.map((option) => [ labelOf(option, state.sources), option ]));

  if(options) {

    writeOptions(options, [...state.guideChannels].sort(compareGuideOptions));
  }

  if(refresh) {

    refresh.value = String(state.refreshHours);
  }

  if(summary) {

    const matched = state.rows.filter((row) => row.match !== null).length;

    summary.textContent = String(matched) + " of " + String(state.rows.length) + " channels matched";
  }

  renderRows();
}

// Sends a change and writes the state its answer carries. A quiet send, the load as the subtab shows, writes its failure into the sources card rather than a toast.
async function apply(send: () => Promise<StateAnswer>, failure: string, quiet = false): Promise<void> {

  const sources = byId(GUIDE_IDS.sources, HTMLElement);
  const fail = (sentence: string): void => {

    if(quiet) {

      if(sources) {

        placeMarkup(sources, html("<p class=\"guide-empty guide-source-error\">", escapeHtml(sentence), "</p>"));
      }

      return;
    }

    showToast(sentence, { type: "error" });
  };

  try {

    const answer = await send();

    if(!answer.success) {

      fail(extractErrorMessage(answer, failure));

      return;
    }

    render(answer.state);

    if(answer.message) {

      showToast(answer.message, { type: answer.message.includes("failed") ? "warning" : "success" });
    }
  } catch(error) {

    fail(failure + ": " + thrownMessage(error) + ".");
  }
}

// Loads the state.
function load(): void {

  void apply(async () => sendBodiless<{ readonly state: GuideState }>("GET", "/guide/state"), "Failed to load the guide", true);
}

// Uploads a file, as a new source or in place of a file source's file.
function upload(file: File, replace: string): void {

  const name = byId(GUIDE_IDS.name, HTMLInputElement)?.value.trim() ?? "";
  const query = new URLSearchParams({ file: file.name, name: name || file.name.replace(/\.(xml|xmltv|gz)+$/i, "") });

  if(replace) {

    query.set("replace", replace);
  }

  showToast("Uploading " + file.name + "…", { busy: true });

  void apply(async () => readBody<StateAnswer>(await fetch("/guide/upload?" + query.toString(), { body: file,
    headers: { "Content-Type": "application/octet-stream" }, method: "POST" })), "Failed to upload the guide file");
}

// The source whose file the next pick of a file replaces, empty to add a new source.
let replaceTarget = "";

// Handles a press inside the panel.
function onClick(event: Event): void {

  const target = event.target instanceof Element ? event.target : null;
  const act = target?.closest<HTMLElement>("[data-guide-act]");
  const auto = target?.closest<HTMLElement>("[data-guide-auto]");

  if(target?.closest("#" + GUIDE_IDS.copyAddress)) {

    void copyToClipboard(document.location.origin + GUIDE_XMLTV_PATH, "Guide link copied.");

    return;
  }

  if(target?.closest("#" + GUIDE_IDS.upload)) {

    replaceTarget = "";
    byId(GUIDE_IDS.file, HTMLInputElement)?.click();

    return;
  }

  if(auto) {

    const key = auto.dataset["guideAuto"] ?? "";

    void apply(async () => sendJson<{ readonly state: GuideState }>("PUT", "/guide/mappings/" + encodeURIComponent(key), { mode: "auto" }),
      "Failed to save the guide pick");

    return;
  }

  if(!act) {

    return;
  }

  const id = act.dataset["guideSource"] ?? "";
  const source = current?.sources.find((entry) => entry.id === id);
  const path = "/guide/sources/" + encodeURIComponent(id);

  switch(act.dataset["guideAct"]) {

    case "up":
    case "down": {

      void apply(async () => sendJson<{ readonly state: GuideState }>("POST", path + "/move", { direction: (act.dataset["guideAct"] === "up") ? -1 : 1 }),
        "Failed to move the guide source");

      break;
    }

    case "refresh": {

      if(source?.kind === "file") {

        replaceTarget = id;
        byId(GUIDE_IDS.file, HTMLInputElement)?.click();

        break;
      }

      act.setAttribute("disabled", "");
      showToast("Refreshing " + (source?.name ?? "the guide") + "…", { busy: true });
      void apply(async () => sendBodiless<{ readonly state: GuideState }>("POST", path + "/refresh"), "Failed to refresh the guide");

      break;
    }

    case "remove": {

      void apply(async () => sendBodiless<{ readonly state: GuideState }>("DELETE", path), "Failed to remove the guide source");

      break;
    }

    default: {

      break;
    }
  }
}

// Handles a change inside the panel: a row's pick, the refresh interval, the filter or a picked file.
function onChange(event: Event): void {

  const target = event.target;

  if(!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) {

    return;
  }

  if(target.id === GUIDE_IDS.refresh) {

    void apply(async () => sendJson<{ readonly state: GuideState }>("PUT", "/guide/settings", { refreshHours: Number(target.value) }),
      "Failed to save the refresh interval");

    return;
  }

  if(target.id === GUIDE_IDS.unmatchedOnly) {

    renderRows();

    return;
  }

  if((target instanceof HTMLInputElement) && (target.id === GUIDE_IDS.file)) {

    const file = target.files?.[0];

    if(file) {

      upload(file, replaceTarget);
    }

    target.value = "";

    return;
  }

  const row = target.closest<HTMLElement>("[data-guide-key]");

  if(!row || !target.classList.contains("guide-pick")) {

    return;
  }

  const key = row.dataset["guideKey"] ?? "";
  const value = target.value.trim();
  const url = "/guide/mappings/" + encodeURIComponent(key);
  let body: Record<string, string>;

  if(value === "") {

    body = { mode: "auto" };
  } else if(value === GUIDE_NONE_LABEL) {

    body = { mode: "none" };
  } else {

    const option = optionsByLabel.get(value);

    if(!option) {

      showToast("Pick a guide channel from the list, or choose " + GUIDE_NONE_LABEL + ".", { type: "warning" });

      return;
    }

    body = { channelId: option.id, mode: "manual", sourceId: option.sourceId };
  }

  void apply(async () => sendJson<{ readonly state: GuideState }>("PUT", url, body), "Failed to save the guide pick");
}

// Handles the add form's submit.
function onSubmit(event: Event): void {

  event.preventDefault();

  const name = byId(GUIDE_IDS.name, HTMLInputElement);
  const url = byId(GUIDE_IDS.url, HTMLInputElement);

  if(!url?.value.trim()) {

    url?.focus();

    return;
  }

  showToast("Downloading the guide…", { busy: true });
  void apply(async () => {

    const answer = await sendJson<{ readonly state: GuideState }>("POST", "/guide/sources", { name: name?.value ?? "", url: url.value.trim() });

    if(answer.success) {

      url.value = "";

      if(name) {

        name.value = "";
      }
    }

    return answer;
  }, "Failed to add the guide source");
}

/**
 * Starts the Guide subtab: its listeners and the first load of its state, again each time its subtab button is pressed.
 * @param signal - The page's signal.
 */
export function startGuide(signal: AbortSignal): void {

  const panel = byId(GUIDE_IDS.panel, HTMLElement);

  if(!panel) {

    return;
  }

  const address = byId(GUIDE_IDS.address, HTMLElement);

  if(address) {

    address.textContent = document.location.origin + GUIDE_XMLTV_PATH;
  }

  panel.addEventListener("click", onClick, { signal });
  panel.addEventListener("change", onChange, { signal });
  panel.addEventListener("submit", onSubmit, { signal });
  panel.addEventListener("focusin", onFocusIn, { signal });
  byId(GUIDE_IDS.filter, HTMLInputElement)?.addEventListener("input", renderRows, { signal });

  document.addEventListener("click", (event) => {

    if((event.target instanceof Element) && event.target.closest("[data-channels-subtab=\"guide\"]")) {

      load();
    }
  }, { signal });

  // A load that opens on the Guide subtab reads the state at once. Otherwise the state is read when the subtab is first pressed, so the page's start reads nothing.
  if(document.documentElement.getAttribute(CHANNELS_SUBTAB_GROUP.attribute) === "guide") {

    load();
  }
}
