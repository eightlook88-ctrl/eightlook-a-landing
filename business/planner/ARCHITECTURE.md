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
| `geometry.js` | Room edges, and `walls(rooms, openings)`, which returns the edges minus openings. Also hit tests, `visPoly` and `sees`. |
| `coverage.js` | `computeCoverage(plan, C)` returns `{cov, cells, covered, blind, vis, walls}`. It samples a grid, casts rays, and walls block the view. |
| `storage.js` | `calcStorage(p, C)`: Mbps, GB, TB, and TB with headroom. |
| `bom.js` | `calcBom(p, C)`: equipment rows keyed `cam_*`, `nvr`, `hdd`, `poe`, `cable`, `rack`, `monitor`. There are no prices. |
| `optics.js` | `doriDist` and `lensMm`. |
| `templates.js` | Facility layouts as data (`LAYOUTS`), `makeTemplate`, `autoDoors`, `suggestCount`. |
| `autoplace.js` | `autoPlace(plan, fac, C, nextId)`: the heuristic first layout. |
| `project.js` | The project schema: `newProject`, `parseProject` (validates, clamps and migrates), `serializeProject`, and the state wrapper. |
| `message.js` | The WhatsApp message contract: `buildMessage` and `SECTOR_AR`. |

## Data

**Project file** (`schema: "eightlook.smart-planner.project"`, `version: 1`) contains:
- `site`: facility, area, floors, days, hours, activity, codec;
- `plan`: `W`, `H`, `rooms[]`, `openings[]`, `nvr`, and the optional `bg` image as a data URL;
- `cams[]`;
- `state`: `nextId`, `autoDone`, `userEdited`;
- `constantsVersion`.

The same object, wrapped as `{v, project, ui}`, is kept in sessionStorage under `elb_planner_state`. That is how a language switch, a refresh or a back-navigation keeps the plan.

The interface language is stored in localStorage under `elb_lang`. A `?lang=ar|en` parameter overrides it.

**Schema changes:**
1. Bump `PROJECT_VERSION`.
2. Add a migration step in `parseProject`, which upgrades old files. Files newer than the page are rejected with an explanation.
3. Never remove a field without a migration.

## Extension points (not built in phase 1)

1. **Product catalogue.** BOM rows have stable keys (`nvr`, `hdd`, `poe`, `cam_dome` …). A future `catalogue.js` can map a key and its spec to SKUs and images without touching the engine. Prices stay out of the public page.
2. **Staff mode.** Load a project file from a customer, adjust it, and export a quote. Reuse `parseProject`, `calcBom` and the 3D module. Put the staff UI on its own route behind CRM login; do not add it to this public page.
3. **New camera types or lenses.** Add an entry to `C.CAMERA_TYPES` and to `LENS_FOV_DEG`, plus i18n labels and a palette icon. Coverage and BOM pick the new type up automatically.
4. **New facilities.** Add a layout to `LAYOUTS`, a density to `C.DENSITY`, a sector to `SECTOR_AR` and a chip in `index.html`. The chip must use the exact Arabic value the CRM expects.
5. **Multi-floor plans.** Today floors multiply one plan. A future version could hold `plans[]`, which needs schema v2 and a migration.
6. **PDF plans.** Rejected on purpose for now, to avoid a large PDF library. pdf.js could be added later as another lazy chunk.
7. **Constants approval.** When the team approves values, edit `constants.js`, change `CONSTANTS_VERSION`, and update the expected numbers in `verify-build.cjs`.

## 3D chunk

Sizes: about 611 KB minified, about 153 KB gzip. It is never requested before step 4.

To rebuild:
```
npm i three@0.188.0 esbuild@0.25   (in any scratch folder, not in this repo)
node business/planner/dev/build-3d.mjs <that folder>/node_modules
```

## Hard rules

- No external requests from planner code. The only external request on the page is the copied Google tag, the same as on `/business/`.
- Uploaded images are read on the device with FileReader and canvas. They are never uploaded.
- The WhatsApp line is 42 (`966539917542`). Only the events `whatsapp_click` and `call_click` are used, with the same fields as `/business/`.
- Keep the message contract (`[منشأة]` … `– <Arabic sector>` … `#CODE` last, under 700 chars). The CRM parser depends on it.
