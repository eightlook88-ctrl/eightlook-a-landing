# EightLook Smart Planner: architecture and extension points

Route: `/business/planner/`. Static files on GitHub Pages: no build step for the page itself, no server, no third-party requests.
The only build step is the 3D chunk, which is committed already built.

## Files

| Path | Role |
|---|---|
| `index.html` | Markup for the 6 steps. Contains the tracking blocks copied unchanged from `/business/`: the Google tag, and the CRM/ref-code/utm IIFE. |
| `planner.css` | Styles. Desktop is a two-column work area; under 900 px the canvas comes first and the tools sit in a bottom sheet. Print styles are included. |
| `app.js` | The UI only: state, rendering, pointer and touch input, language, persistence, the step flow and the WhatsApp link. It holds no formulas. |
| `i18n.js` | All UI strings: `I18N.ar` and `I18N.en`, with the same keys in both. |
| `constants.js` | Every technical number, with comments. This is the single source for the calculations; see `CONSTANTS-REVIEW-AR.md` in the study folder. |
| `engine/*.js` | Pure functions with no DOM access. Each takes `(data, C)` and can be imported in Node. |
| `3d/planner-3d.min.js` | three.js r188 plus `dev/view3d.src.js`, bundled by esbuild. It is loaded with `import()` only when step 4 opens. |
| `3d/fallback-2d.js` | A canvas projection with the same API, used when WebGL is unavailable. |
| `3d/three-LICENSE.txt` | The three.js MIT licence. |
| `dev/` | The source of the 3D view and the build script. Not loaded by the page. |

## Engine modules

| Module | Main exports |
|---|---|
| `geometry.js` | Room edges, and `walls(rooms, openings)`, which returns the edges minus openings. Also hit tests, `visPoly`, `sees`, `isExcluded(room, C)` (`room.excl`, else `ROOM_ROLE` = private) and `planArea` (area without excluded rooms). |
| `coverage.js` | `computeCoverage(plan, C)` returns `{cov, cells, covered, blind, vis, walls, doors}`. It samples a grid over the non-excluded rooms, casts rays, and walls block the view. `doorTargets` lists every opening as an **entrance** (a room on one side only, i.e. an outside wall) or an inside **door**, with probe points `PLACE.doorProbeM` inside; `doorStatus` says which a camera sees. |
| `storage.js` | `calcStorage(p, C)`: Mbps, GB, TB, and TB with headroom. |
| `bom.js` | `calcBom(p, C)`: equipment rows keyed `cam_*`, `nvr`, `hdd`, `poe`, `cable`, `rack`, `monitor`. There are no prices. |
| `optics.js` | `doriDist` and `lensMm`. |
| `templates.js` | Facility layouts as data (`LAYOUTS`), facility entrances on the outer wall (`ENTRANCES`, `entranceDoors`), `makeTemplate` (rooms carry `excl`), `autoDoors`, `suggestCount`. v4: `defaultNvr(rooms, C)` never picks an excluded room (equipment room, else office, else reception, else the last open room; `NVR_ROOM_KEYS`), and `nvrInPrivacy(plan, nvr, C)` returns the excluded room holding the recorder, if any. |
| `autoplace.js` | v3, layout-aware. `planBudget` = max(MIN_CAMERAS_PER_FLOOR, ceil(area of non-excluded rooms / CAMERA_DENSITY_M2)), 0 if every room is excluded. `buildModel` samples the floor (≤ `PLACE.sampleMaxN` weighted points; key rooms ×`wKey`, corridors ×`wCorridor`, plus `wEntranceM2`/`wDoorM2` per entrance/door) and builds candidate spots in corners, along walls (every `wallStepM`), at corridor ends, aimed at the room centre, along the long axis and at doors; each candidate's view is precomputed with wall occlusion. `optimise` picks greedily the candidate with the largest weighted gain (spacing `minSpacingM`, `maxPerRoom`), runs `swapPasses` of one-swap improvement, then fills the rest of the budget with a "second look" at the most important areas. v4: `autoPlace` then restarts once from the best spot of every room the first result left without a camera and keeps a strictly higher total weight (greedy + one swap could stop in a local optimum: clinic 150 m² took reception + waiting room although reception + corridor scores higher on the same weights). No new constant; only clinic 150 changed among the 32 sample layouts (8 facilities × 150/300/600/1500). Deterministic (ties go to the lowest index, then to the earlier start). Hosting rules: `canHost` (entrance rooms always; optional rooms from `AUTO.optMinM2`; excluded rooms never). `coverageAdvice(plan, cams, …)` returns `{weak, cov, doors, add:{cams, n, cov, reached}, improve:{cams, cov, worth}}` for the weak-coverage card (`WEAK.minCoverage` or any entrance unseen). Step 1 shows the same count as step 3. |
| `project.js` | The project schema: `newProject`, `parseProject` (validates, clamps and migrates), `serializeProject`, and the state wrapper. |
| `message.js` | The WhatsApp message contract: `buildMessage` and `SECTOR_AR`. |
| `outdoor.js` | A1 completion (12-30). Outdoor cameras live in the band of depth `OUTDOOR.apronM` around the building rectangle `0..W × 0..H` and carry `out: true`. `autoplaceOutdoor(plan, fac, C, nextId, existing)`: one camera outside every facility entrance (`outerEntrances`, looking straight out), then facade cameras by `OUTDOOR.FACADES[fac]` (`all` = the four corners, aimed along the walls, plus a camera from the far corner when a side is longer than `facadeMaxRangeM`; `front` = the side of the first entrance, both corners; `none`; any facility from `largeSiteM2` is `all`); skips a spot already held by a camera looking the same way. `computeOutdoorCoverage(plan, cams, C)` samples the band only, counts only outdoor cameras, walls block; null without outdoor cameras. `clampToApron`, `outwardDir`, `clipToApron` (cuts a drawn cone at the band edge). `computeCoverage` ignores outdoor cameras (indoor figure unchanged; `vis` still covers them for drawing); BOM/storage count an outdoor camera once, not per floor. |

## Data

**Project file** (`schema: "eightlook.smart-planner.project"`, `version: 2`) contains:
- `site`: facility, area, floors, days, hours, activity, codec;
- `plan`: `W`, `H`, `rooms[]` (each with `excl`: privacy zone, no cameras, out of coverage and budget), `openings[]`, `nvr`, and the optional `bg` image as a data URL;
- `cams[]`;
- `state`: `nextId`, `autoDone`, `userEdited`;
- `constantsVersion`.

The same object, wrapped as `{v, project, ui}`, is kept in sessionStorage under `elb_planner_state`. That is how a language switch, a refresh or a back-navigation keeps the plan.

It is also autosaved to localStorage under `elb_planner_saved` (`{v: 1, savedAt, project, ui}`, without the uploaded image if space runs out). A new tab with no session state offers "Continue your project / Start new"; nothing is overwritten while that card is open. Every storage call is wrapped, so the planner works with storage blocked.

The project can also travel as a **project code**: `ELP1.` + base64 of the project JSON without the image (`window.__planner.code()`), copied with the Copy button and pasted back from step 1. Undo/redo keeps up to 80 snapshots, taken at the end of each gesture.

The interface language is stored in localStorage under `elb_lang`. A `?lang=ar|en` parameter overrides it.

**v1 → v2 migration** (`MIGRATIONS[1]` in `project.js`): rooms get `excl = (key === 'r_clinic')`. Cameras are never removed, so a v1 camera inside an exam room stays until the customer moves it. Saved state (`{v: 1}` wrappers) and the `ELP1.` code prefix are unchanged; codes holding a v1 project migrate on paste.

**Recorder and privacy zones** (`app.js`, v4): the recorder never stays in a privacy zone. Ticking "privacy zone" on the room that holds it, or a room resize that leaves it inside one, moves it to `defaultNvr` with a message; dropping it into one at step 3 is refused (like cameras); a loaded or pasted project with the recorder in a zone opens unchanged, with a warning.

**Step 2 editing layer** (`app.js`, v4): at step 2 the cameras and the recorder are drawn dimmed (`data-quiet`, `pointer-events="none"`, no hit circles) and the selected room's outline and corner handles are drawn last, so a camera on a room corner never hides the handle. A handle's touch target never reaches past half the room's shorter side, so on a narrow room (a 1.5 m corridor on a phone) neighbouring corners do not steal each other's taps. Step 3 and the static plans are unchanged.

**Weak coverage** (`app.js`): below `WEAK.minCoverage` or with an entrance unseen, step 3 shows the card (needs N more → X%, «Add suggested cameras», «Improve positions»), red markers on unseen doors, and the coverage bar says «incomplete». Steps 4–6, the report and the WhatsApp coverage line say so too (message contract unchanged: the suffix only goes on the coverage line).

**Schema changes:**
1. Bump `PROJECT_VERSION`.
2. Add a migration step in `parseProject`, which upgrades old files. Files newer than the page are rejected with an explanation.
3. Never remove a field without a migration.

## Extension points (not built in phase 1)

1. **Product catalogue.** BOM rows have stable keys (`nvr`, `hdd`, `poe`, `cam_dome` …). A future `catalogue.js` can map a key and its spec to SKUs and images without touching the engine. Prices stay out of the public page.
2. **Staff mode.** Load a project file from a customer, adjust it, and export a quote. Reuse `parseProject`, `calcBom` and the 3D module. Put the staff UI on its own route behind CRM login; do not add it to this public page.
3. **New camera types or lenses.** Add an entry to `C.CAMERA_TYPES` and to `LENS_FOV_DEG`, plus i18n labels and a palette icon. Coverage and BOM pick the new type up automatically.
4. **New facilities.** Add a layout to `LAYOUTS`, a density to `C.DENSITY`, a sector to `SECTOR_AR` and a chip in `index.html`. The chip must use the exact Arabic value the CRM expects.
5. **Multi-floor plans.** Today floors multiply one plan. A future version could hold `plans[]`, which needs schema v3 and a migration.
6. **PDF plans.** Rejected on purpose for now, to avoid a large PDF library. pdf.js could be added later as another lazy chunk.
7. **Constants approval.** When the team approves values, edit `constants.js`, change `CONSTANTS_VERSION`, and update the expected numbers in `verify-build.cjs`.

## Private preview build

`b2b-study/preview-build.mjs` makes a self-contained copy for a sandboxed viewer: no Google tag, a no-op CRM sender, relative links, language as a plain `#ar`/`#en` hash, `window.ELB_PREVIEW = true` (hides file download and print, shows Copy code), the ES modules joined into one classic script, and classic copies of the 3D chunks (`window.__elb3d` / `window.__elb2d`). Change the source and rebuild; never edit the copy.

## 3D chunk

Sizes: about 611 KB minified, about 153 KB gzip. It is never requested before step 4.

To rebuild:
```
npm i three@0.188.0 esbuild@0.25   (in any scratch folder, not in this repo)
node business/planner/dev/build-3d.mjs <that folder>/node_modules
```

## A1: save and share the plan (off unless a build turns it on)

`window.ELB_PLANS = { api, viewBase, waSim? }` switches it on; only a build injects it (`b2b-study/a1-build/build-a1-test.mjs` for TEST). If it is missing or invalid (`readConfig` in `engine/plan-link.js`), `createPlans()` returns null and the planner is v5: same DOM, storage, message and requests (proved by `verify-a1-identical.cjs` against cbe6502).

| Path | Role |
|---|---|
| `render/plan-svg.js` | `planMarkup` / `staticPlan`, moved out of `app.js` unchanged (byte-identical output), shared with the view page. |
| `engine/plan-link.js` | Pure: `mintKeys` (uuid v4 projectKey + 128-bit base64url token, crypto only), `validKeys`, `snapshotOf` (parseProject-normalised, no image, no savedAt, so the same project always gives the same bytes), `resultsOf` (numbers only), `saveBody`, `readConfig`. |
| `plans.js` | Step 6: POST `<api>/api/public/plans`, states saving / ok / failed (one automatic retry after 2 s, «إعادة المحاولة», «أرسل بدون المخطط الآن…»), WhatsApp button blocked in the capture phase while saving or failed (so no `whatsapp_click` either), 409 `already_sent`/`key_conflict` => one new pair with `parentPlanNo`. TEST only (`waSim`): the WhatsApp button opens a simulator that POSTs `<api>/api/dev/plans/wa-sim`. |
| `p/index.html`, `p/view.js`, `p/view.css` | Read-only page `/p/?k=<token>`: GET `<api>/api/public/plans/view`, 2D (`render/plan-svg.js`), 3D (the same chunk, lazy), the frozen results, banner «تقديرية — تُعتمد بعد المعاينة», one «غير متاح» page for every failure. noindex, no-referrer, no tracking, no storage. |

Keys: the pair is kept beside the project (`plan: {k, t, p?, n?}` in the session and local wrappers), never inside it, so it never reaches the project file, the `ELP1.` code, undo, or the snapshot. A pair is minted at the first save of a project; reload, a second tab that continues the saved project, double taps and retries reuse it. Start over, "start new", an opened file and a pasted code are new projects (new pair). Changing the facility or re-applying the sample layout edits the same project.

Message: after a successful save only, `buildMessage({..., plan: {no, url}})` adds `رقم المخطط: EL-XXXXX` and `المخطط: <viewBase>?k=<token>` (EN `Plan no.:` / `Plan:`) right before the blank line that precedes `#CODE`. Without `plan` the text is byte-identical to v5. The CRM parser finds the token with `<host>/p/?k=`, so `viewBase` must be `<origin>/p/` on a host listed in the server's `PLANS_VIEW_HOSTS`.

## A1 completion (12-30): outdoor cameras, technician edit mode, PDF

- Outdoor: auto layout = indoor `autoPlace` + `autoplaceOutdoor` (step 1 shows that total). Manual: palette «كاميرا خارجية» (tap/drag onto the band; keyboard puts one outside the front wall), and the «كاميرا خارجية» box in the camera editor moves a camera in or out. The 2D plan draws the band (`data-apron`) only when an outdoor camera exists or the outdoor palette is armed; the interactive view opens a side to the band only when an outdoor camera or its cone reaches it (all sides while the palette is armed), outdoor cones in blue, markers as blue squares (`data-out`). 3D (`d.apron`, `cams[i].out`) and the 2D fallback draw the yard and blue cones. Step 5/6 summary, print report and 3D line show «التغطية الخارجية: X%». The WhatsApp message is unchanged (outdoor cameras are inside its camera total and per-type counts). Project schema stays version 2; `out` is written only when true.
- `resultsOf` (engine `smart-planner/1 v6`) adds `outCams` (count) and `outCov` (integer 0–100, null when there is no outdoor camera). `coverage` stays the indoor figure.
- Technician edit mode (`edit.js`): only with `ELB_PLANS` and the fragment `#edit=<token>` (removed from the URL with `history.replaceState` as soon as `edit.js` is evaluated; the token then lives only in this tab's `sessionStorage.elb_planner_edit`, so a reload continues; `?edit=` is not supported). GET `<api>/api/public/plans/edit?t=<token>` → `{planNo, version, snapshot, lang, title, approvedVersion}`; banner «مراجعة الفني — EL-XXXXX (نسخة N)»; WhatsApp/call/send card hidden; customer save (`plans.js`) and customer storage keys off (own session key `elb_planner_edit`). «حفظ المراجعة» POSTs `<api>/api/public/plans/edit` `{t, snapshot, results}` → `{planNo, version}`; 404 = invalid link. Without `ELB_PLANS`, `?edit` is ignored.
- View page: outdoor line from `results.outCov` (absent on older plans), cameras list, «طباعة / حفظ PDF» (`window.print()`, hidden in the private preview); print CSS prints brand, plan number, the 2D plan (also from the 3D tab), summary and cameras list.

## Hard rules

- No external requests from planner code. The only external request on the page is the copied Google tag, the same as on `/business/`. A1 exception, only when `ELB_PLANS` is set: the save request to the configured API.
- Uploaded images are read on the device with FileReader and canvas. They are never uploaded.
- The WhatsApp line is 42 (`966539917542`). Only the events `whatsapp_click` and `call_click` are used, with the same fields as `/business/`.
- Keep the message contract (`[منشأة]` … `– <Arabic sector>` … `#CODE` last, under 700 chars). The CRM parser depends on it.

## Reading an uploaded plan (phase 1, owner-approved 2027-01-01, local build)

| Path | Role |
|---|---|
| `engine/plan-read.js` | Pure functions on RGBA pixels, with no DOM, network or AI, and its own tunables (`READ`; `constants.js` and `constantsVersion` unchanged). <br>`readPlan(img)` returns:<br>• `crop` (phone bars);<br>• the Otsu threshold;<br>• long horizontal and vertical lines;<br>• camera candidates from red symbols: `conf` is `ok`, `dir` (direction unclear), `pair` (a double-size blob split in two while symbol sizes vary) or `odd` (a framed filled symbol such as a rack box, or an outsized blob), and specks and red text are `ignored`, which is counted;<br>• the building rectangle plus alternatives;<br>• full-span partitions (guillotine split).<br>`toPlan(reading, sel, mpp, apronM)` converts to metres: cameras inside the building are indoor, cameras within the band are outdoor, and cameras beyond the band go to `far`. It also returns `bg.bx/by/wm`, so the drawing stays aligned. |
| `import-ui.js` | The review screen, loaded with `import()` on «حلّل المخطط على جهازك». It shows the reading over the image: draggable building corners, partitions toggled by tap, and cameras that can be selected, rotated, flipped, counted or not, and set to one/two for a pair, plus "+ camera". <br>It lists every question: scale (required; the customer types the building width, and the length is an optional cross-check that blocks at more than 3% difference until acknowledged), outline, partitions, unsure directions, pairs, odd symbols, cameras more than 8 m out (put them on the band edge or leave them out), and cameras in other colours. **Transfer** stays disabled until all of them are answered. |
| `app.js` | • The `inFile` handler keeps the canvas pixels in memory (`U.impPix`, before the WebP encode, never stored) and shows `#readBox`.<br>• `applyImport` replaces the plan in one undo step. Rooms are `r_room`. Cameras are bullets, created through the same rules as the palette paths: outdoor ones are clamped to the band; an unknown direction faces the room centre, or outward for outdoor cameras. Then `defaultNvr`, `site.area` = footprint, and `autoDone` + `userEdited` are set, so step 3 never auto-places over them.<br>• **View-only** additions, with the project, 3D, snapshot and message unchanged:<br>  – `U.rot`: rotate 90° clockwise. Plan (x, y) is drawn at (H − y, x). `fitView` rotates the margins, `toSvg` inverts the transform, and texts turn back so they stay readable. Rotation turns on automatically only for imported plans whose long side runs against the screen.<br>  – `U.big` (`body.big-stage`): the plan gets the whole work area.<br>  – `iconScale()`: icons shrink to 0.6–1 only when the median distance between neighbouring cameras on screen is under 30 px. |
| `engine/project.js` | `bg.bx/by` (the image offset in metres) are kept when present. When absent, the project and drawing are unchanged. |

Privacy: the image and pixels never leave the device. The saved-plan snapshot already drops `bg` (`plan-link.js`), and the WhatsApp message carries no image.

## Smart plan, phase 2 (owner-approved 2027-01-02, local build and tests only)
- `engine/obstacles.js`: `plan.obst = [{id,x1,y1,x2,y2,k:'rack'|'wall'}]` block the view (coverage, outdoor, autoplace)
  but do not split rooms. `planWalls(plan)` = room walls + obstacles; with no obstacles it equals `walls()` exactly.
  Saved only when non-empty (parseProject clamps, max 400, length >= 0.3 m). Cameras read from a client plan keep `from:'plan'`.
- `engine/blind.js`: `blindZones(rc, plan)` groups uncovered grid runs into numbered zones, one per room (step 3 list,
  results, print, view page). `engine/report.js`: `calcReport()` = camera schedule (place, source, direction arrow,
  lens, cable run, >90 m flag) + accessories (connectors, patch cords, panels, conduit, boxes, brackets, UPS, cabinet U,
  extenders). Tunables in `ACC` (outside constants.js, so CONSTANTS_VERSION is unchanged).
- `engine/autoplace.js`: aisle-end candidates in rooms with rack rows; extra-camera allowance max(WEAK.maxExtra,
  budget/3); per-room cap max(AUTO.maxPerRoom, area/150 m2) (rooms up to 1200 m2 unchanged); when the greedy run
  leaves an entrance unseen, a second run first gives each unseen entrance its best candidate (`entranceFirst`).
  Layouts whose entrances were already seen are untouched.
- `engine/plan-read.js`: each inside line gets `kind` rack|wall (broken line = racks), `outlineGaps()` proposes
  entrances, `suggestKeys()` proposes area types (racks -> store, thin -> corridor, biggest -> facility main floor).
- Review (`import-ui.js`): tap a line to cycle wall / racks / off; entrances (proposed + "+ entrance" tap on the
  outline) and area types are required confirmations; doors between areas (default on); drawn camera type; unsure
  directions show the suggested direction dashed. Step 2: rack tool, rack-row generator per room, obstacle edit.
  Symbol-size button (auto / small / large) in the zoom bar.
- Tests (study folder, not in the repo): unit-p2.mjs, accept-p2.cjs (both real plans, desktop + phone).

## Uploaded plan = the geometry (root fix, 2027-01-02)
- Two separate paths: sample layout (`applyTemplate`, no `plan.src`) and uploaded plan (`plan.src='upload'`).
- Upload removes the sample rooms/openings/racks/cameras (one undo step), keeps the image, and opens the reading review at once.
- Until the reading gives a scale (`bg.bx` set by `applyImport`): no step 3, no room drawing, no metres or coverage (`pendingRead()`, body class `plan-pending`). `ensureRooms()` never brings the sample back over an upload.
- Scale: building width, or any picked line of known length (`st.cal`, review). Inside doors = breaks in the wall cuts (`innerDoors` / `lineGaps` in plan-read.js); assumed doors are marked `ass:true` and listed to confirm.
- Report: coverage by area (`areaCovHtml`). 3D uses the same walls as coverage (`sceneData`).
- 3D: rack rows go as `data.racks` (uprights, beams, shelves, goods; 2.4 m high, 1 m deep), other walls as `data.walls`. Coverage still treats racks as view-blocking. The same rack code was added to dev/view3d.src.js AND written into 3d/planner-3d.min.js by hand (no npm tools on this PC); the next rebuild with build-3d.mjs gives the same result from the source.
- 2D: cameras read from the plan (`from:'plan'`) wear a green ring; legend #camLegend at step 3.
- Not done: room-name reading (no OCR engine), scale-bar reading.

## Network design N1 (owner-approved 2027-01-02, local build and tests only)
What this phase adds:
- `engine/network.js` (pure). `buildNetwork(P, C, bom, {calibrated})` returns:
  - `rack`;
  - `nodes` (main switch, edge switches, PoE extenders);
  - `links` (camera→device, device→cabinet, copper / fibre, metres or null);
  - `rec` (channels, drives);
  - `cab` (cabinet contents, U, UPS);
  - `cable`;
  - `boq` (generic network items);
  - `warn` (e / w / i).
- Its planning figures sit in `NET`, not in constants.js, so `constantsVersion` and every existing output stay unchanged. They are owner-approved starting assumptions, not product specs:
  - switches 8/16/24/48 ports;
  - 25% PoE margin;
  - 90 m copper link, 100 m channel;
  - fibre beyond.

Where the main cabinet goes:
- An `r_server` room holds it; this is settled.
- Else a place is PROPOSED (office/reception or the wall nearest the cameras, never a private room) and must be confirmed:
  - either «أؤكد هذا المكان», which moves `P.nvr` there;
  - or by dragging the recorder.
- Either way this stores `P.net = {ok:true}`.
- `P.net` is absent until then, so old projects and snapshots stay byte-identical.

Other rules:
- **Far cameras.** Cameras beyond the 90 m copper link are grouped round edge switches, linked by copper if within the link, else fibre.
- **PoE extender.** A group of 1–2 low-power cameras gets an extender on the cable route when copper stays within the link on both sides.
- **Calibration.** `P.plan.bg.cal` is set only when the imported scale came from a line of known length. An imported plan without it shows no cable lengths (`cable: null`, warning `nw_nocal`). Drawn and sample plans use the typed sizes.

UI:
- Step 3: the «أجهزة الشبكة على المخطط» toggle (view only), drawn by `netLayer` in render/plan-svg.js.
- Step 5: the `#netCard` card.
- **Customers** see the summary, the cabinet question and the rack / calibration / draft notes.
- **Staff** see per-device ports and PoE, the cabinet, cables and the network BOQ. Staff means:
  - the technician review (`#edit=`);
  - or `?staff=1` on localhost only.
- Hook: `window.__planner.network()`.

Not in N1 (later phases, each needs owner approval):
- device library with drag and drop;
- logic and cabinet views;
- 3D devices;
- report / PDF and BOQ merge;
- catalogue models.

Existing BOM, report, message and cable figures are untouched.

### N1 acceptance (2027-01-02): one source for the list, the report and the card
- Before: `calcBom` ran every cable straight to `P.nvr` (the old default spot) and `calcReport` added one extender per
  run over 90 m, while the network card routed through edge switches: two different totals (A 4,700 m + 28 extenders vs
  2,385 m; B 5,020 m + 29 extenders vs 2,420 m).
- Now `bom()` = `applyNetwork(calcBom(...), buildNetwork(...))`: switches (main / floor / edge), extenders, edge boxes,
  fibre, copper metres and the cabinet/UPS come from the design; `calcReport(..., b, b.net)` takes runs, panels,
  conduit from the same design; cabinet/UPS/extenders are no longer repeated in the accessories. The card shows `b.cableM`.
- Ports: main = its cameras + one per edge device + recorder + floor risers; edge = cameras + uplink; PoE per port
  (extender feed = cameras + loss, limit 30 W) with a 25% budget margin.
- Storage: raw drives, RAID 5 / RAID 6 usable and days (note when RAID 5 would fall short), recorder bitrate (staff).
- Floors: indoor parts repeated per floor (as the recorder counts them), outdoor once, a floor switch per upper floor.
- Saved places: `P.net.dev` (edge devices + their cameras) written on confirm / NVR drag, parsed by project.js,
  reopened unchanged; "re-place automatically" button for staff and customers.
- Customer view: summary + warnings for the cabinet / calibration / draft only; the printed report carries the same
  summary, never the staff details (ports, PoE, RAID, per-device links).

### N1 close (owner 2027-01-02): options, outdoor enclosures, manufacturer figures
- `p.net.opt` (saved even before the cabinet is confirmed; defaults are not stored): `raid` 0/5/6 re-chooses the drives
  (smallest size whose count, parity included, fits the bays and holds the need + headroom; error `nw_raidFit` if not);
  `edgeUps` adds a small UPS per edge switch (switch + PoE / efficiency, PF, <= 80% load); `poeEff` / `upsPf` are the
  manufacturer's figures and take priority over the defaults (0.9 / 0.6), labelled as such for the team.
- Outdoor enclosures are automatic: an edge device serving only outdoor cameras, or standing on / beyond the outline,
  gets an outdoor cabinet (switch, IP55+) or a sealed box (extender, IP66) instead of the indoor wall box.
- Customer: the storage choice and the edge-UPS choice; the team also enters the manufacturer's figures.
- Local preview (b2b-study preview-server.cjs) strips the Google tag and keeps every cross-origin request inside the
  page: no real events to Google or the CRM from local testing. The page files are unchanged.
