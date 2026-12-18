/* Copyright(C) 2026, mTuner contributors. Built on PrismCast, Copyright(C) 2024-2026, HJD (https://github.com/hjdhjd). All rights reserved.
 *
 * hlsPump.test.ts: Tests for reading a live HLS stream in Node.
 */

import { describe, test } from "node:test";
import { parseMediaPlaylist, pumpHls } from "./hlsPump.ts";
import { PassThrough } from "node:stream";
import assert from "node:assert/strict";

// A media playlist starting at the given sequence number, with segments named seg<sequence>.ts.
function media(first: number, count: number, ended = false): string {

  const lines = [ "#EXTM3U", "#EXT-X-TARGETDURATION:2", "#EXT-X-MEDIA-SEQUENCE:" + String(first) ];

  for(let index = 0; index < count; index++) {

    lines.push("#EXTINF:2.0,", "seg" + String(first + index) + ".ts");
  }

  if(ended) {

    lines.push("#EXT-X-ENDLIST");
  }

  return lines.join("\n");
}

describe("parseMediaPlaylist", () => {

  test("reads a media playlist's segments with their sequence numbers, absolute", () => {

    const playlist = parseMediaPlaylist(media(100, 2), "https://edge.example/a/index.m3u8");

    assert.deepEqual(playlist.segments, [ { sequence: 100, url: "https://edge.example/a/seg100.ts" }, { sequence: 101, url: "https://edge.example/a/seg101.ts" } ]);
    assert.equal(playlist.targetDuration, 2);
    assert.equal(playlist.ended, false);
    assert.deepEqual(playlist.variants, []);
  });

  test("reads a master playlist's variants, best first, and an fMP4 map", () => {

    const master = parseMediaPlaylist("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900\nhigh.m3u8\n", "https://e.example/m.m3u8");

    assert.deepEqual(master.variants, [ "https://e.example/high.m3u8", "https://e.example/low.m3u8" ]);
    assert.equal(parseMediaPlaylist("#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n", "https://e.example/p/x.m3u8").initUrl, "https://e.example/p/init.mp4");
  });
});

describe("pumpHls", () => {

  test("follows the master to its best variant, starts three segments behind the edge, and writes each new segment once, in order", async () => {

    const answers = [ media(10, 5), media(11, 5), media(12, 5, true) ];
    const requested: string[] = [];
    const fetch = async (url: string): Promise<Response> => {

      requested.push(url);

      if(url.endsWith("master.m3u8")) {

        return Promise.resolve(new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5\nv/index.m3u8\n"));
      }

      if(url.endsWith("index.m3u8")) {

        return Promise.resolve(new Response(answers.shift() ?? media(12, 5, true)));
      }

      return Promise.resolve(new Response((url.split("/").at(-1) ?? "") + "|"));
    };
    const destination = new PassThrough();
    const chunks: string[] = [];

    destination.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));

    const reason = await pumpHls(destination, { fetch, label: "test", signal: new AbortController().signal, url: "https://lg.example/master.m3u8",
      userAgent: "Agent", wait: async () => Promise.resolve() });

    assert.equal(reason, "ended");
    assert.equal(chunks.join(""), "seg12.ts|seg13.ts|seg14.ts|seg15.ts|seg16.ts|");
    assert.equal(requested.filter((url) => url.endsWith("seg14.ts")).length, 1);
  });

  test("gives up after five failed reads in a row", async () => {

    const fetch = async (): Promise<Response> => Promise.resolve(new Response("", { status: 503 }));
    const reason = await pumpHls(new PassThrough(), { fetch, label: "test", signal: new AbortController().signal, url: "https://lg.example/index.m3u8",
      userAgent: "Agent", wait: async () => Promise.resolve() });

    assert.equal(reason, "failed");
  });

  test("stops when aborted", async () => {

    const stop = new AbortController();
    const fetch = async (): Promise<Response> => {

      stop.abort();

      return Promise.resolve(new Response(media(1, 1)));
    };

    assert.equal(await pumpHls(new PassThrough(), { fetch, label: "test", signal: stop.signal, url: "https://lg.example/index.m3u8", userAgent: "Agent",
      wait: async () => Promise.resolve() }), "aborted");
  });
});
