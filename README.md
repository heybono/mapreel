# mapreel

**Animated map explainers from a JSON file. No video editor, no AI video credits.**

![mapreel demo](media/demo.gif)

Write a short `story.json` (fly here, highlight that country, draw a route, show a number), and mapreel renders it to an MP4 with a paper-cut map, marker-style highlights, draw-on routes and big captions. Everything runs locally: a single HTML player, headless Chrome, and ffmpeg.

| | | |
|---|---|---|
| ![coffee](media/still-coffee.png) | ![flights](media/still-flights.png) | ![rice](media/still-rice.png) |
| [coffee-journey.mp4](media/coffee-journey.mp4) | [longest-flights.mp4](media/longest-flights.mp4) | [rice.mp4](media/rice.mp4) · [16:9](media/rice-landscape.mp4) |

## Quick start (30 seconds)

You need Node 18+, Google Chrome (or Chromium) and ffmpeg.

```bash
git clone https://github.com/heybono/mapreel && cd mapreel
npm install                      # installs puppeteer-core only, no bundled browser
node render.mjs examples/coffee-journey.json coffee.mp4
node render.mjs examples/rice.json rice-16x9.mp4 --size 1920x1080
```

Preview in the browser while you write (live playback, scrubber, drag-and-drop a story file):

```bash
node preview.mjs examples/coffee-journey.json
# open the printed URL; add &frame=90&fps=30 to see one exact frame
```

Check a story without rendering:

```bash
node render.mjs my-story.json --check
```

If Chrome or ffmpeg are not where mapreel looks, set `MAPREEL_CHROME=/path/to/chrome` and `MAPREEL_FFMPEG=/path/to/ffmpeg`.

## The story file

```json
{
  "theme": "ink",
  "accent": "#ff5a36",
  "start": { "center": [106, 15], "zoom": 2 },
  "scenes": [
    { "type": "title", "text": "From bean to cup", "subtitle": "Vietnam to Seattle" },
    { "type": "fly", "to": [106, 15], "zoom": 11 },
    { "type": "highlight", "countries": ["VNM"], "label": "Vietnam" },
    { "type": "caption", "text": "Vietnam is the world's **No. 2** coffee grower" },
    { "type": "pin", "at": [108.04, 12.67], "label": "Buon Ma Thuot" },
    { "type": "route", "from": [108.04, 12.67], "to": [106.7, 10.78], "style": "arc", "label": "to the port" },
    { "type": "stat", "value": "11,900 km", "caption": "Ho Chi Minh City to Seattle" }
  ]
}
```

Coordinates are always `[longitude, latitude]`. Scenes play one after another; add `"parallel": true` to start a scene at the same time as the one before it (for example a caption during a camera move).

### Top-level keys

| key | type | default | meaning |
|---|---|---|---|
| `scenes` | array | required | the scenes, in order |
| `theme` | `"ink"` \| `"paper"` | `"ink"` | dark slate paper, or cream paper |
| `accent` | hex color | theme red | default color for highlights, routes, pins, underlines |
| `start` | `{center, zoom}` | first `fly` target, zoom 1 | where the camera starts |
| `hold` | seconds | `1` | extra time at the end |
| `title` | string | | free text, not rendered (use a `title` scene) |

### Scenes

Every scene also accepts `duration` (seconds) and `parallel` (boolean).

| type | required | optional | default duration | what it does |
|---|---|---|---|---|
| `title` | `text` | `subtitle` | 2.5 | full-screen title card with a marker underline |
| `fly` | `to` `[lon,lat]` | `zoom` (0.5–64) | 2 | eased pan/zoom (zooms out a little on long moves) |
| `highlight` | `countries` (ISO A3 list) | `color`, `label`, `labelAt` | 1.2 | lifts and colors countries; stays until `clear` |
| `route` | `from`, `to` | `style` (`arc` \| `geodesic` \| `straight`), `color`, `label`, `bend` (-1..1) | 2 | draws a line with an arrow head; stays until `clear` |
| `pin` | `at` | `label`, `color` | 0.8 | drops a pin with a label tag; stays until `clear` |
| `stat` | `value` | `caption`, `color` | 2.5 | big number over a dimmed map; numbers count up |
| `caption` | `text` | | 2 | lower-third caption; stays until the next caption or `clear`. Wrap words in `**…**` to mark them |
| `wait` | | | 1 | does nothing for a while |
| `clear` | | | 0.6 | fades out highlights, routes, pins and the caption |

`zoom` 1 shows about 360° of longitude across the short side of the frame; zoom 10 shows about 36°. Countries are looked up by ISO 3166-1 alpha-3 code (`"VNM"`, `"USA"`); the three Natural Earth shapes without an ISO code can be addressed by name (`"Kosovo"`, `"N. Cyprus"`, `"Somaliland"`). Unknown codes, bad coordinates and unknown scene types are reported with the scene index before anything renders; unknown fields give a warning.

## How rendering works

- `player.html` draws every frame on a single Canvas 2D. A frame is a pure function of the story and the time, so `?frame=N&fps=30` always gives the same pixels (checked: two separate loads of the same frame have the same PNG hash).
- The map is the Natural Earth 1:110m countries layer in a Natural Earth projection (`d3-geo`), rotated so the camera longitude is always in the middle. Camera moves use the van Wijk–Nuij smooth zoom path with ease-in-out.
- The "hand-cut" look comes from a small, fixed wobble added to each country edge in screen space (stable per vertex, so it does not shimmer), a drop shadow, paper texture and grain, all from a seeded random generator.
- `render.mjs` validates the story, starts a tiny local web server, opens the player in headless Chrome through `puppeteer-core`, steps through every frame, and pipes PNG frames into `ffmpeg` (H.264, yuv420p, CRF 20).
- No network access at runtime: map data, libraries and fonts are all in the repo.

## Limitations (v0.1)

- **No audio.** Videos are silent; add music or voice-over in any editor or with ffmpeg.
- **Coarse coastlines.** The 1:110m data is made for world and continent views. Zoomed in to a single province, coasts are blocky (that is part of the paper-cut look, but it is not precise). Small islands and micro-states are missing at this scale.
- **Rendering speed.** About 2.7–2.9 s of wall time per second of 1080×1920 video at 30 fps on an Apple-silicon Mac (a 23 s video took about 1 minute).
- **Label placement is simple.** Labels try a few positions and drop the oldest label when there is no room. Use `labelAt` or the camera to fix clashes.
- **One projection.** Very high latitudes and routes over the poles look stretched, as on any world map of this kind.
- **Latin, Latin Extended and Vietnamese text only** with the bundled fonts; other scripts fall back to system fonts.
- Long files with many highlights are not optimised; every frame reprojects the whole world (fast enough at 110m).

## Facts in the examples

The example stories are meant to be checkable:

- Distances are great-circle distances computed from airport/city coordinates with the haversine formula (Earth radius 6,371 km), rounded to 10 km (flights) or 100 km (coffee). Real flight and shipping paths are longer.
- "Five of the longest non-stop flights" lists routes that have been flown non-stop; it is not a current ranking, and schedules change.
- Coffee: Vietnam is the second-largest coffee producer after Brazil, mostly robusta, mostly from the Central Highlands (ICO / USDA FAS reports).
- Rice: about 90% of rice is grown in Asia, and China and India together grow more than half of the world's rice (FAOSTAT). The Mekong Delta grows about half of Vietnam's rice (Vietnam General Statistics Office).

## Data, code and font licenses

- Code: MIT, see [LICENSE](LICENSE).
- Map: [Natural Earth](https://www.naturalearthdata.com/) 1:110m Admin 0 countries, public domain, via the [`world-atlas`](https://github.com/topojson/world-atlas) 2.0.2 TopoJSON (`data/countries-110m.json`, ISC, see `data/LICENSE-world-atlas.txt`). Country names and borders are as drawn by Natural Earth; mapreel makes no claim about them. `data/iso-a3.json` maps the ISO numeric ids in that file to alpha-3 codes.
- Libraries (vendored, no CDN): `d3-geo` 3.1.2, `d3-array` 3.2.5, `topojson-client` 3.1.0, all ISC (`vendor/LICENSE-*.txt`).
- Fonts: [Oswald](https://github.com/googlefonts/OswaldFont) and [Caveat](https://github.com/googlefonts/caveat), SIL Open Font License 1.1 (`fonts/OFL-*.txt`), woff2 files taken from Fontsource.

## Built with an AI coding agent

mapreel was written with Claude (Anthropic's AI coding agent), directed and reviewed by a human. The renders in `media/` were produced by the code in this repository, unedited.
