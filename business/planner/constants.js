/* EightLook Smart Planner: every planning constant lives in this one file.
 *
 * STATUS: DRAFT (2026-12-30-draft3: draft2 + the OUTDOOR block; no draft2 value changed). Every value below is a planning assumption made by EightLook,
 * not a vendor figure. The technical team must review and approve each value
 * before launch. The review sheet is CONSTANTS-REVIEW-AR.md (kept with the study).
 *
 * Rules for editors:
 * - Change values here only. The engine modules (engine/*.js) read everything from this object.
 * - Bump CONSTANTS_VERSION whenever a value changes, so saved project files show
 *   which constant set produced their numbers.
 * - Units are in the names or comments. Distances are metres; storage is decimal (1 TB = 1000 GB).
 */
export const C = Object.freeze({
  CONSTANTS_VERSION: '2026-12-30-draft3',
  APPROVAL: 'pending-technical-review',

  /* ---------------------------------------------------------------- recording and storage */
  // Average H.265 bitrate per camera at about 15 fps, in Mbps, keyed by resolution in megapixels.
  // Used by: engine/storage.js (total bitrate), results page constants table.
  BITRATE_H265_MBPS: Object.freeze({ 2: 2, 4: 3, 6: 4, 8: 6, 12: 8 }),
  // Frame rate the bitrates above assume (shown in the constants table only).
  ASSUMED_FPS: 15,
  // H.264 needs about this multiple of the H.265 bitrate. Used by: engine/storage.js.
  H264_FACTOR: 1.8,
  // Horizontal pixels per resolution (MP). Used by: DORI distances (engine/optics.js).
  RES_HPX: Object.freeze({ 2: 1920, 4: 2560, 6: 3072, 8: 3840, 12: 4000 }),
  // Resolutions offered in the camera panel.
  RES_OPTIONS: Object.freeze([2, 4, 6, 8, 12]),
  // Average share of peak bitrate actually recorded, by how busy the site is. Used by: engine/storage.js.
  MOTION_FACTOR: Object.freeze({ low: 0.4, med: 0.6, high: 0.85 }),
  // Safety margin added to the calculated capacity (1.10 = +10%). Used by: engine/storage.js.
  STORAGE_HEADROOM: 1.10,
  // Hard-drive sizes we may suggest, in TB. Smallest size whose count fits the recorder bays wins.
  HDD_SIZES_TB: Object.freeze([2, 4, 6, 8, 10, 12, 16]),

  /* ---------------------------------------------------------------- recorder (NVR) */
  // Channel tiers we may suggest. Used by: engine/bom.js.
  NVR_CHANNEL_TIERS: Object.freeze([4, 8, 16, 32, 64]),
  // Drive bays per channel tier. Used by: engine/bom.js (drive count must fit).
  NVR_BAYS: Object.freeze({ 4: 1, 8: 2, 16: 2, 32: 4, 64: 8 }),
  // Above this many cameras the plan splits across several recorders.
  NVR_MAX_CHANNELS: 64,

  /* ---------------------------------------------------------------- network and power */
  // PoE switch port counts we may suggest. Used by: engine/bom.js.
  SWITCH_PORT_TIERS: Object.freeze([8, 16, 24, 48]),
  // Extra ports reserved for the recorder uplink and one spare.
  SWITCH_SPARE_PORTS: 2,
  // When no single switch is big enough, use several of this size.
  SWITCH_FALLBACK_PORTS: 24,
  // PoE budget = sum of camera draws x this factor, rounded up to POE_ROUND_W.
  POE_BUDGET_FACTOR: 1.25,
  POE_ROUND_W: 10,

  /* ---------------------------------------------------------------- cabling */
  // Cable per camera = horizontal run to the recorder (along the walls: |dx| + |dy|)
  // + CABLE_VERTICAL_M for drops/rises, then x CABLE_WASTE. Total rounded up to CABLE_ROUND_M.
  CABLE_VERTICAL_M: 6,
  CABLE_WASTE: 1.15,
  CABLE_ROUND_M: 10,
  // Metres per Cat6 box.
  CABLE_BOX_M: 305,

  /* ---------------------------------------------------------------- camera types (generic, no brands) */
  // fov = default horizontal field of view in degrees; range = default useful range in metres;
  // res = default resolution (MP); minFov/maxFov = allowed adjustment; poeW = typical power draw in watts.
  // Used by: camera placement, coverage, PoE budget.
  CAMERA_TYPES: Object.freeze({
    dome: Object.freeze({ fov: 90, range: 12, res: 4, minFov: 30, maxFov: 120, poeW: 6 }),
    bullet: Object.freeze({ fov: 60, range: 25, res: 4, minFov: 20, maxFov: 100, poeW: 8 }),
    ptz: Object.freeze({ fov: 60, range: 40, res: 4, minFov: 20, maxFov: 90, poeW: 25 }),
    fisheye: Object.freeze({ fov: 360, range: 9, res: 12, minFov: 360, maxFov: 360, poeW: 8 })
  }),
  CAMERA_TYPE_ORDER: Object.freeze(['dome', 'bullet', 'ptz', 'fisheye']),
  // Range limits for the range handle/slider, metres.
  RANGE_MIN_M: 2,
  RANGE_MAX_M: 60,
  // Max range a fisheye may be set to when a camera is switched to fisheye.
  FISHEYE_MAX_RANGE_M: 12,

  /* ---------------------------------------------------------------- optics */
  // Typical horizontal FOV (degrees) of common fixed lenses on a 1/2.8" sensor.
  // The panel shows the "equivalent lens" by interpolating this table. Vendor values vary by model.
  LENS_FOV_DEG: Object.freeze([[2.8, 100], [4, 85], [6, 54], [8, 40], [12, 27]]),
  // Pixel density per metre for Detect / Observe / Recognise / Identify (IEC 62676-4:2014 DORI).
  DORI_PPM: Object.freeze({ d: 25, o: 63, r: 125, i: 250 }),

  /* ---------------------------------------------------------------- facility sizing */
  // Floor area per camera (m2). This is the camera BUDGET for one floor: ceil(area / density).
  // Used by: the step 1 suggestion and automatic placement (engine/autoplace.js), which never exceeds it.
  // The area is the floor area MINUS excluded (privacy) rooms: they get no camera and no budget.
  // 2026-12-28 proposal (was warehouse 120, factory 100, workshop 80, showroom 50, office 45, restaurant 45,
  // clinic 40, other 60): the old values put at least one camera in every room and gave 9 cameras for a 150 m2 office.
  // draft2 (owner, 2026-12-28, provisional until the technical team reviews it): office 75 -> 60.
  CAMERA_DENSITY_M2: Object.freeze({
    warehouse: 150, factory: 120, workshop: 100, showroom: 70,
    office: 60, restaurant: 60, clinic: 80, other: 90
  }),
  // Room roles for automatic placement (by room key). key = always gets a camera first (entrances, circulation,
  // cash, goods); equip = equipment room, one camera if the budget allows; opt = only when the budget allows and the
  // room is at least AUTO.optMinM2; private = an excluded privacy zone by default (exam rooms): no camera, left out of
  // the coverage figure and of the camera budget. Any room can also be marked excluded by hand (room.excl in the
  // project file). Rooms not listed are opt. Per-facility overrides in ROOM_ROLE_BY_FAC.
  ROOM_ROLE: Object.freeze({
    r_hall: 'key', r_prod: 'key', r_bay: 'key', r_showfloor: 'key', r_dining: 'key', r_loading: 'key', r_store: 'key',
    r_reception: 'key', r_entrance: 'key', r_cashier: 'key', r_corridor: 'key', r_waiting: 'key',
    r_server: 'equip',
    r_office: 'opt', r_meeting: 'opt', r_kitchen: 'opt', r_room: 'opt',
    r_clinic: 'private'
  }),
  ROOM_ROLE_BY_FAC: Object.freeze({ restaurant: Object.freeze({ r_kitchen: 'key' }) }),
  MIN_CAMERAS_PER_FLOOR: 2,

  /* ---------------------------------------------------------------- defaults and limits for the form */
  DEFAULTS: Object.freeze({ fac: 'warehouse', area: 600, floors: 1, days: 30, hours: 24, activity: 'med', codec: 'h265' }),
  LIMITS: Object.freeze({
    area: Object.freeze([50, 10000]),   // m2 per floor
    floors: Object.freeze([1, 10]),
    days: Object.freeze([7, 180]),      // retention days
    hours: Object.freeze([1, 24]),      // recording hours per day
    planSide: Object.freeze([5, 200]),  // plan width/depth, m
    bgWidth: Object.freeze([5, 400])    // real width of an uploaded image, m
  }),

  /* ---------------------------------------------------------------- plan geometry */
  // Room edges and doors snap to this grid (m).
  SNAP_M: 0.5,
  // Smallest room that can be drawn (m per side).
  MIN_ROOM_SIDE_M: 1,
  // Coverage is sampled on a grid of this size (m); doubled while cells exceed COVERAGE_MAX_CELLS.
  COVERAGE_GRID_M: 0.5,
  COVERAGE_MAX_CELLS: 20000,
  // Sample layout proportions: width = sqrt(area x TEMPLATE_ASPECT).
  TEMPLATE_ASPECT: 1.5,
  TEMPLATE_MIN_W_M: 6,
  TEMPLATE_MIN_H_M: 5,
  // Door / opening widths (m). Wide openings are used between a work hall and a loading/work bay.
  DOOR_W_M: 1,
  WIDE_OPENING_W_M: 3,
  DOOR_MIN_W_M: 0.5,
  DOOR_MAX_W_M: 6,
  // Shared walls shorter than this get no automatic door in sample layouts (m).
  DOOR_MIN_SHARED_M: 1.5,
  // A tap within this distance of a wall (m, at 1:1 zoom it is scaled by the view) adds a door there.
  DOOR_PICK_M: 0.8,

  /* ---------------------------------------------------------------- 3D view */
  WALL_H_M: 3,
  CAMERA_MOUNT_H_M: 2.8,

  /* ---------------------------------------------------------------- automatic placement heuristics */
  AUTO: Object.freeze({
    maxPerRoom: 8,          // never more than this many cameras in one room
    optMinM2: 25,           // an 'opt' room needs at least this area (m2) to host an automatic camera (draft2: was 60)
    corridorPerCamM: 20,    // corridor-like rooms want one camera per this many metres of length
    minSpacingM: 1.5,       // keep cameras at least this far apart (rooms share walls)
    insetM: 0.3,            // distance from the wall corner to the camera
    smallRoomM2: 8,         // rooms below this area get no camera (except the equipment room)
    thinRatio: 3,           // length/width above this = corridor-like room
    bulletDiagM: 24,        // rooms with a diagonal above this get bullet cameras
    bulletCorridorM: 20,    // corridors longer than this get bullet cameras
    cornerFov: 90,          // dome in a corner
    wallFov: 110,           // dome on a wall middle
    bulletFov: 80,
    corridorEndFov: 60,
    corridorMidFov: 90,
    domeMaxRangeM: 20,
    bulletMaxRangeM: 40,
    minRangeM: 4,
    wallMidRangeFactor: 0.75
  }),

  /* ---------------------------------------------------------------- layout-aware placement (engine/autoplace.js) */
  // The optimiser scores candidate camera positions (corners, wall points, corridor ends, each aimed at the room
  // centre, straight into the room and at the doors in range) by the WEIGHTED floor they see, walls blocking the
  // view, and picks the best one at a time within the camera budget, then tries swaps that raise the score.
  // Weights are "square-metre equivalents": a sample point of 1 m2 in an ordinary room counts 1.
  PLACE: Object.freeze({
    sampleMaxN: 450,        // at most this many floor sample points (the grid widens on big plans)
    sampleMinM: 0.8,        // finest sample grid (m)
    wKey: 1.5,              // floor in key rooms (entrance halls, cash, goods, work floors)
    wCorridor: 2,           // floor in corridors and corridor-like rooms (length/width > AUTO.thinRatio)
    wOpt: 1,                // floor in optional rooms (offices, meeting rooms, kitchens)
    wEquip: 1,              // floor in the equipment room
    wEntranceM2: 30,        // each facility entrance (a door on an outside wall), seen from inside
    wDoorM2: 8,             // each inside door, seen from either side
    doorProbeM: 0.6,        // a door counts as seen when a camera sees this far into the room from its middle
    wallStepM: 8,           // extra camera spots along walls longer than twice this (m)
    dirMergeDeg: 12,        // aim directions closer than this are tried once
    swapPasses: 1,          // improvement passes after the first pick (2 gave the same layouts, slower)
    maxCandidates: 1500     // cap on candidate camera spots (very large plans)
  }),

  /* ---------------------------------------------------------------- weak coverage warning */
  // Coverage is "incomplete" below minCoverage or when any facility entrance is unseen. The warning card then offers
  // the cameras that would fix it (at most maxExtra more) and "improve positions" when moving the cameras gains at
  // least improveMinGain (share of floor) or covers an entrance.
  WEAK: Object.freeze({
    minCoverage: 0.80,
    maxExtra: 12,
    improveMinGain: 0.02
  }),

  /* ---------------------------------------------------------------- outdoor cameras (engine/outdoor.js) */
  // A1 completion (2026-12-30). Outdoor cameras watch a band ("apron") of depth apronM around the building rectangle
  // 0..W x 0..H. They sit wallOffsetM outside the outer wall, so the outer walls block their view into the building.
  // They are counted once (not per floor), never enter the indoor coverage figure, the indoor camera budget or the
  // weak-coverage advice, and have their own figure: the share of the apron they see (outCov).
  // Automatic rules: one camera at every facility entrance (an opening with a room on one side only), outside, looking
  // straight out; then facade cameras by facility type (FACADES):
  //   'all'   = every facade, from the building corners, looking along the wall (a second camera from the far corner
  //             when the facade is longer than facadeMaxRangeM) - sites with yards, loading areas or stock outside;
  //   'front' = the facade of the main (first) entrance, from both of its corners - shop/restaurant/workshop frontage;
  //   'none'  = entrances only - offices and clinics usually sit in shared buildings without their own yard.
  // Any facility whose building footprint (W x H) is at least largeSiteM2 is treated as 'all'.
  OUTDOOR: Object.freeze({
    apronM: 8,              // depth of the outdoor band around the building (m)
    type: 'bullet',         // default outdoor camera: an existing C.CAMERA_TYPES key (weatherproof bullet), no new product
    wallOffsetM: 0.3,       // outdoor cameras sit this far outside the outer wall (m)
    fov: 80,                // entrance cameras and cameras added by hand (degrees, within the bullet's min/max)
    rangeM: 15,             // entrance cameras and cameras added by hand (m)
    facadeFov: 70,          // corner cameras looking along a facade (degrees)
    facadeTiltDeg: 20,      // corner cameras turn this far away from the wall, so the wall does not fill their view
    facadeMinRangeM: 8,     // facade camera range = facade length, kept within these limits (m)
    facadeMaxRangeM: 30,
    minSpacingM: 2,         // an automatic outdoor camera is skipped when another one closer than this (m) looks the
                            // same way (within 90 degrees); two cameras on one corner looking along both walls are kept
    largeSiteM2: 1000,      // building footprint W x H from which every facility gets 'all' facades (m2)
    gridM: 1,               // outdoor coverage sample grid (m); doubled while cells exceed maxCells
    maxCells: 20000,
    FACADES: Object.freeze({
      warehouse: 'all', factory: 'all', workshop: 'front', showroom: 'front', restaurant: 'front',
      office: 'none', clinic: 'none', other: 'none'
    })
  }),

  /* ---------------------------------------------------------------- BOM extras (quantities only, no prices) */
  BOM_RACK_UPS_QTY: 1,
  BOM_MONITOR_QTY: 1
});

export default C;
