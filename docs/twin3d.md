# 3D dashboard and twin assets

The dashboard renders the baked Mokryeon 180B home with three.js. Homes without a supported baked view use the viewer fallback. Home assets are served from the active home's `/twin/` routes.

| Path | Contents |
|---|---|
| `twin/homes/mokryeon_180b/bake/` | Baked GLB, light maps, ground image and manifest. |
| `twin/homes/mokryeon_180b/assets/` | Individual models loaded by the standalone twin and setup viewer through `scene.json`. |
| `twin/SOURCE.json` | Source revision and SHA-256 checksums of imported assets. |
| `ui/public/models/resident.glb`, `cloid.glb` | The resident and CLOiD: rigged models with baked colour, normal and roughness maps. |
| `assets/resident/`, `assets/cloid/` | Their Blender sources and the scripts that bake and export them. |
| `ui/src/twin/3d/homes/mokryeon_180b.light.json` | Hemisphere lighting used by the dashboard. |

Layout edits appear immediately. Rebake the home to update shadows after moving or adding furniture.

The resident and CLOiD are not part of the bake, so the dashboard lays their shadows on the floor itself (`ui/src/twin/3d/contact-shadow.ts`): a dark patch under the feet or the base, and a soft shadow cast away from the baked sun (`light.sun.direction` in the bake manifest) as long as the body is tall. A seated resident casts none. A patch under the base alone is hidden by the base and does not read as a shadow.

In the live dashboard the Vision panel lies over the twin, in the upper left corner, half the twin wide and 231 to 450 px (`ui/src/dashboard/vision-panel.ts`). When it has covered CLOiD, the work CLOiD is facing, the resident, a TV's picture or a callout for 2.5 s, and the upper right corner covers clearly less, it moves there. It never moves onto more of a TV's picture than it covers where it is, whatever it covers there. What is out of the shot does not count: CLOiD's work only while CLOiD is in the shot, and a callout only while what it points at is (no callout is drawn otherwise); it uses only these two corners and moves at most once in 4 s. A shot that lasts two seconds does not move it. When the twin cuts to another shot (a turn, or a move of more than 60 px or 10% in scale), it picks its corner as soon as the camera arrives instead of waiting 2.5 s, so it does not cover CLOiD as a drive begins. The callouts keep clear of it, and of the resident's face and CLOiD's (`ui/src/dashboard/vision-dock.ts`, `ui/src/dashboard/TwinChanges.tsx`). A saved replay counts these waits in film time, so the same film gives the same moves; rewound, the panel starts over in the upper left corner.

The camera follows what is happening (`ui/src/dashboard/activity-camera.ts`):

- What is going on (the area, CLOiD, the resident, the route) is in the middle of the twin, as large as fits, with one top corner left free of CLOiD and the resident for the Vision panel. Only a narrow twin, where the panel takes most of the top, puts it beside the panel instead. A long drive that does not fit there clear of the panel stays in the middle too: the corner is kept free of CLOiD where the drive starts and ends, and the line between may pass under the panel, which moves off CLOiD as it drives by.
- The camera always looks from the south side, so the home keeps one way round. A drive is seen from -100° (just west of south), the dining table from -110°, the living room from -140° and the kitchen from -60°: an area turns the home at most 40° from the drive to bring it closer.
- While CLOiD watches the dining table from outside it, its eyes and whoever sits at the table are both in the shot. The dining view does that as long as it stands within 40° of straight in front of CLOiD (from the standby it is 14°). Otherwise the camera stands across the table from CLOiD, 35° to one side, on the side nearer the route bearing. The shot does not follow the resident, so it stays the same while they walk in, sit and leave.
- While CLOiD drives, the camera keeps one bearing, shows the route with where it leads at up to 2.4 times zoom, and leaves out a resident more than 1.5 m from the route. Nothing is drawn over the rest of the twin. With nothing in particular going on, the whole home is shown from the drive bearing.
- It looks down at 34° on every area, also while CLOiD works there, and at 40° on a drive.

From these angles a door, a wardrobe or a fridge can stand between the camera and the resident or CLOiD. The dashboard keeps doors and wardrobes whole where the default view cuts them at the wall height, so it draws whatever tall thing covers a body faintly (14% opaque), fading over 0.25 s, and solid again once it no longer does (`ui/src/twin/3d/see-through.ts`; the materials are swapped in `ui/src/twin/3d/cutaway.ts`). A thing counts as covering when a line from the body toward the camera passes through its box: the body is checked at its feet on the camera side, its middle and its head, and a seated resident from the seat up. Things whose top is below 1.2 m (tables, sofas, counters) stay solid, and so does anything drawn merged with other meshes; every tall thing in the shipped home is drawn on its own.

Rooms the scenarios never use are drawn faintly too, all the time, like a door that is not in use (`UNUSED_ROOMS` in `ui/src/twin/3d/see-through.ts`; in mokryeon_180b the three bathrooms, three bedrooms, the closet, the alpha room, the vestibule, the entrance and the balcony behind the dining table, where the washer and dryer stand). A wall listed in `SOLID_WALLS` stays solid though it touches such a room: the wall behind the dining table, so the table has a wall behind it rather than the faint balcony. Their walls (a wall counts when a point 0.2 m beside its middle lies in such a room), doors, windows, furniture, fixtures and floors, the baseboards beside those walls and the slab are 14% opaque and kept out of the merged mesh. The bake is black where those walls stood, so a block in the background colour covers each wall's foot. The first-person view draws them solid again.

## Saved replays

A saved replay is a folder `<RUNTIME_DIR>/replays/<id>/` opened with `/?replay=<id>&film=<sha>`. Every saved replay gets the same treatment: the robot follows the film's registered walks if it has them and its commands otherwise, and the camera works as above. When the phone never left its start in a film (within 0.5 m) but a command moves the robot, the robot faces the way it drives and then what it drove to, not the phone's direction.

The observer sometimes names the wrong room for a person on furniture: a person on a dining chair is reported in the kitchen while the dining chairs are registered in the living room. When the reported room has none of that furniture and one other room has all of it, the resident is placed on that furniture; a person measured in the reported room stays there (`ui/src/dashboard/recorded-twin-evidence.ts`). The live dashboard does the same.

The export reads the Neo4j recording for the take's `runtime/video-execution` folder and the session in `job.json`. Use `--scope <Neo4j scope>` if the recording was imported into a different scope. For a take saved with SQLite, first run `npx tsx scripts/import-sqlite-history.ts --source <legacy database folder> --runtime <take/runtime/video-execution> --session <session from job.json>`.

Make a replay from a recorded take, then add the object detections drawn on the Vision film.

```bash
npx tsx scripts/export-take-replay.ts --take <takes/04-8> --videos <film folder> --out <RUNTIME_DIR>
npm run heavy -- npx tsx scripts/replay-detections.ts --replay <RUNTIME_DIR>/replays/04-8
```

The second command runs the detector on the film ten times a second and writes `seen.json`; the Vision panel draws its masks and name tags over the film. A replay without `seen.json` shows the film alone.

To show the phone's feature tracking on the Vision film, follow points on the film after the detections are made:

```bash
npx tsx scripts/replay-points.ts --replay <RUNTIME_DIR>/replays/04-8
```

This finds corners on the film ten times a second, follows each from frame to frame and writes `points.json`; the Vision panel draws a dot on every followed point and, in its lower left corner, how many there are and the phone's WebXR pose recorded at that film time: heading and tilt from the film's camera track (`ui/src/dashboard/FilmPoints.tsx`, `PointsLayer.tsx`). A film without a camera track shows the count alone. The live Vision does the same on the picture the phone sends from its WebXR session: the dashboard reads the shown picture ten times a second at 320 px wide, follows the corners in a worker (`ui/src/dashboard/LivePoints.tsx`, `panels/feature-track-worker.ts`, about 8 ms a step) and writes the phone's latest WebXR pose (`eye`) beside the count; until the phone's place in the home is known it writes the count alone. It is a prototype of the first stage of the phone's VIO, worked out from the picture alone (`src/shared/feature-track.ts`): the points are not the phone's own and take no part in its pose. With `seen.json` in the folder, no point is put on a person on a film; the live Vision does not leave people out. The recorded pose was made by hand (a phone held up to follow the film), so it follows the film's turns only roughly, and it stays in one place, so the twin's walls and furniture cannot be drawn over the film from it. In the phone page's film mode (`?clip=`) the pose is the fixed camera the page makes up, not a WebXR pose, and the readout labels it the same.

The Vision film is the phone's camera, so it also carries the line the phone shows: the meerkat face (without the box it has on the phone) and the command the phone had at that film time, in the upper left of the film, and nothing while the phone has no command (`ManualFilm` in `ui/src/dashboard/ManualSessionPane.tsx`, the same `VisionPhoneLine` the live Vision uses). The line is drawn at the landscape phone width (844 px) and scaled by the panel width over 844, the same ratio the film is shrunk by, so it sits as it does on the phone, only smaller: in the 450 px panel the command text is about 9 px high (`VisionPhoneLine` in `ui/src/components/phone-top-line.tsx`).

## Rebuild and import assets

1. From the twin asset authoring checkout, build the home before baking it. This refreshes the individual door and wardrobe models, the assembled apartment and the Blender scene used for baking. The shipped bake uses these settings: four 2048 px light maps at 74 to 107 texels a metre, a 3° sun and shading under furniture and in corners (`ao`). The sharp sun is what makes furniture and wall shadows read as shapes; the density lets those edges hold at the dashboard's 3.2 times zoom. Raising the density alone, with the earlier 11° sun, changed under 1% of the pixels in the default view.

```bash
uv run python -m studio apartment --home mokryeon_180b --no-render
uv run python -m studio bake --home mokryeon_180b --out homes/mokryeon_180b/bake --step scene --density 64 --max-size 2048
uv run python -m studio bake --home mokryeon_180b --out homes/mokryeon_180b/bake --step bake --samples 128
uv run python -m studio bake --home mokryeon_180b --out homes/mokryeon_180b/bake --step ao
uv run python -m studio bake --home mokryeon_180b --out homes/mokryeon_180b/bake --step finish
```

2. From NOONCHI, import the individual models and the bake together. Replace `<source>` with the asset checkout path.

```bash
npx tsx scripts/twin-assets.ts --from <source> --only homes/mokryeon_180b/assets/ --only homes/mokryeon_180b/bake/ --only homes/mokryeon_180b/scene.json
```

3. If the environment lighting changed, regenerate it with `ui/scripts/bake-light.ts` using the HDR, baked manifest and output lighting JSON. Rebuild the UI before verifying an imported scene.

## Rebuild the resident and CLOiD

Each script rebuilds its model from the Blender source, bakes it in Cycles and writes the GLB. The rig, the bone and node names and the animation clips stay as they are in the source, so the dashboard code needs no change. Textures are JPEG: three.js cannot decode WebP in the Node tests.

```bash
blender -b assets/resident/resident.blend --python assets/resident/build.py -- --out ui/public/models/resident.glb --size 2048 --samples 48
blender -b assets/cloid/cloid.blend --python assets/cloid/build.py -- --out ui/public/models/cloid.glb --size 2048 --samples 64
```

Each takes about three minutes on a CPU. `--work <folder>` keeps the baked maps and `--blend <file>` saves the rebuilt scene for a preview render. The resident's look follows the person in the input film: black bowl cut, navy tee with a chest print, black wide trousers, bare feet. Keep the front of the thigh at the source shape: the recorded motion passes 3 mm from the dining table edge, and `ui/tests/twin3d/resident-replay.test.ts` fails when the avatar enters the tabletop.

A baked finish must stay larger than two texels, or it bakes into grain: a noise feature is about 1/scale metres and a wave band repeats every 0.314/scale metres. At 2048 px a texel is about 1 mm on the resident's body, 0.4 mm on the head and 1.3 mm on CLOiD.

## Preview and check the dashboard

```bash
npm run heavy -- npm --prefix ui run build
npm run dev3d -- start
# Open http://127.0.0.1:8201/ and finish home setup on the first run.
npm run dev3d -- stop
```

Use `?view=first` for the phone-eye camera or `?view=minimap` for a minimap-only dashboard.

Run the dashboard end-to-end check after building the UI:

```bash
npm run heavy -- npx tsx scripts/twin3d/e2e-dashboard.ts --out runtime-3d/e2e
```

Compare quality before and after an asset change with the same cameras, and check that the live dashboard updates the twin from live messages:

```bash
npm run heavy -- npx tsx scripts/twin3d/quality-shots.ts --out runtime-3d/quality
npm run heavy -- npx tsx scripts/twin3d/live-input-check.ts --out runtime-3d/live-input
```

`quality-shots.ts` writes the screenshots, the load time, the time until the resident and CLOiD first appear and the frame rate to `stats.json`. Measure before and after in one sitting: numbers taken hours apart differ more by the machine's load than by the change. `live-input-check.ts` feeds server-format `/events` messages into the open socket as a stream, the eye every 0.2 seconds and the scene every second, so it needs no camera. The dashboard draws a measured eye for one second after it arrives, so a single message is not enough.

Use `npm run capture` for screenshots and `main[data-ready]` to wait for the rendered scene. On the live Mokryeon dashboard, add `?debug=1` to expose the renderer for joinery inspection. Run one browser capture, bake, or heavy test at a time.

## Live and recorded input

The live dashboard and the recorded-video view read one observation format, `TwinObservation` in `ui/src/dashboard/twin-observation.ts`. `liveObservations` reads an `/events` message and `deliveryObservations` reads a stored node delivery, from a film or from the live session's bus. Both feed `observeTwin` and `twinEvidence` in `recorded-twin-evidence.ts`, so the same observation places the same cup, resident and CLOiD motion in either view. Only the time axis differs: a film is dated by its own offset and can be sought, live input by the capture time.

The recorded view adds hand-fitted motion for one reviewed film: the chassis heading, the resident's walk and the reach to the cup. Live input carries none of these, and nothing stands in for them.
