/* Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * guide.ts: mTuner's guide routes: the merged XMLTV guide players fetch, and the Guide subtab's sources, refresh interval and per-channel picks.
 */

import type { Express, Request, Response } from "express";
import { GUIDE_MAX_BYTES, addFileSource, addUrlSource, getGuideState, getMergedGuidePath, hasGuideSource, moveSource, refreshSource, removeSource,
  replaceFileSource, setGuideMapping, setGuideRefreshHours } from "../../manorcast/guide/guide.ts";
import { GUIDE_REFRESH_CHOICES, GUIDE_XMLTV_PATH } from "../../manorcast/guide/guide.shared.ts";
import { formatError, readTextField } from "../../utils/index.ts";
import { readRequestBody, sendNotFoundError, sendSuccess, sendValidationError } from "../config/http/envelope.ts";
import type { GuideMapping } from "../../manorcast/guide/guide.shared.ts";
import express from "express";
import { getAllChannels } from "../../config/channels/userChannels.ts";

/**
 * Registers the merged guide's route, which players fetch, so it stands with the playlists ahead of the protective headers.
 * @param app - The Express application.
 */
export function setupGuideFeedEndpoint(app: Express): void {

  app.get([ GUIDE_XMLTV_PATH, "/guide.xml" ], (_req: Request, res: Response): void => {

    void (async (): Promise<void> => {

      try {

        const file = await getMergedGuidePath();

        res.type("application/xml");
        res.sendFile(file);
      } catch(error) {

        res.status(500).type("text/plain").send("The guide could not be built: " + formatError(error));
      }
    })();
  });
}

// Reads whether a text is an http or https URL.
function isWebUrl(value: string): boolean {

  const url = URL.parse(value);

  return (url !== null) && ((url.protocol === "http:") || (url.protocol === "https:"));
}

// Sends the Guide subtab's state as a success answer.
function sendState(res: Response, message?: string): void {

  sendSuccess(res, { data: { state: getGuideState() }, ...((message === undefined) ? {} : { message }) });
}

/**
 * Registers the Guide subtab's routes.
 * @param app - The Express application.
 */
export function setupGuideEndpoint(app: Express): void {

  app.get("/guide/state", (_req: Request, res: Response): void => {

    sendState(res);
  });

  app.post("/guide/sources", (req: Request, res: Response): void => {

    const body = readRequestBody<{ name?: unknown; url?: unknown }>(req, res);

    if(!body) {

      return;
    }

    const url = readTextField(body.url).trim();
    const name = readTextField(body.name).trim() || (URL.parse(url)?.hostname ?? "Guide");

    if(!isWebUrl(url)) {

      sendValidationError(res, "The guide URL must start with http:// or https://.");

      return;
    }

    void addUrlSource(name.slice(0, 80), url).then((source) => {

      sendState(res, source.error ? ("Added " + source.name + ", but its download failed: " + source.error) : ("Added " + source.name + "."));
    });
  });

  // An upload's bytes are the request body itself, its name in the query, so a large file never passes through JSON.
  const raw = express.raw({ limit: GUIDE_MAX_BYTES, type: () => true });

  app.post("/guide/upload", raw, (req: Request, res: Response): void => {

    const bytes: unknown = req.body;
    const fileName = readTextField(req.query["file"]).slice(0, 200) || "guide.xml";
    const name = readTextField(req.query["name"]).trim().slice(0, 80) || fileName;
    const replace = readTextField(req.query["replace"]);

    if(!(bytes instanceof Buffer) || (bytes.length === 0)) {

      sendValidationError(res, "Choose an XMLTV file to upload.");

      return;
    }

    void (async (): Promise<void> => {

      try {

        if(replace) {

          if(!(await replaceFileSource(replace, fileName, bytes))) {

            sendNotFoundError(res, "That guide source no longer exists.");

            return;
          }

          sendState(res, "Replaced the file.");

          return;
        }

        const source = await addFileSource(name, fileName, bytes);

        sendState(res, "Added " + source.name + ".");
      } catch(error) {

        sendValidationError(res, formatError(error) + ".");
      }
    })();
  });

  app.post("/guide/sources/:id/refresh", (req: Request, res: Response): void => {

    const id = readTextField(req.params["id"]);

    if(!hasGuideSource(id)) {

      sendNotFoundError(res, "That guide source no longer exists.");

      return;
    }

    void refreshSource(id).then(() => {

      sendState(res, "Guide refreshed.");
    }, (error: unknown) => {

      sendValidationError(res, "The refresh failed: " + formatError(error) + ".");
    });
  });

  app.post("/guide/sources/:id/move", (req: Request, res: Response): void => {

    const body = readRequestBody<{ direction?: unknown }>(req, res);

    if(!body) {

      return;
    }

    const direction = (body.direction === -1) ? -1 : 1;

    void moveSource(readTextField(req.params["id"]), direction).then((found) => {

      if(found) {

        sendState(res);
      } else {

        sendNotFoundError(res, "That guide source no longer exists.");
      }
    });
  });

  app.delete("/guide/sources/:id", (req: Request, res: Response): void => {

    void removeSource(readTextField(req.params["id"])).then((found) => {

      if(found) {

        sendState(res, "Guide source removed.");
      } else {

        sendNotFoundError(res, "That guide source no longer exists.");
      }
    });
  });

  app.put("/guide/settings", (req: Request, res: Response): void => {

    const body = readRequestBody<{ refreshHours?: unknown }>(req, res);

    if(!body) {

      return;
    }

    const hours = GUIDE_REFRESH_CHOICES.find((choice) => choice === body.refreshHours);

    if(hours === undefined) {

      sendValidationError(res, "The refresh interval must be one of " + GUIDE_REFRESH_CHOICES.join(", ") + " hours.");

      return;
    }

    void setGuideRefreshHours(hours).then(() => {

      sendState(res, "Guide sources refresh every " + String(hours) + " hours.");
    });
  });

  app.put("/guide/mappings/:key", (req: Request, res: Response): void => {

    const body = readRequestBody<{ channelId?: unknown; mode?: unknown; sourceId?: unknown }>(req, res);
    const key = readTextField(req.params["key"]);

    if(!body) {

      return;
    }

    if(!(key in getAllChannels())) {

      sendNotFoundError(res, "That channel is not in the playlist.");

      return;
    }

    let mapping: GuideMapping | null = null;

    if(body.mode === "none") {

      mapping = { mode: "none" };
    } else if(body.mode === "manual") {

      const sourceId = readTextField(body.sourceId);
      const channelId = readTextField(body.channelId);

      if(!hasGuideSource(sourceId) || !channelId) {

        sendValidationError(res, "Pick a guide channel from the list.");

        return;
      }

      mapping = { channelId, mode: "manual", sourceId };
    } else if(body.mode !== "auto") {

      sendValidationError(res, "The guide pick must be auto, none or manual.");

      return;
    }

    void setGuideMapping(key, mapping).then(() => {

      sendState(res);
    });
  });
}
