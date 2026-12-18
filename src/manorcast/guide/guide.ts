/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guide.ts: mTuner's guide data: the XMLTV sources a person adds by URL or upload, their scheduled refresh, each channel's guide match, and the one merged XMLTV
 * guide mTuner serves beside its playlists.
 */

import { GUIDE_REFRESH_CHOICES, GUIDE_REFRESH_DEFAULT_HOURS } from "./guide.shared.ts";
import type { GuideChannelOption, GuideChannelRow, GuideMapping, GuideSource, GuideState } from "./guide.shared.ts";
import type { GuideIndex, XmltvChannel } from "./xmltv.ts";
import { LOG, formatError } from "../../utils/index.ts";
import { decodeXmltv, escapeXml, extractProgrammes, indexGuideChannels, matchGuideChannel, summarizeXmltv } from "./xmltv.ts";
import { getGuideDirectory, getGuideFilePath } from "../../config/paths.ts";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { Nullable } from "../../types/common.shared.ts";
import { createFileStore } from "../../config/persistence.ts";
import { getAllChannels } from "../../config/channels/userChannels.ts";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { systemClock } from "homebridge-plugin-utils";
import { timeoutSignal } from "../../utils/waits/delay.ts";

/* Each source's last download is kept, unpacked, in the guide folder as <id>.xml, and the channels it lists are held in memory for matching. The merged guide
 * is built from those files when a player asks for it and the matches or the sources have moved since the last build, and kept as epg.xml beside them, so a
 * restart serves the last guide at once. Matching reads the sources in the order they are listed: a person's pick for a channel wins, then the first source
 * whose channel matches the mTuner channel's key, Gracenote station id or name.
 */

// The largest guide file mTuner downloads or takes as an upload, in bytes.
export const GUIDE_MAX_BYTES = 300 * 1024 * 1024;

// How long a download may take, in milliseconds.
const DOWNLOAD_TIMEOUT_MS = 180000;

// How often the refresh check runs, in milliseconds.
const REFRESH_CHECK_MS = 15 * 60000;

// How long after its end a programme stays in the merged guide, in milliseconds.
const ENDED_PROGRAMME_KEEP_MS = 6 * 3600000;

// The merged guide's file name in the guide folder.
const MERGED_FILE = "epg.xml";

interface GuideFile {

  mappings: Record<string, GuideMapping>;
  refreshHours: number;
  sources: GuideSource[];
}

const store = createFileStore<GuideFile>({

  defaultValue: () => ({ mappings: {}, refreshHours: GUIDE_REFRESH_DEFAULT_HOURS, sources: [] }),
  label: "guide settings",
  parse: (raw: string): GuideFile => {

    const parsed = JSON.parse(raw) as Partial<GuideFile>;
    const refreshHours = GUIDE_REFRESH_CHOICES.find((hours) => hours === parsed.refreshHours) ?? GUIDE_REFRESH_DEFAULT_HOURS;
    const sources = Array.isArray(parsed.sources) ? parsed.sources.filter(isSource) : [];
    const mappings: Record<string, GuideMapping> = {};

    for(const [ key, mapping ] of Object.entries(parsed.mappings ?? {})) {

      if(isMapping(mapping)) {

        mappings[key] = mapping;
      }
    }

    return { mappings, refreshHours, sources };
  },
  path: getGuideFilePath
});

let settings: GuideFile = { mappings: {}, refreshHours: GUIDE_REFRESH_DEFAULT_HOURS, sources: [] };

// The channels each source lists, by source id.
const catalogs = new Map<string, readonly XmltvChannel[]>();

// The matching lookups for each source, built as its catalog is set.
const indexes = new Map<string, GuideIndex>();

// The signature of the matches and sources the merged guide on disk was built from, empty before the first build.
let builtSignature = "";

// The build in flight, which a second request for the guide waits on rather than starting its own.
let building: Nullable<Promise<void>> = null;

// The sources a refresh is downloading, so a second refresh of one waits for nothing and starts nothing.
const refreshing = new Set<string>();

let refreshTimer: Nullable<Disposable> = null;

// Whether the settings were loaded, which arms writes, so a test that never loads them writes no file.
let loaded = false;

function isSource(value: unknown): value is GuideSource {

  if((typeof value !== "object") || (value === null)) {

    return false;
  }

  const source = value as Partial<Record<keyof GuideSource, unknown>>;

  return (typeof source.id === "string") && /^[a-z0-9]+$/.test(source.id) && ((source.kind === "file") || (source.kind === "url")) &&
    (typeof source.name === "string") && (typeof source.url === "string") && (typeof source.addedAt === "number") &&
    ((source.fetchedAt === null) || (typeof source.fetchedAt === "number")) && ((source.error === null) || (typeof source.error === "string")) &&
    (typeof source.channelCount === "number") && (typeof source.programmeCount === "number");
}

function isMapping(value: unknown): value is GuideMapping {

  if((typeof value !== "object") || (value === null)) {

    return false;
  }

  const mapping = value as Record<string, unknown>;

  return (mapping["mode"] === "none") || ((mapping["mode"] === "manual") && (typeof mapping["sourceId"] === "string") && (typeof mapping["channelId"] === "string"));
}

// Returns the path of a source's cached download.
function sourceFilePath(id: string): string {

  return path.join(getGuideDirectory(), id + ".xml");
}

// Writes the settings to disk. A write that fails is logged and absorbed: the change holds until mTuner restarts.
async function save(): Promise<void> {

  if(!loaded) {

    return;
  }

  const snapshot = structuredClone(settings);

  try {

    await store.mutate((data) => {

      data.mappings = snapshot.mappings;
      data.refreshHours = snapshot.refreshHours;
      data.sources = snapshot.sources;
    });
  } catch(error) {

    LOG.warn("Failed to save the guide settings: %s.", formatError(error));
  }
}

// Sets the channels a source lists and rebuilds its lookups.
function setCatalog(id: string, channels: readonly XmltvChannel[]): void {

  catalogs.set(id, channels);
  indexes.set(id, indexGuideChannels(channels));
}

// Replaces one source's record.
function updateSource(id: string, change: Partial<GuideSource>): void {

  settings = { ...settings, sources: settings.sources.map((source) => ((source.id === id) ? { ...source, ...change } : source)) };
}

/**
 * Loads the guide settings and the channels each source's cached download lists, then starts the refresh check, which downloads every URL source whose last
 * download is older than the refresh interval.
 */
export async function startGuide(): Promise<void> {

  try {

    settings = (await store.read()).data;
  } catch(error) {

    LOG.warn("Failed to load the guide settings: %s.", formatError(error));
  }

  loaded = true;

  for(const source of settings.sources) {

    try {

      // eslint-disable-next-line no-await-in-loop -- one cached guide in memory at a time.
      setCatalog(source.id, summarizeXmltv(await readFile(sourceFilePath(source.id), "utf8")).channels);
    } catch {

      setCatalog(source.id, []);
    }
  }

  refreshTimer = systemClock.schedule((): void => {

    void refreshDueSources();
  }, REFRESH_CHECK_MS, { repeat: true, unref: true });

  void refreshDueSources();
}

/**
 * Stops the refresh check.
 */
export function stopGuide(): void {

  refreshTimer?.[Symbol.dispose]();
  refreshTimer = null;
}

// Downloads every URL source whose last download is older than the refresh interval.
async function refreshDueSources(): Promise<void> {

  const now = systemClock.now();
  const due = settings.sources.filter((source) => (source.kind === "url") && ((source.fetchedAt === null) ||
    ((now - source.fetchedAt) >= (settings.refreshHours * 3600000))));

  for(const source of due) {

    // A failed download is recorded on the source, so the check moves on to the next one.
    // eslint-disable-next-line no-await-in-loop -- one download at a time keeps a large guide from doubling the memory a refresh needs.
    await refreshSource(source.id).catch(() => undefined);
  }
}

/**
 * Reads a guide file's bytes into the source's cache and catalog, recording what it lists on the source.
 * @param id - The source's id.
 * @param bytes - The file's bytes.
 */
async function storeSourceBytes(id: string, bytes: Uint8Array): Promise<void> {

  const xml = decodeXmltv(bytes);
  const summary = summarizeXmltv(xml);
  const file = sourceFilePath(id);

  await mkdir(getGuideDirectory(), { recursive: true });
  await writeFile(file + ".tmp", xml, "utf8");
  await rename(file + ".tmp", file);

  setCatalog(id, summary.channels);
  updateSource(id, { channelCount: summary.channels.length, error: null, fetchedAt: systemClock.now(), programmeCount: summary.programmeCount });
  LOG.info("Guide source %s: %s channels, %s programmes.", settings.sources.find((source) => source.id === id)?.name ?? id, summary.channels.length,
    summary.programmeCount);
}

// Downloads a URL's bytes, refusing a failed answer or one past the size cap.
async function download(url: string): Promise<Uint8Array> {

  const bound = timeoutSignal(DOWNLOAD_TIMEOUT_MS);

  try {

    const response = await fetch(url, { headers: { "User-Agent": "mTuner guide refresh" }, signal: bound.signal });

    if(!response.ok) {

      throw new Error("The server answered " + String(response.status) + " " + response.statusText);
    }

    const length = Number(response.headers.get("content-length") ?? "0");

    if(length > GUIDE_MAX_BYTES) {

      throw new Error("The guide file is larger than 300 MB");
    }

    const bytes = new Uint8Array(await response.arrayBuffer());

    if(bytes.byteLength > GUIDE_MAX_BYTES) {

      throw new Error("The guide file is larger than 300 MB");
    }

    return bytes;
  } finally {

    bound.cancel();
  }
}

/**
 * Downloads a URL source again, or for a file source rereads its cached file.
 * @param id - The source's id.
 * @throws An Error with a sentence a person can read when the download fails, after recording the failure on the source.
 */
export async function refreshSource(id: string): Promise<void> {

  const source = settings.sources.find((entry) => entry.id === id);

  if(!source || refreshing.has(id)) {

    return;
  }

  refreshing.add(id);

  try {

    if(source.kind === "url") {

      await storeSourceBytes(id, await download(source.url));
    } else {

      await storeSourceBytes(id, await readFile(sourceFilePath(id)));
    }
  } catch(error) {

    const message = formatError(error);

    // A failed download keeps the last good copy, so the guide keeps its programmes until the next refresh succeeds. The attempt still counts, so the check
    // retries at the next interval rather than every fifteen minutes.
    updateSource(id, { error: message, fetchedAt: systemClock.now() });
    LOG.warn("Failed to refresh the guide source %s: %s.", source.name, message);

    throw error;
  } finally {

    refreshing.delete(id);
    await save();
  }
}

// Reads a source by id, which the caller has just added, so it is present.
function sourceById(id: string): GuideSource {

  const source = settings.sources.find((entry) => entry.id === id);

  if(!source) {

    throw new Error("The guide source was removed while it was being added");
  }

  return source;
}

// Makes a source id: eight lowercase hex characters no other source holds.
function newSourceId(): string {

  for(;;) {

    const id = randomBytes(4).toString("hex");

    if(!settings.sources.some((source) => source.id === id)) {

      return id;
    }
  }
}

/**
 * Adds a URL source and downloads it. The source is kept even when its first download fails, with the failure on it, so the person can see why and retry.
 * @param name - The name the person gave it.
 * @param url - The URL.
 * @returns The source as it stands after the first download.
 */
export async function addUrlSource(name: string, url: string): Promise<GuideSource> {

  const id = newSourceId();

  settings = { ...settings, sources: [ ...settings.sources, { addedAt: systemClock.now(), channelCount: 0, error: null, fetchedAt: null, id, kind: "url",
    name, programmeCount: 0, url } ] };
  setCatalog(id, []);
  await save();
  await refreshSource(id).catch(() => undefined);

  return sourceById(id);
}

/**
 * Adds an uploaded file as a source, refusing one that is not XMLTV without adding it.
 * @param name - The name the person gave it.
 * @param fileName - The uploaded file's name.
 * @param bytes - The file's bytes.
 * @returns The source.
 */
export async function addFileSource(name: string, fileName: string, bytes: Uint8Array): Promise<GuideSource> {

  // Decoding first refuses a file that is not XMLTV before anything is added.
  decodeXmltv(bytes);

  const id = newSourceId();

  settings = { ...settings, sources: [ ...settings.sources, { addedAt: systemClock.now(), channelCount: 0, error: null, fetchedAt: null, id, kind: "file",
    name, programmeCount: 0, url: fileName } ] };
  await storeSourceBytes(id, bytes);
  await save();

  return sourceById(id);
}

/**
 * Replaces a file source's file with a new upload.
 * @param id - The source's id.
 * @param fileName - The uploaded file's name.
 * @param bytes - The file's bytes.
 * @returns True when the source exists.
 */
export async function replaceFileSource(id: string, fileName: string, bytes: Uint8Array): Promise<boolean> {

  if(!settings.sources.some((source) => (source.id === id) && (source.kind === "file"))) {

    return false;
  }

  await storeSourceBytes(id, bytes);
  updateSource(id, { url: fileName });
  await save();

  return true;
}

/**
 * Removes a source, its cached file and every pick that named it.
 * @param id - The source's id.
 * @returns True when the source existed.
 */
export async function removeSource(id: string): Promise<boolean> {

  if(!settings.sources.some((source) => source.id === id)) {

    return false;
  }

  const mappings = Object.fromEntries(Object.entries(settings.mappings).filter(([ , mapping ]) => (mapping.mode !== "manual") || (mapping.sourceId !== id)));

  settings = { ...settings, mappings, sources: settings.sources.filter((source) => source.id !== id) };
  catalogs.delete(id);
  indexes.delete(id);
  await rm(sourceFilePath(id), { force: true }).catch(() => undefined);
  await save();

  return true;
}

/**
 * Moves a source up or down the list, which decides which source wins when two match a channel.
 * @param id - The source's id.
 * @param direction - -1 to move it up, 1 to move it down.
 * @returns True when the source exists.
 */
export async function moveSource(id: string, direction: -1 | 1): Promise<boolean> {

  const index = settings.sources.findIndex((source) => source.id === id);
  const target = index + direction;

  if((index < 0) || (target < 0) || (target >= settings.sources.length)) {

    return index >= 0;
  }

  const sources = settings.sources.map((source, position) => settings.sources[(position === index) ? target : ((position === target) ? index : position)] ?? source);

  settings = { ...settings, sources };
  await save();

  return true;
}

/**
 * Sets a channel's guide pick: automatic, none, or one guide channel.
 * @param key - The mTuner channel's key.
 * @param mapping - The pick, or null for automatic.
 */
export async function setGuideMapping(key: string, mapping: Nullable<GuideMapping>): Promise<void> {

  const mappings = Object.fromEntries(Object.entries(settings.mappings).filter(([entry]) => entry !== key));

  if(mapping !== null) {

    mappings[key] = mapping;
  }

  settings = { ...settings, mappings };
  await save();
}

/**
 * Sets how often URL sources refresh.
 * @param hours - The interval, one of GUIDE_REFRESH_CHOICES.
 */
export async function setGuideRefreshHours(hours: number): Promise<void> {

  settings = { ...settings, refreshHours: hours };
  await save();
  void refreshDueSources();
}

/**
 * Reports whether a source with the id exists.
 * @param id - The id.
 * @returns True when it exists.
 */
export function hasGuideSource(id: string): boolean {

  return settings.sources.some((source) => source.id === id);
}

/**
 * Reports whether any guide source is configured, which decides whether the playlists point players at the guide.
 * @returns True when at least one source is listed.
 */
export function hasGuideSources(): boolean {

  return settings.sources.length > 0;
}

// Finds the option for a guide channel one source lists.
function optionOf(sourceId: string, channelId: string): Nullable<GuideChannelOption> {

  const channel = catalogs.get(sourceId)?.find((entry) => entry.id === channelId);

  return channel ? { id: channel.id, name: channel.displayNames[0] ?? channel.id, sourceId } : null;
}

/**
 * Resolves how every channel in the playlist takes its guide.
 * @returns A row for each channel, in the playlist's key order.
 */
export function resolveGuideRows(): GuideChannelRow[] {

  const rows: GuideChannelRow[] = [];

  for(const [ key, channel ] of Object.entries(getAllChannels())) {

    const name = channel.guideTitle ?? channel.name ?? key;
    const mapping = settings.mappings[key];

    if(mapping?.mode === "none") {

      rows.push({ key, match: null, mode: "none", name });

      continue;
    }

    if(mapping?.mode === "manual") {

      // A pick whose source no longer lists the channel keeps its pick, so a refresh that briefly drops a channel does not lose it, but serves no guide for it.
      const option = optionOf(mapping.sourceId, mapping.channelId) ?? { id: mapping.channelId, name: mapping.channelId, sourceId: mapping.sourceId };

      rows.push({ key, match: hasGuideSource(mapping.sourceId) ? option : null, mode: "manual", name });

      continue;
    }

    let match: Nullable<GuideChannelOption> = null;

    for(const source of settings.sources) {

      const index = indexes.get(source.id);
      const found = index ? matchGuideChannel({ guideTitle: channel.guideTitle, key, name: channel.name, stationId: channel.stationId }, index) : null;

      if(found) {

        match = optionOf(source.id, found);

        break;
      }
    }

    rows.push({ key, match, mode: match ? "auto" : "unmatched", name });
  }

  return rows;
}

/**
 * Lists the keys of the channels that have a guide, which the playlists mark with a tvg-id.
 * @returns The keys.
 */
export function getGuidedChannelKeys(): ReadonlySet<string> {

  if(settings.sources.length === 0) {

    return new Set();
  }

  return new Set(resolveGuideRows().filter((row) => row.match !== null).map((row) => row.key));
}

/**
 * Builds the Guide subtab's state.
 * @returns The state.
 */
export function getGuideState(): GuideState {

  const guideChannels: GuideChannelOption[] = [];

  for(const source of settings.sources) {

    for(const channel of catalogs.get(source.id) ?? []) {

      guideChannels.push({ id: channel.id, name: channel.displayNames[0] ?? channel.id, sourceId: source.id });
    }
  }

  return { guideChannels, refreshHours: settings.refreshHours, rows: resolveGuideRows(), sources: settings.sources };
}

/**
 * Builds the merged guide's text: a channel element for each mTuner channel with a guide, named by its key with its own name first, then the programmes of the
 * guide channel it matches.
 * @param rows - How each channel resolves.
 * @param readSource - Reads a source's cached XMLTV text.
 * @param now - The current time, in epoch milliseconds.
 * @returns The XMLTV text.
 */
export async function buildMergedGuide(rows: readonly GuideChannelRow[], readSource: (id: string) => Promise<string>, now: number): Promise<string> {

  const channels = getAllChannels();
  const head = [ "<?xml version=\"1.0\" encoding=\"UTF-8\"?>", "<!DOCTYPE tv SYSTEM \"xmltv.dtd\">",
    "<tv generator-info-name=\"mTuner\" generator-info-url=\"https://github.com/Jator71/mTuner\">" ];
  const body: string[] = [];
  const bySource = new Map<string, Map<string, string[]>>();

  for(const row of rows) {

    if(!row.match) {

      continue;
    }

    const guideChannel = catalogs.get(row.match.sourceId)?.find((entry) => entry.id === row.match?.id);
    const icon = [ guideChannel?.icon, channels[row.key]?.logoUrl ].find((value) => (value !== undefined) && (value.length > 0)) ?? "";
    const names = [ row.name, ...(guideChannel?.displayNames ?? []).filter((name) => name !== row.name) ];

    head.push("  <channel id=\"" + escapeXml(row.key) + "\">", ...names.map((name) => "    <display-name>" + escapeXml(name) + "</display-name>"),
      ...(icon ? ["    <icon src=\"" + escapeXml(icon) + "\" />"] : []), "  </channel>");

    const targets = bySource.get(row.match.sourceId) ?? new Map<string, string[]>();

    targets.set(row.match.id, [ ...(targets.get(row.match.id) ?? []), row.key ]);
    bySource.set(row.match.sourceId, targets);
  }

  for(const [ sourceId, targets ] of bySource) {

    try {

      // eslint-disable-next-line no-await-in-loop -- one source's text in memory at a time.
      body.push(...extractProgrammes(await readSource(sourceId), targets, now - ENDED_PROGRAMME_KEEP_MS));
    } catch(error) {

      LOG.warn("Failed to read the guide source %s: %s.", sourceId, formatError(error));
    }
  }

  return [ ...head, ...body.map((programme) => "  " + programme), "</tv>", "" ].join("\n");
}

/**
 * Returns the path of the merged guide, building it first when the matches or the sources have moved since the last build, or when it is older than an hour,
 * so ended programmes leave it.
 * @returns The merged guide's path.
 */
export async function getMergedGuidePath(): Promise<string> {

  const rows = resolveGuideRows();
  const hour = Math.floor(systemClock.now() / 3600000);
  const signature = JSON.stringify([ hour, settings.sources.map((source) => [ source.id, source.fetchedAt ]),
    rows.map((row) => [ row.key, row.name, row.match?.sourceId, row.match?.id ]) ]);
  const file = path.join(getGuideDirectory(), MERGED_FILE);

  while(building) {

    // eslint-disable-next-line no-await-in-loop -- a build in flight is waited on before the signature is compared again.
    await building;
  }

  if(signature !== builtSignature) {

    building = (async (): Promise<void> => {

      const xml = await buildMergedGuide(rows, async (id) => readFile(sourceFilePath(id), "utf8"), systemClock.now());

      await mkdir(getGuideDirectory(), { recursive: true });
      await writeFile(file + ".tmp", xml, "utf8");
      await rename(file + ".tmp", file);
      builtSignature = signature;
    })();

    try {

      await building;
    } finally {

      building = null;
    }
  }

  return file;
}

/**
 * Sets the guide's state directly, for tests.
 * @param state - The sources, their channels and the picks.
 * @param state.catalogs - The channels each source lists, by source id.
 * @param state.mappings - The picks.
 * @param state.sources - The sources.
 */
export function setGuideStateForTesting({ catalogs: lists = {}, mappings = {}, sources = [] }: { catalogs?: Record<string, XmltvChannel[]>;
  mappings?: Record<string, GuideMapping>; sources?: GuideSource[]; }): void {

  settings = { mappings, refreshHours: GUIDE_REFRESH_DEFAULT_HOURS, sources };
  catalogs.clear();
  indexes.clear();
  builtSignature = "";

  for(const [ id, channels ] of Object.entries(lists)) {

    setCatalog(id, channels);
  }
}
