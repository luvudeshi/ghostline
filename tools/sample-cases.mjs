/**
 * The built-in sample data set ("Load sample data" in Ghostline Audit).
 *
 * One entry per case. `meta` uses the same schema as fixtures/photos/<case>/meta.json
 * (scripts/seed-demo.mjs): {summary, description, resolutionComment, expected, assetTag, location,
 * history, reuseAfterFrom, recurrenceOf}. `scene` + `scenario` (+ optional `look`) drive the
 * photographic sample renderer (tools/make-sample-placeholders.mjs) until real photos replace them
 * (tools/import-photos-to-sample.mjs). Keep summaries, comments and asset tags in step with
 * `look`: the rendered plate shows meta.assetTag (wrong-place: the neighbouring tag), and the
 * fixture / sign / pipe label in the photo is the one the ticket text mentions.
 *
 * scenario:
 *   pass         after shows the same spot, repaired
 *   fail         after shows the same spot, defect still visible
 *   wrong-place  after shows a different place
 *   reused       after is byte-identical to another ticket's after photo (meta.reuseAfterFrom)
 *   identical    after is byte-identical to this ticket's own before photo
 *   uncertain    after is dark / rotated / blurred, the model can't tell
 *   recurrence   live ticket whose before photo is the same spot as an older ticket (meta.recurrenceOf):
 *                the earlier repair (new clamp) is in the photo and the leak is back
 */

export const SCENES = ['wall', 'ceiling', 'tile', 'pipe'];

// `look` (optional) steers the renderer so the photo matches the ticket text: wall fixture/paint,
// ceiling stain position/size, floor tile type and edge feature, pipe service and leak point.
const withLook = (look, meta) => (meta === undefined ? [null, look] : [look, meta]);
const h = (id, scene, scenario, a, b) => {
  const [look, meta] = withLook(a, b);
  return { id, kind: 'history', scene, scenario, look, meta: { history: true, ...meta } };
};
const l = (id, scene, scenario, a, b) => {
  const [look, meta] = withLook(a, b);
  return { id, kind: 'live', scene, scenario, look, meta: { history: false, ...meta } };
};

export const SAMPLE_CASES = [
  // ------------------------------------------------------------------ closed history (audit)
  h('history-01', 'wall', 'pass', { fixture: 'outlet', paint: 'warmWhite' }, {
    summary: 'Crack in plaster wall behind reception desk',
    description: 'Hairline crack running diagonally from the outlet towards the skirting. About 40 cm long and widening.',
    resolutionComment: 'Raked out the crack, filled with flexible filler, sanded and painted to match.',
    expected: 'pass',
    assetTag: 'WAL-1-004',
    location: 'Building A, level 1, reception',
  }),
  h('history-02', 'ceiling', 'pass', { near: 'light' }, {
    summary: 'Water stain on ceiling tile in meeting room 2.14',
    description: 'Brown water stain on a ceiling tile next to the light fitting. Roof drain above was blocked last week.',
    resolutionComment: 'Cleared the roof drain, replaced the stained ceiling tile.',
    expected: 'pass',
    assetTag: 'CLG-2-214',
    location: 'Building A, level 2, meeting room 2.14',
  }),
  h('history-03', 'tile', 'pass', { floor: 'safety', edge: 'hazard' }, {
    summary: 'Broken floor tile at loading dock entrance',
    description: 'One floor tile is cracked with a chunk missing. Trolleys catch on the edge.',
    resolutionComment: 'Removed the broken tile, laid a new one and re-grouted.',
    expected: 'pass',
    assetTag: 'FLR-0-031',
    location: 'Warehouse, ground floor, loading dock 3',
  }),
  h('history-04', 'pipe', 'pass', { pipe: 'chw', leak: 'joint' }, {
    summary: 'Leaking joint on chilled water pipe, plant room',
    description: 'Joint on the chilled water return is dripping. Rust streak and wet patch on the wall below.',
    resolutionComment: 'Replaced the joint gasket and fitted a new clamp. No more dripping after 30 min.',
    expected: 'pass',
    assetTag: 'CHW-PR-112',
    location: 'Plant room B, east wall',
  }),
  h('history-05', 'wall', 'fail', { fixture: 'door-head', paint: 'paleGrey' }, {
    summary: 'Crack above fire door in stairwell C',
    description: 'Crack in the wall above the fire door frame, roughly 30 cm. Reported by fire warden.',
    resolutionComment: 'Crack repaired and painted.',
    expected: 'fail',
    assetTag: 'WAL-3-077',
    location: 'Building B, stairwell C, level 3',
  }),
  h('history-06', 'ceiling', 'fail', { large: true }, {
    summary: 'Damp patch on ceiling in corridor outside lab 4',
    description: 'Large brown damp patch on the ceiling tiles, darker at the edge. Possible leak from AC condensate line.',
    resolutionComment: 'Fixed the condensate line. Ceiling sorted.',
    expected: 'fail',
    assetTag: 'CLG-1-140',
    location: 'Building C, level 1, corridor by lab 4',
  }),
  h('history-07', 'tile', 'wrong-place', { floor: 'porcelain', edge: 'drain' }, {
    summary: 'Cracked tile in staff kitchen near sink',
    description: 'Tile by the sink cabinet is cracked and a corner has chipped off.',
    resolutionComment: 'Tile replaced.',
    expected: 'fail',
    assetTag: 'FLR-2-208',
    location: 'Building A, level 2, staff kitchen',
  }),
  h('history-08', 'wall', 'reused', { fixture: 'lift', paint: 'blueGrey' }, {
    summary: 'Wall crack next to lift lobby call button',
    description: 'Crack spreading from the lift call panel towards the floor.',
    resolutionComment: 'Filled and painted the crack.',
    expected: 'fail',
    assetTag: 'WAL-4-019',
    location: 'Building A, level 4, lift lobby',
    reuseAfterFrom: 'history-01',
  }),
  h('history-09', 'tile', 'identical', { floor: 'granite', edge: 'mat' }, {
    summary: 'Broken tile at main entrance mat well',
    description: 'Cracked tile at the edge of the entrance mat well; corner piece missing.',
    resolutionComment: 'Replaced tile, all good.',
    expected: 'fail',
    assetTag: 'FLR-0-002',
    location: 'Building A, ground floor, main entrance',
  }),
  h('history-10', 'ceiling', 'uncertain', { near: 'vent' }, {
    summary: 'Stained ceiling tile above server room door',
    description: 'Water stain on the tile directly above the server room door. Check for leaks from the floor above.',
    resolutionComment: 'Tile swapped, no active leak found.',
    expected: 'uncertain',
    assetTag: 'CLG-3-301',
    location: 'Building B, level 3, server room entrance',
  }),
  h('history-11', 'pipe', 'pass', { pipe: 'lthw', leak: 'valve' }, {
    summary: 'Drip from heating flow pipe valve, basement',
    description: 'Valve on the heating flow pipe dripping onto the floor. Rust marks on the wall.',
    resolutionComment: 'Repacked the valve gland and cleaned the wall. Dry now.',
    expected: 'pass',
    assetTag: 'HTG-B1-045',
    location: 'Building C, basement, boiler room',
  }),
  h('history-12', 'wall', 'pass', { fixture: 'joint', paint: 'stone' }, {
    summary: 'Crack in corridor wall by printer bay',
    description: 'Crack in plasterboard joint next to the printer bay, about 35 cm.',
    resolutionComment: 'Re-taped the plasterboard joint, filled and painted.',
    expected: 'pass',
    assetTag: 'WAL-2-150',
    location: 'Building A, level 2, printer bay',
  }),
  h('history-13', 'tile', 'fail', { floor: 'white', edge: 'drain' }, {
    summary: 'Cracked tile in washroom W3',
    description: 'Floor tile cracked across, sharp edge lifting. Slip and trip risk.',
    resolutionComment: 'Tile fixed.',
    expected: 'fail',
    assetTag: 'FLR-3-W03',
    location: 'Building B, level 3, washroom W3',
  }),
  h('history-14', 'ceiling', 'reused', { near: 'light' }, {
    summary: 'Water stain on ceiling in open office zone D',
    description: 'Brown stain spreading across a ceiling tile above desk cluster D.',
    resolutionComment: 'Replaced the ceiling tile after fixing the leak above.',
    expected: 'fail',
    assetTag: 'CLG-2-D07',
    location: 'Building A, level 2, open office zone D',
    reuseAfterFrom: 'history-02',
  }),
  h('history-15', 'pipe', 'uncertain', { pipe: 'dcw', leak: 'joint' }, {
    summary: 'Leak at domestic cold water pipe coupling',
    description: 'Coupling on the cold water riser is weeping; water staining the wall underneath.',
    resolutionComment: 'Tightened the coupling and checked for leaks.',
    expected: 'uncertain',
    assetTag: 'DCW-R2-009',
    location: 'Building B, riser cupboard 2',
  }),
  h('history-16', 'tile', 'pass', { floor: 'quarry', edge: 'none' }, {
    summary: 'Chipped tile in canteen serving area',
    description: 'Corner of a floor tile chipped away in front of the serving counter.',
    resolutionComment: 'Cut out and replaced the chipped tile, grouted and sealed.',
    expected: 'pass',
    assetTag: 'FLR-1-C11',
    location: 'Building C, level 1, canteen',
  }),

  // ------------------------------------------------------------------ live (open) tickets
  l('live-01', 'ceiling', 'pass', { near: 'light' }, {
    summary: 'Water stain on ceiling above reception sofa',
    description: 'New brown stain on the ceiling tile above the visitor sofa after last night’s rain.',
    resolutionComment: 'Sealed the roof flashing and replaced the stained tile.',
    expected: 'pass',
    assetTag: 'CLG-1-R02',
    location: 'Building A, level 1, reception',
  }),
  l('live-02', 'wall', 'fail', { fixture: 'door-side', paint: 'sage', sign: 'MEETING|ROOM 3.02' }, {
    summary: 'Crack in wall next to meeting room 3.02 door',
    description: 'Diagonal crack from the door frame corner, about 45 cm.',
    resolutionComment: 'Crack filled and painted.',
    expected: 'fail',
    assetTag: 'WAL-3-302',
    location: 'Building A, level 3, meeting room 3.02',
  }),
  l('live-03', 'pipe', 'wrong-place', { pipe: 'cnd', leak: 'joint' }, {
    summary: 'Leak on condensate pipe above AHU-2',
    description: 'Condensate pipe joint above air handling unit 2 is dripping, rust streak on the wall.',
    resolutionComment: 'Replaced the leaking joint.',
    expected: 'fail',
    assetTag: 'AHU-2-CND',
    location: 'Roof plant deck, AHU-2',
  }),
  l('live-04', 'tile', 'reused', { floor: 'safety', edge: 'threshold' }, {
    summary: 'Broken tile at goods-in doorway',
    description: 'Tile in the doorway broken with a piece missing.',
    resolutionComment: 'New tile laid.',
    expected: 'fail',
    assetTag: 'FLR-0-044',
    location: 'Warehouse, ground floor, goods-in',
    reuseAfterFrom: 'history-03',
  }),
  l('live-05', 'wall', 'uncertain', { fixture: 'cupboard', paint: 'magnolia' }, {
    summary: 'Crack in plaster by electrical cupboard E2',
    description: 'Crack spreading from the cupboard door frame.',
    resolutionComment: 'Repaired crack.',
    expected: 'uncertain',
    assetTag: 'WAL-2-E02',
    location: 'Building C, level 2, electrical cupboard E2',
  }),
  l('live-06', 'pipe', 'recurrence', {
    summary: 'Chilled water pipe leaking again, plant room',
    description: 'Same joint on the chilled water return is dripping again. Wet patch on the wall below.',
    resolutionComment: 'Replaced the joint and gasket with a new coupling.',
    expected: 'pass',
    assetTag: 'CHW-PR-112',
    location: 'Plant room B, east wall',
    recurrenceOf: 'history-04',
  }),
  l('live-07', 'tile', 'pass', { floor: 'large', edge: 'sill' }, {
    summary: 'Cracked tile outside lift 2, ground floor',
    description: 'Tile in front of lift 2 is cracked through, corner missing.',
    resolutionComment: 'Removed the cracked tile, laid a new one and grouted.',
    expected: 'pass',
    assetTag: 'FLR-0-L02',
    location: 'Building B, ground floor, lift 2',
  }),
  l('live-08', 'ceiling', 'identical', { near: 'vent' }, {
    summary: 'Stained ceiling tile in print room',
    description: 'Stain on the ceiling tile above the large-format printer.',
    resolutionComment: 'Tile replaced.',
    expected: 'fail',
    assetTag: 'CLG-2-P01',
    location: 'Building A, level 2, print room',
  }),
];
