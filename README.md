<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/mtuner-wordmark-transparent.svg">
    <img src="branding/mtuner-wordmark-light.svg" alt="mTuner" width="420">
  </picture>
</p>

# mTuner

mTuner was called mCast until 0.3.9, and ManorCast before 0.2.4. See [Moving from mCast](#moving-from-mcast) for what changed.

**Browser-based live TV capture for Channels DVR, Plex and IPTV clients, served as HLS and MPEG-TS, and installed with Docker.**

mTuner plays live channels from the streaming services and TV Everywhere sites you already subscribe to in Google Chrome, captures them, and serves
them on your network:

- as **HLS** for Channels DVR (`/playlist`),
- as **MPEG-TS** for Jellyfin, Dispatcharr, VLC and other IPTV clients (`/playlist/mpegts`),
- and as an **HDHomeRun tuner** for Plex.

mTuner is a fork of [PrismCast](https://github.com/hjdhjd/prismcast) by HJD,\ and keeps HJD's web interface, service and channel catalog, capture engine, recovery, and source failover at its core. On top of that, mTuner adds dedicated tuners, selectable encoders, a redesigned Dashboard, and extra provider and browser options. Please report mTuner problems [here](https://github.com/Jator71/mTuner/issues), not to PrismCast.

It doesn't remove or get around DRM. Chrome plays each channel the way it would on your desktop, after you log in with your own account.

## Install with Docker

| You need | Details |
|---------------|---------|
| A computer that stays on | A 64-bit Intel or AMD machine running Docker. ARM machines and Apple Silicon Macs aren't supported by the image. |
| Memory | 2 GB or more, plus more for each channel playing at once. |
| A GPU (recommended) | An Intel or AMD GPU passed into the container (`/dev/dri`) takes most of the encoding load off the CPU. |
| A browser for the webUI | Safari 27.2 or later, or Chrome 157 or later. |
| Your TV services | Most channels only play once you've logged in to a service you subscribe to. |

```bash
mkdir mtuner && cd mtuner
curl -O https://raw.githubusercontent.com/Jator71/mTuner/main/docker-compose.yml
curl -o .env https://raw.githubusercontent.com/Jator71/mTuner/main/.env.example
# Optional: uncomment the devices: lines in docker-compose.yml if you have /dev/dri.
docker compose up -d
```

Then:

1. Open `http://<your-server>:3222` for the mTuner web interface.
2. Open `http://<your-server>:6080/vnc.html` to see the container's Chrome and log in to your streaming services once. The logins are kept in the
   `manorcast-data` volume (it keeps its ManorCast-era name so existing installs keep their data).
3. In mTuner, pick your services under **Channels → Services**.
4. Add mTuner to your player:
   - **Channels DVR:** Settings → Add Source → Custom Channels, Stream Format **HLS**, URL `http://<your-server>:3222/playlist`.
   - **Plex:** Live TV & DVR → Set up → enter `<your-server>:5004` as the HDHomeRun address.
   - **Jellyfin, Dispatcharr, VLC and other IPTV clients:** M3U URL `http://<your-server>:3222/playlist/mpegts`.

VNC and noVNC have no password by default, so keep ports 5900 and 6080 on a trusted network. To require one, set `NOVNC_PASSWORD` in `.env`
(VNC uses its first eight characters) and recreate the container.

**Portainer:** create `/opt/docker/mtuner/data` on the host, then paste [`docker/portainer-stack.yml`](docker/portainer-stack.yml) into Stacks → Add stack →
Web editor. It keeps mTuner's data in that folder.

To update: `docker compose pull && docker compose up -d` in the same folder. Your settings, channels and logins stay in the volume.

To build the image yourself instead of pulling it: `docker build -t mtuner:local .` from a clone of this repository, and set `image: mtuner:local`
in `docker-compose.yml`.

## Moving from mCast

0.3.9 renamed mCast to mTuner and moved the web interface and playlists from port 5589 to **3222** (HDHomeRun 5004, noVNC 6080 and VNC 5900 are
unchanged). The data folder (`/root/.manorcast`), the `manorcast-data` volume and the `MANORCAST_*` environment variables keep their names, so your
data carries over.

- **Same data folder:** in your stack or compose file, change the image to `ghcr.io/jator71/mtuner:latest` and the port lines and `PORT` to 3222
  (or keep 5589 by leaving `PORT=5589` and its port line as they are). Then point your players at the new port.
- **Fresh install beside mCast:** deploy [`docker/portainer-stack.yml`](docker/portainer-stack.yml) with its own data folder, then use
  **Settings > Backup** in mCast to export your channels and import them in mTuner. Stop mCast first, or change mTuner's 5004, 6080 and 5900
  port lines, since both can't hold the same ports.
- The `mcast` and `manorcast` commands still work, as does `mtuner`.

## Moving from ManorCast

Your settings, channels, logins and tuner profiles carry over. Only the image name changes:

- **Portainer:** in your stack, change the image to `ghcr.io/jator71/mtuner:latest` (the service and container are now named `mtuner` in
  [`docker/portainer-stack.yml`](docker/portainer-stack.yml)), keep the `/root/.manorcast` volume line as it is, and update the stack with
  **Re-pull image** and **Prune services** on, so the old `manorcast` container is removed and frees its ports.
- **Docker Compose:** download the new `docker-compose.yml`, or change `image:` to `ghcr.io/jator71/mtuner`, then `docker compose up -d --remove-orphans`.
  The volume is still `manorcast-data`.
- The data folder is still `~/.manorcast` (`/root/.manorcast` in the container), and the `MANORCAST_*` environment variables keep their names.

## Versions

mTuner is numbered by generation, separately from PrismCast: **0.1** was the private fork of PrismCast 1.14, and **0.2** is this public fork, built on
**PrismCast 2.0.1**. [Changelog.md](Changelog.md) lists what each mTuner release changed and which PrismCast release it is built on.

To publish a release: set `version` in `package.json`, add its entry at the top of `Changelog.md`, merge, then create a GitHub release with the tag
`v<version>` (for example `v0.2.0`). CI then publishes `ghcr.io/jator71/mtuner:<version>` and `:latest`.

## What mTuner changes

| Area | PrismCast | mTuner |
| --- | --- | --- |
| Name in the web interface, CLI and HDHomeRun tuner | PrismCast | mTuner |
| CLI command | `prismcast` | `mtuner` (the old `mcast` and `manorcast` names still work) |
| Data folder | `~/.prismcast` | `~/.manorcast` (`/root/.manorcast` in the container) |
| Docker image | `ghcr.io/hjdhjd/prismcast` (installs from npm) | `ghcr.io/jator71/mtuner` (built from this repository) |
| Update check | new PrismCast release on npm | new mTuner release on GitHub |
| MPEG-TS playlist | MPEG-TS only through the HDHomeRun tuner | also `GET /playlist/mpegts`: the same playlist and query parameters as `/playlist`, with each channel at `/stream/<channel>` |
| Logo | the PrismCast prism | a TV with a live broadcast on screen, and the mTuner wordmark |
| Capture screen | every stream is a tab in one shared Chrome window | optional dedicated screen per tuner (`MANORCAST_TUNERS`), see below |
| Frame rate | one setting for every channel | each channel's source rate is learned, and the channel captures at 30 or 60 fps to match |
| Browser identity | Chrome's own (Linux in Docker) | Windows Chrome on sites that need it (`MANORCAST_BROWSER_IDENTITY`), see below |
| Guide data | Gracenote station IDs for Channels DVR | also imported XMLTV, merged and served at `GET /epg.xml`, see below |

Environment variables keep their `PRISMCAST_` names (`PRISMCAST_DATA_DIR` and so on), and many log lines and help pages still say PrismCast. That is on
purpose: it keeps merges from PrismCast small.

## Philo

mTuner adds Philo as a TV service. It is a source on the 42 channels in the list that Philo carries (AXS TV, HGTV, Food Network, Discovery, Hallmark
and so on), alongside the other services, so failover works as it does for the rest. To use it, turn Philo on under **Channels → Services**, then log in to
Philo once in the container's Chrome (noVNC). Philo signs in with a code sent by email or text. mTuner reads your Philo lineup from Philo's own guide, opens
each channel by its link, and jumps to the live point, since Philo otherwise starts the current program from the beginning.

## Dedicated-screen tuners

Set the number of streams you want to capture on dedicated screens under **Settings > Streams > Dedicated Tuners** (1 to 8, default 0 = off); changes apply live. (`MANORCAST_TUNERS` in the container environment also sets it, but then locks the setting.) Each tuner gets:

- its own virtual display (Xvfb `:70`, `:71` and so on), sized exactly to the quality preset;
- its own Chrome, with the capture extension and a profile in `tuners/tuner-N` inside the data folder;
- a copy of the main Chrome's profile (cookies, site storage and the rest of your logins, without caches), taken when the tuner starts and taken again
  before its next stream whenever you log in to something new in the main Chrome.

A stream on a tuner is the only page on its screen, always in front, so Chrome never throttles it as a background tab and it shares no compositor with
other streams. When every tuner is busy, or one fails to start, the stream falls back to PrismCast's shared window, so a stream never fails because of the
pool. Tuners start on first use and stay warm for the next stream. Linux only (that includes the Docker image).

**Which channels use a tuner.** A channel tries a tuner first only when you ask for it, and every other channel captures in the shared window. Two ways
to ask, which add together:

- Check **Use dedicated tuner** in the channel's edit dialog (Channels tab, edit the channel). It is kept in channel export and import.
- List channel keys in **Settings → Dedicated-screen tuners → Dedicated-Screen Channels** (or `MANORCAST_DEDICATED_CHANNELS`), comma-separated, where
  `*` matches anything: `espn*` covers ESPN, ESPN2, ESPNU, ESPNews, ACC Network (`espnacc`) and SEC Network (`espnsec`). A channel's key is shown in its
  row on the Channels tab.

When every tuner is busy, a dedicated channel uses the shared window and the log says so.

Each tuner Chrome uses roughly 300 to 500 MB of memory, so size `MANORCAST_TUNERS` to your machine. The noVNC page shows the main Chrome only: log in there.

## Browser identity

Some web players support only Windows and macOS and stall when they see Chrome on Linux. Verizon's Fios TV is one: its login hangs in the container's
Chrome (noVNC too) and works from a Windows PC. mTuner can make its Chrome present itself as Windows Chrome, consistently in every place a site looks: the
User-Agent string, the `Sec-CH-UA-Platform` client hints, `navigator.userAgentData` and `navigator.platform`, all at the real Chrome version. It applies to
the main Chrome and to every dedicated-screen tuner.

Set it in **Settings → Chrome → Browser Identity** (or `MANORCAST_BROWSER_IDENTITY`):

- **auto** (the default): Windows only on the sites in **Windows Identity Sites** (`MANORCAST_WINDOWS_IDENTITY_SITES`, default `verizon.com`, which
  covers `tv.verizon.com` and Verizon's login pages), Chrome's own identity everywhere else. Add a domain there if another service stalls the same way.
  A tab that opens one of those sites keeps the Windows identity until it closes.
- **windows**: Windows on every site.
- **native**: never change Chrome's identity, as PrismCast runs it.

Windows is not the default for every site because a site that believes it is talking to Windows may ask for things Linux Chrome cannot give it (such as
a stricter Widevine level), and channels that play today should keep playing. The Docker image already runs Google Chrome, with Google's Widevine, not
Chromium. Both settings take effect when Chrome next starts (restart the container).

## Guide data (XMLTV)

**Channels > Guide** imports XMLTV guide data and serves it as one guide at `http://<host>:3222/epg.xml` (also `/guide.xml`).

- **Sources:** add an XMLTV URL (plain `.xml` or gzipped `.xml.gz`) or upload a file. URL sources refresh every 6, 12, 24 or 48 hours (12 by default),
  and **Refresh** downloads one now. A failed download keeps the last good copy. mTuner ships no guide and fetches none on its own: add only guide data you are
  allowed to use.
- **Matching:** each channel matches automatically, in this order: an XMLTV channel id equal to the channel's key, its Gracenote station ID (including
  Schedules Direct style `I<station id>` ids), then its name. ABC, CBS, NBC, FOX, PBS and The CW match the local affiliate
  whose display names include the network's full name ("NATIONAL BROADCASTING COMPANY" and so on). Where two sources match, the higher one in the list wins. In the channel table you can pick a
  guide channel yourself, choose **No guide**, or go back to **Use Auto**.
- **Players:** once a source is added, both playlists name the guide in their header (`url-tvg` and `x-tvg-url`) and give each matched channel
  `tvg-id="<channel key>"`, which is the channel id in `/epg.xml`. Jellyfin, Emby and most IPTV players pick it up from the playlist; in Plex or Channels DVR,
  add the `/epg.xml` link as the XMLTV guide source.

Settings are in `guide.json` in the data folder, and each source's last download is in `guide/`.

## Adaptive frame rate

mTuner measures each channel's source video 5 and 90 seconds into a stream, and remembers the result in `manorcast-frame-rates.json` in the data folder.
The next time the channel plays, it captures at 60 fps if the source runs at 55 fps or more, and at 30 fps otherwise, never above the frame rate set in
mTuner's settings. A channel that hasn't been measured yet uses the setting.

## Roadmap

mTuner 0.2 is being built in steps. Done so far: the PrismCast 2.0.1 base, the changes above and the Docker image. Next:

1. ~~**Dedicated screen per tuner.**~~ Done, see above. Audio comes from each tab's own capture, so no per-tuner audio sink is needed.
2. ~~**Login sync across tuners.**~~ Done: each tuner runs on a copy of the main profile.
3. ~~**Adaptive frame rate per source.**~~ Done, see above.
4. **Screen-grab capture as a fallback**, with GPU encoding where the container has one.
5. **Login health alerts** through ntfy or a webhook, and an **external tuner API** for apps such as FastChannels.

Items 1 and 4 are ideas from [FastChannels](https://github.com/kineticman/FastChannels)' Built-in Capture, and items 2 and 5 from
[Charon](https://github.com/nuken/Charon). Neither project publishes a license, so mTuner reuses their ideas only and none of their code.

## Development

You need Node.js 22.20 or later to run mTuner and Node.js 24 or later for the test suite, plus Google Chrome.

```bash
npm ci
npm run build
npm start          # or: node dist/index.js
npm run lint && npm run typecheck && npm test
```

### Pulling in PrismCast updates

```bash
git remote add upstream https://github.com/hjdhjd/prismcast.git   # once
git fetch upstream --tags
git merge v<new version>    # for example v2.0.2
```

Conflicts are usually on the lines this fork renames (see the table above): keep mTuner's name and paths and take everything else from PrismCast.

## Credits and license

- [PrismCast](https://github.com/hjdhjd/prismcast) by HJD, which mTuner is built on. PrismCast's own README is kept in [PRISMCAST.md](PRISMCAST.md),
  and parts of it describe PrismCast's npm and Homebrew installs, which mTuner doesn't offer.
- [Chrome Capture for Channels](https://github.com/fancybits/chrome-capture-for-channels) by the Channels DVR team, which PrismCast grew from.

mTuner is released under the [ISC License](LICENSE.md), the same license as PrismCast, with HJD's copyright notice kept.
