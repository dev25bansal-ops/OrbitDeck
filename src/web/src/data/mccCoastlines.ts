/**
 * M05b — Embedded simplified world coastlines for the MCC ground-track wall.
 *
 * Hand-simplified [lon, lat] polylines (degrees east / degrees north) for the
 * continent and major-island groups a mission-control situation display needs
 * for orientation. These are deliberately COARSE shapes — this is a wall
 * display, not a mapping product. No network tiles, no map library, no
 * external data: the whole registry is a few hundred numbers.
 *
 * Closed landmass outlines repeat their first vertex as their last vertex so
 * the SVG renderer can fill them; the Antarctica group is a closed band down
 * to the map's bottom edge so its fill reads as the polar cap.
 */

/**
 * One vertex: EXACTLY `[lonDegEast, latDegNorth]`, and exactly two of them.
 *
 * AAR/W69-A: this was `number[][]`, which promises only "an array of arrays of
 * numbers". The sole renderer destructures the pair positionally —
 * `group.path.map(([lon, lat]) => lonLatToXY(lon, lat, …))` at
 * `components/mcc/GroundTrackWall.tsx:297` — so the type was quietly wider than
 * the consumer: a 3-element vertex compiles clean, the third number is silently
 * dropped on the floor, and a 1-element vertex compiles clean too, handing
 * `lonLatToXY(12, undefined)` a NaN that renders as a silently missing polygon
 * rather than an error. Proven with `tsc --noEmit --strict --ignoreConfig`:
 * `const x: number[][] = [[1,2,3]]` compiles; `const y: readonly
 * [readonly [number, number]][] = [[1,2,3]]` is TS2322.
 *
 * The tuple is what makes that a compile error at the source of the data instead
 * of a visual defect on a mission-control wall.
 */
export type CoastlineVertex = readonly [lonDeg: number, latDeg: number];

export interface CoastlineGroup {
  /** Human-readable group name (for debugging / future tooltips). */
  name: string;
  /** Polyline of `[lonDegEast, latDegNorth]` pairs. */
  path: readonly CoastlineVertex[];
}

/** Total across all groups: 350 vertices — exactly at the wall budget. */
const COASTLINE_GROUPS_RAW: CoastlineGroup[] = [
  {
    name: 'Africa',
    path: [
      [-16, 14], [-17, 21], [-13, 27], [-9, 33], [-5, 36], [0, 37],
      [10, 37], [20, 33], [25, 32], [31, 31], [33, 27], [36, 22],
      [38, 18], [43, 11], [51, 11], [48, 3], [42, -2], [40, -10],
      [36, -18], [33, -26], [28, -33], [22, -35], [17, -30], [14, -23],
      [12, -17], [9, -4], [9, 4], [4, 6], [-7, 4], [-12, 7], [-15, 11],
      [-16, 14],
    ],
  },
  {
    name: 'Eurasia',
    path: [
      [-9, 38], [-9, 44], [-2, 44], [0, 49], [4, 52], [8, 55], [11, 57],
      [13, 55], [18, 55], [22, 57], [25, 60], [28, 62], [25, 65], [21, 66],
      [25, 70], [32, 70], [40, 67], [48, 68], [56, 69], [65, 70], [73, 72],
      [82, 74], [92, 77], [102, 78], [112, 75], [122, 73], [132, 72],
      [142, 72], [152, 70], [162, 69], [172, 67], [179, 66],
      [173, 62], [165, 60], [161, 55], [156, 51],
      [142, 48], [138, 44], [129, 42],
      [121, 33], [118, 27], [113, 22], [108, 21], [105, 11], [100, 8],
      [99, 14], [97, 17], [94, 16], [90, 22], [87, 21], [83, 18],
      [79, 12], [77, 8], [74, 14], [70, 21], [66, 25], [61, 25],
      [57, 26], [52, 29], [48, 30], [50, 26], [55, 23], [57, 19],
      [52, 13], [45, 12], [43, 16], [39, 21], [36, 25], [35, 29],
      [36, 36], [31, 37], [27, 37], [24, 38], [17, 39],
      [13, 45], [9, 44], [5, 43], [2, 41], [-1, 37], [-5, 36], [-9, 38],
    ],
  },
  {
    name: 'North America',
    path: [
      [-168, 66], [-165, 60], [-158, 58], [-153, 60], [-146, 60],
      [-138, 59], [-133, 55], [-128, 51], [-124, 44], [-121, 36],
      [-116, 32], [-110, 24], [-105, 20], [-97, 16], [-92, 15],
      [-88, 16], [-87, 21], [-94, 18], [-97, 26], [-94, 29], [-85, 30],
      [-82, 28], [-80, 25], [-81, 31], [-76, 35], [-74, 40], [-70, 42],
      [-67, 45], [-60, 47], [-55, 51], [-57, 54], [-64, 58], [-72, 60],
      [-80, 62], [-90, 68], [-102, 72], [-114, 70], [-126, 70], [-140, 70],
      [-155, 71], [-165, 68], [-168, 66],
    ],
  },
  {
    name: 'South America',
    path: [
      [-78, 8], [-75, 11], [-71, 12], [-64, 10], [-58, 6], [-50, 0],
      [-44, -3], [-38, -6], [-35, -8], [-37, -12], [-40, -21],
      [-48, -26], [-53, -33], [-58, -38], [-62, -40], [-66, -46],
      [-69, -52], [-74, -54], [-75, -48], [-73, -42], [-71, -34],
      [-70, -24], [-71, -18], [-77, -13], [-81, -6], [-80, -2], [-78, 2],
      [-78, 8],
    ],
  },
  {
    name: 'Australia',
    path: [
      [113, -22], [114, -27], [116, -33], [123, -34], [130, -32],
      [134, -33], [138, -35], [141, -38], [147, -38], [150, -36],
      [153, -30], [151, -24], [146, -19], [142, -11], [136, -12],
      [130, -12], [125, -14], [122, -17], [113, -22],
    ],
  },
  {
    name: 'Antarctica',
    path: [
      [-180, -78], [-150, -77], [-120, -74], [-90, -73], [-70, -72],
      [-60, -64], [-57, -62], [-62, -68], [-72, -72], [-45, -75],
      [-20, -72], [5, -70], [30, -69], [60, -67], [90, -66],
      [110, -65], [130, -66], [150, -75], [170, -78], [180, -78],
      [180, -89], [-180, -89], [-180, -78],
    ],
  },
  {
    name: 'Greenland',
    path: [
      [-45, 60], [-42, 62], [-38, 66], [-30, 69], [-22, 72], [-20, 76],
      [-30, 80], [-46, 82], [-58, 80], [-64, 76], [-58, 70], [-53, 65],
      [-49, 61], [-45, 60],
    ],
  },
  {
    name: 'Madagascar',
    path: [
      [44, -16], [48, -15], [50, -17], [50, -21], [47, -25], [44, -24],
      [43, -20], [44, -16],
    ],
  },
  {
    name: 'Japan',
    path: [
      [130, 31], [133, 33], [136, 35], [140, 36], [141, 40], [142, 43],
      [145, 44], [142, 45], [140, 40], [137, 36], [132, 33], [130, 31],
    ],
  },
  {
    name: 'New Zealand North Island',
    path: [
      [173, -34], [176, -37], [178, -38], [177, -40], [175, -41],
      [173, -39], [173, -34],
    ],
  },
  {
    name: 'New Zealand South Island',
    path: [
      [168, -44], [171, -42], [173, -41], [172, -44], [170, -46],
      [167, -46], [166, -45], [168, -44],
    ],
  },
  {
    name: 'Great Britain',
    path: [
      [-5, 50], [-3, 51], [1, 51], [0, 53], [-1, 55], [-3, 56],
      [-5, 58], [-3, 59], [-6, 58], [-5, 56], [-3, 54], [-5, 53],
      [-4, 52], [-5, 50],
    ],
  },
  {
    name: 'Ireland',
    path: [
      [-10, 52], [-6, 52], [-6, 54], [-8, 55], [-10, 54], [-10, 52],
    ],
  },
  {
    name: 'Iceland',
    path: [
      [-22, 65], [-18, 66], [-14, 65], [-15, 64], [-19, 63], [-22, 64],
      [-22, 65],
    ],
  },
  {
    name: 'Sumatra',
    path: [
      [95, 6], [98, 2], [101, -2], [104, -5], [106, -6], [103, -5],
      [100, -2], [97, 2], [95, 6],
    ],
  },
  {
    name: 'Java',
    path: [
      [105, -6], [110, -7], [114, -8], [114, -9], [110, -8], [106, -7],
      [105, -6],
    ],
  },
  {
    name: 'Borneo',
    path: [
      [109, 2], [112, 3], [116, 4], [118, 3], [119, -1], [117, -3],
      [114, -4], [110, -3], [109, 0], [109, 2],
    ],
  },
  {
    name: 'Sulawesi',
    path: [
      [119, 1], [121, 0], [122, -2], [121, -5], [119, -5], [118, -2],
      [119, 0], [119, 1],
    ],
  },
  {
    name: 'New Guinea',
    path: [
      [131, -3], [136, -2], [141, -3], [146, -5], [150, -10], [147, -8],
      [142, -8], [137, -7], [133, -5], [131, -3],
    ],
  },
  {
    name: 'Sri Lanka',
    path: [
      [80, 10], [81, 7], [82, 6], [81, 8], [80, 10],
    ],
  },
];

/**
 * W68: the runtime now matches the declared `readonly` type — each group AND
 * its `path` are frozen (Object.freeze is shallow), so the 350-vertex registry
 * cannot be pushed into or re-pointed by a consumer. `sim`/MCC surfaces read
 * these at render with no writes, so freezing is safe; the compile-time
 * `readonly` alone was never enforced at runtime (see the reconciled note in
 * mccCoastlines.test.ts). Same W64 shared-reference-mutation class as
 * GROUND_STATIONS (frozen in groundStations.ts).
 */
export const COASTLINE_GROUPS: readonly CoastlineGroup[] = Object.freeze(
  COASTLINE_GROUPS_RAW.map((g) => Object.freeze({ ...g, path: Object.freeze([...g.path]) })),
);

/** Flatten to a single vertex count — handy for budget assertions/tests. */
export function coastlineVertexCount(): number {
  return COASTLINE_GROUPS.reduce((sum, g) => sum + g.path.length, 0);
}
