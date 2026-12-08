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

In the live dashboard the Vision panel lies over the twin. When it would cover CLOiD, the work CLOiD is facing, the resident or a callout, it moves to a free corner and the callouts keep clear of it (`ui/src/dashboard/vision-dock.ts`).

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
