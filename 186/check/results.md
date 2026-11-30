# PR view phone checklist (#186), in Chrome's device mode

Run on 2026-11-30 against `t3/build-pr-view-feature` at `1c31b69` (all 12 slices and the polish PR),
on the fixture stack (`./dev-ctl start --scale 1k`), signed in as `tomsj`, on the recorded analysis
of `AdvanGrid/beghu#191` (`/AdvanGrid/beghu/pull/191/view`).

The owner decided that this delivery's phone check is done in Chrome DevTools' device mode, with
real devices later. `walk.mjs` drives the same engine and emulation from Playwright's Chromium:
Playwright's **iPhone 13** (390×664, DPR 3, iOS user agent) and **Pixel 7** (412×839, DPR 2.625)
descriptors, both with `isMobile` and `hasTouch` and both on Chromium, each in light and dark
`colorScheme`. Item 13 runs at 1280×800 with `hasTouch`. Taps are `touchscreen.tap`. Drags,
pinches and long presses are DevTools' `Input.dispatchTouchEvent`, as `web/e2e/phone.spec.ts` and
`touch.spec.ts` drive them. Every map tap is checked to have reached the map as a finger's
(`data-tapped="touch"`), not as the click that follows it.

Rerun it from `web/`: `DEV_APP_PORT=25273 node ../.dev/tmp/phonecheck/walk.mjs [iphone-light …]`.
It writes `results.json`, `shots/` and `videos/`.

## Results

| # | Item | iPhone 13 light | iPhone 13 dark | Pixel 7 light | Pixel 7 dark |
|---|---|---|---|---|---|
| 1 | Folded groups, drawer at half, no app chrome; pinch and drag | pass | pass | pass | pass |
| 2 | Tap a group: opens and fills the width, title names it; tap a part: to the middle, tab kept | pass | pass | pass | pass |
| 3 | Double-tap a part with parts inside: "Inside …", "↑ Up to …"; Up | pass | pass | pass | pass |
| 4 | A line's chip: Details on the line, route lit; Back; Go › | pass | pass | pass | pass |
| 5 | Drawer: drag by the handle and by the tabs to all three heights; handle tap; still tab tap | pass | pass | pass | pass |
| 6 | Back through each kind of step; zoom and place restored; lands on the PR panel | pass¹ | pass¹ | pass¹ | pass¹ |
| 7 | A purpose from Details: ≤ 8 blocks, its dot in the strip; "more ▾" | pass | pass | pass | pass |
| 8 | Colour by: the strip follows | pass | pass | pass | pass |
| 9 | "Drawn as" at the end of Details | pass | pass | pass | pass |
| 10 | Order of actions: time across, nothing overflows | pass² | pass² | pass² | pass² |
| 11 | iOS: no callout or selection on a long press, no page zoom on a double tap or pinch | needs a real iPhone, see bug 2 | needs a real iPhone, see bug 2 | iOS item; bug 2 shows here | iOS item; bug 2 shows here |
| 12 | Landscape (> 720 px): the desktop view, opens kept; and back | pass | pass | pass | pass |

| # | Item | 1280×800 touch, light | 1280×800 touch, dark |
|---|---|---|---|
| 13 | A long press shows the hover card; a tap among lines asks "Which line?"; pinch zooms | pass | pass |

¹ Back by `page.goBack()`, which drives the same history entries the phone's back gesture does.
The gesture itself isn't emulated.
² See observation O1 (the order lens's Key card on a phone).

No page errors or console errors in any run.

### What each item checked

1. 2 group blocks and no parts drawn; title "Whole system"; app header and footer hidden; the
   phone fills the screen; no horizontal overflow; every block within the map above the drawer
   (fitted). Drawer 310/664 px (iPhone) and 397/839 px (Pixel). Pinch round a point: zoom
   0.605 → 1.513 (iPhone) and 0.641 → 1.602 (Pixel), with the point under the fingers drifting
   **0.0** drawing px. One-finger drag by (−80, −50): the view moved by exactly (−80, −50). Neither
   selected anything, and `visualViewport.scale` stayed 1.
2. Changed opens at zoom 0.685 (iPhone) and 0.725 (Pixel), 374/390 and 396/412 px wide; its box
   opens on a tap. A part tapped on Elements comes to the middle of the map (0 px off) at zoom
   0.45 and Elements stays; a second part tapped on Details comes to the middle and Details stays.
3. `crates-analysis` double-tapped: open, title "Inside analysis", "↑ Up to crates", Elements at
   the inside level. Up folds it, picks it and Up goes.
4. On `crates-server`, the first row's chip selects the line (`sel=line:…`), switches to Details,
   lights 1 route and dims 9 items. ← Back returns to `crates-server` on Elements. Go › picks
   `crates-analysis` and the title follows.
5. Heights: start at half, drag by a tab up to full (563 / 738 px), by the handle down to 150, by
   the handle up to half, up to full, by a tab down to half, by a tab down to 150. No drag switched
   tabs. Handle tap toggles 150 ↔ half (`aria-expanded` follows). A still tab tap switches tabs and
   isn't a step.
6. Entered from the PR panel's own View link (`analyse-main`). Twelve steps: open a block (map
   tap), a pick in the list, Open inside, Up, a line's chip, Go ›, a jump to Details, a purpose
   fold, a double tap opening inside (map), a jump to Details, the purpose again from Details, and
   Start over. `history.length` went 15 → 27. After each `goBack()` the selection, title, map view
   (x, y, zoom), tab and Changed's open state equal what that entry was left with; at the start
   there's no ← Back; one more `goBack()` lands on `/AdvanGrid/beghu/pull/191`.
7. From Details' walkthrough, "The analysis crate: …": 8 blocks, its dot in the strip, title the
   purpose's name, no overflow. "more ▾" opens the whole key (12 rows) inside the screen and folds
   it again. All 4 top-level purposes by link: 8/8/8/8 blocks, each with its dot.
8. Chips start as `change:*`, the strip one line (< 40 px). Colour by "Product area": chips
   become its values (Platform and deploy, Dev and test tooling, …), `colour=` is in the URL, and
   it isn't a step.
9. On `crates-server` Details: "Drawn as" starts folded, nothing visible follows it, and it opens
   to 2 rows.
10. `data-dir="across"`, no time switch; every child of the order bar and the drawing's frame are
    within the screen's width, `scrollWidth` ≤ width with the drawer at half and at 150 px. Back to
    Modules: the map is fitted again.
11. See the table and bug 2. Checked here: the viewport meta is
    `width=device-width, initial-scale=1, viewport-fit=cover`; the phone has
    `touch-action: manipulation`, the map `touch-action: none` and `user-select: none` (blocks too);
    the map has a `gesturestart` listener (`DOMDebugger.getEventListeners`). A 900 ms long press on
    a block and on a drawer row selected no text and fired no `contextmenu`. A double tap and a
    pinch on the map leave `visualViewport.scale` at 1. **Needs a real iPhone:** Safari's
    callout, its selection loupe, and its own double-tap and pinch zoom. Chromium has no
    `-webkit-touch-callout` and never fires `gesture*` events, so none of these can be seen here.
12. Changed and its first box opened, then rotated: `Emulation.setDeviceMetricsOverride` with a
    landscape orientation plus the descriptor's landscape viewport (iPhone 750×342, Pixel
    863×360). The desktop view appears (Canvas tab, no drawer), both blocks stay open, the
    selection is kept and there's no overflow. Back to portrait: the drawer returns, both still
    open, same selection, ← Back still has its steps.
13. A 800 ms long press on a part shows the hover card with "Drawn as"; it stays after the finger
    lifts, picks nothing and selects no text; the next touch puts it away. A tap where lines run
    together shows "Which line?" with 6 lines, and a pick selects that line. A pinch takes the zoom
    0.85 → 2 with 0.0 px drift.

## Bugs

### Bug 1: on a phone the map starts at full size and glides to its fitted view on every load

- **Steps:** at a phone's size (iPhone 13 or Pixel 7), open `/AdvanGrid/beghu/pull/191/view`.
- **Expected:** the map shows from its first frame with the whole drawing fitted above the
  drawer. Desktop does this: one transform from its first frame (20.6, 3.6, z 0.85). The phone's
  drawer was fixed the same way in `e78fc59` ("no glide up from 0 on load"). And the order lens
  spec's comment calls a drawing "drawn at full size from the corner" wrong.
- **Actual:** the drawing appears at the canvas's default view (24, 24, **z 1**: 618 px wide on a
  390 px screen, running off the right edge), with `data-drawn` already set. It then glides
  about 330 ms to the fitted view (8, 115, z 0.605). In one of three loads it first jumped to
  **z 1.80** (1454 px wide) before gliding back out. Frame by frame (iPhone 13, three loads):

  ```
  run 1: 607ms 24,24,z1 → 612ms 32.6,15.5,z1.04 → … → 939ms 8,115.2,z0.605
  run 2: 681ms 24,24,z1 → 687ms 30.7,17.2,z1.04 → … → 1018ms 8,115.2,z0.605
  run 3: 1137ms 24,24,z1 → 1159ms 387,-74.6,z1.80 → … → 1478ms 8,115.2,z0.605
  ```
- **Where:** `web/src/pr-view/phone/Map.tsx:138`. The first placement calls `fitAll()`, which calls
  `go()` with its default 300 ms glide (`Map.tsx:66`), starting from wherever the canvas put the
  drawing. The first placement should be `go(…, 0)`.
- **Evidence:** `videos/bug-start-view-glide-iphone.webm` (one load and one reload); the end state
  is `shots/bug1-start-view-steady-pixel.png`. A screenshot is too slow to catch the 330 ms
  glide. Probes: `probe-fit.mjs` (phone frames), `probe-fit2.mjs` (desktop frames and the video).
- It also makes `data-drawn` unreliable as a "map ready" signal: the walkthrough's item 1 failed
  once on it before `openView` was made to wait for a steady view.

### Bug 2: a pinch outside the map zooms the whole page

- **Steps:** at a phone's size, open the view, then pinch outward with two fingers on the drawer
  (or the phone bar, or the drawer's list).
- **Expected (item 11):** the page doesn't zoom on a pinch.
- **Actual:** `visualViewport.scale` goes to **2.95** (iPhone, drawer), **3.3** (Pixel light,
  drawer) and **1.25** (bar and drawer list), and the phone's layout is magnified until the reader
  pinches back out. The map's own pinch is fine (scale stays 1).
- **Why:** the phone's root has `touch-action: manipulation` (`Phone.tsx:440`), which stops the
  double-tap zoom but allows pinch-zoom. `gesturestart` is prevented only on the map's viewport
  (`Canvas.tsx:1376`). Chrome on Android will do exactly what the emulation shows. Safari
  likely zooms too, since it also honours `manipulation` and only the map prevents its `gesture*`
  events, but that needs the real iPhone.
- **Note:** pinch-zoom of the drawer's text may be wanted for accessibility (WCAG 1.4.4). Whether
  to block it outside the map, or to change the checklist's wording, is the owner's call.
- **Screenshots:** `shots/iphone-light-11-after-drawer-pinch.png`,
  `shots/pixel-light-11-after-drawer-pinch.png`.

## Observations (not counted as bugs)

- **O1. Under the order lens, the phone shows the order view's Key card open over the drawing.**
  It covers about a third of the lifelines (`shots/*-10-order-lens.png`,
  `shots/*-10-order-lens-peek.png`) until its × is tapped, where the map's key is a one-line strip
  with "more ▾". Its row says "Splits into its parts: **double-click** its head", while the map's
  phone wording is "double-tap". Worth a look on the real device.
- **O2. On the phone, Start over is reachable only through a purpose's fold.** It lives in the View
  section, which Elements shows only at the PR's level and a purpose's. On the phone, every change to
  the canvas comes with a pick, which moves the drawer to a level without View, and Back undoes the
  change. A purpose's fold is that mode's start, so Start over is disabled there too. It becomes
  enabled only by opening something inside a purpose's fold and then picking the purpose again
  from Details. That's the path item 6 uses (`probe-start-over.mjs`). It works and counts as a
  step, but a reader is unlikely to find it.
- **O3. At 1280×800 with touch, a tap 4 px outside the Changed column's corner folds the column.**
  The spot is bare canvas (`elementFromPoint` is the viewport), and a mouse click there does
  nothing. Taps 30 px or more away do nothing. This is Chromium's touch adjustment, which snaps a
  tap onto the nearest tap target (the column's "▾ Changed" title). Real Chrome on a touch screen
  does the same, so it's expected, not the app's. `probe-empty2.mjs`,
  `shots/tablet-bug-tap-spot.png`.

## Needs a real device

- **Item 11 on an iPhone (Safari):** the long-press callout and selection loupe, and Safari's own
  double-tap and pinch page zoom (on the map and, for bug 2, off it).
- **Item 6's back gesture itself** (the edge swipe on iOS, the system back on Android). Here it's
  `history.back()`, which the gesture drives.
- **Item 12's real rotation:** here it's a viewport and orientation override. A real iPhone's
  landscape width depends on Safari's chrome and the safe area (Playwright's iPhone 13 landscape
  is 750 px).
- **WebKit itself** for all of 1–12. These runs are Chromium with an iOS user agent, as DevTools'
  device mode is.
- **Safe-area padding** (`viewport-fit=cover`): no notch or home indicator is emulated.

## Files

- `walk.mjs`: the walkthrough (items 1–13, six profiles); `results.json`: its last results;
  `run.log`: the full run's log (the tablet lines there are from before the script's fixes. Its
  final tablet results are in `results.json`).
- `shots/`: 128 screenshots, `<profile>-<item>-<moment>.png`, profiles `iphone-light`,
  `iphone-dark`, `pixel-light`, `pixel-dark`, `tablet-light`, `tablet-dark`.
- `videos/iphone-light.webm` (iPhone 13, light, items 1–12) and `videos/pixel-dark.webm` (Pixel
  7, dark, items 1–12). WebM, because the host has no `ffmpeg` to make `.mp4`.
- `videos/bug-start-view-glide-iphone.webm`: bug 1.
- Probes: `probe-fit.mjs`, `probe-fit2.mjs` (bug 1), `probe-start-over.mjs` (O2),
  `probe-lines.mjs`, `probe-empty.mjs`, `probe-empty2.mjs` (O3 and item 13's tap spots).
