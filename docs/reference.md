# NOONCHI server and phone reference

Start with [Getting Started](../README.md#getting-started). Open the dashboard locally at `http://127.0.0.1:8200`. For a physical phone, use the dashboard's reachable HTTPS address. Scan the `/mobile/` QR inside the [NOONCHI Android app](../apps/android/README.md) to pair with the hub, including before a home is registered. Opening the same URL in a compatible phone browser opens the web portal.

For the demonstration, search for Hanyang Mokryeon in Gunpo, confirm the 180B floor plan, and open the twin prepared in Twin Studio. During the scan, match each reference view, capture a photo, and confirm it. Saved views can be resumed, reviewed, or retaken on the phone. In the native app use **집 관리** and **설정**. The web equivalents are `/mobile/` and `/mobile/settings/`. Settings cover the home, devices and supported ThinQ pairings, test or live appliance mode, starting pose, and stations. Android lists layout corrections and can save or reset them. The web settings also provide the layout editor. See the [deployment guide](deploy.md) for the HTTPS setup.

## Components and state

The phone provides camera frames, pose and voice input. The server projects observations into a home layout, combines them with appliance signals, and supplies timestamped text to the FSM decision. Execution validates a task against the current home before sending step instructions. Without a plan the phone is never sent closer to a cup (no 「컵 가까이 가 주세요」); close looks run only inside a plan's contents hold. See the [World State vocabulary](world-vocabulary.md), [plan contract](plan-contract.md), [device and layout interfaces](plan.md) and [3D twin guide](twin3d.md).

### Dashboard and Agent Trace

The default view has three panels: Vision (16:9) on top of the left column, Digital Twin below it, and Agent Trace on the right at full height. The left column takes 55% of the width; below 720 px the panels stack in that order. The screen has no settings button: Ctrl+1 opens settings. Rows drawn on the twin carry a dot of the same color in Agent Trace. The live preview can align detection masks with display frames by capture time. The twin shows only the home, the CLOiD cone, lit rooms, device states, and the latest Agent Trace activity drawn where it happens: the leg of each move row (the running leg strong with a "name · output" tag at its end, finished legs as passed route), the goal ring and prepared route for goal and departure rows, a dot and a "name · output" tag at the target for pick, place, work, look, object, and guard rows, a line from the CLOiD cone while a close look runs, and the result in the device bubble for device rows. Step numbers, person tags, relation labels, and brain bubbles are not drawn. Objects without a known place (held, or with no surface) are not drawn, and tags are never cut off.

The Agent Trace lists activities oldest first, so the newest activity is at the bottom. While the reader is at the bottom, the panel follows new activities. Scrolling up keeps the position, and a **N new** pill counts the activities that arrived below; pressing it returns to the bottom. The feed groups rows by `activity_id` and applies revisions to the existing row ID. A running activity shows the current row's `NAME · INPUT`, and an ended one shows its result and reason. Expanding an activity lists its rows as `NAME · INPUT → OUTPUT` with the time taken. Related model calls nest under their active tool when the same activity has a recorded `cause_id`. An activity folds about two seconds after an explicit end or stop; earlier updates cannot reopen it, and the reader can still expand it. Observation rows without references (VLM 장면 해석, 사용자 상태 변화, 안전 상태) collect in one folded **지켜보기** activity. Public rows use fixed labels and scoped evidence references. See the [Trace contract](../src/contract/trace.ts).

`TWIN_STUDIO_DIR` selects a local twin asset tree (default `twin/`). `HOME_ID` overrides the default home in `homes.json`. `RUNTIME_DIR` holds per-home settings, photos, and `server.lock`. A server or setup operation holds the lock while it changes the runtime. Neo4j stores history, manual learning, and user FSM versions under a scope derived from the runtime directory and learning session. Keep both the runtime directory and the Neo4j data volume when you back up a deployment. Recordings and footage checkpoints use JSONL.

### Migrate existing records

Stop the server that owns the runtime. Back up its files and start Neo4j. Run the importer from the environment that will run NOONCHI, using the same `RUNTIME_DIR` and learning session.

```bash
npx tsx scripts/import-sqlite-history.ts --source runtime
```

The importer reads `noonchi.db`, `manual-learning.db`, and `userfsm.db` when present. For a named session, it selects `manual-sessions/<hash>/noonchi.db` and the manual learning rows for that session. Use `--history-file FILE` to select a different history file for that session. Use `--runtime DIR` when the source is a backup outside the runtime directory. Pass an empty `--session` value if the server runs without a manual learning session. The command prints the scope used by `--scope` in the replay tools. `--replace` replaces existing records for the imported stores in that scope.

For a deployed Compose runtime, stop `noonchi`, start `neo4j`, then run `docker compose --env-file .env -f deploy/compose.yaml run --rm noonchi node --import tsx scripts/import-sqlite-history.ts --source /data` before restarting the server.

For archived recordings, `--bag FILE` and `--footage FILE` write an adjacent `.jsonl` file. The importer preserves the SQLite source files and leaves saved photo paths in place.

The demo command `--fresh` copies old records into the backup directory's Neo4j scope before replacing the active scope. Use the `.old-*` directory and the same learning session to open those backed-up records.

## Runtime settings

| Setting | Default | Purpose |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `8200` | Dashboard HTTP server. Outside a container, only loopback addresses are accepted. |
| `PHONE_HOST`, `PHONE_PORT` | `127.0.0.1`, disabled unless configured | Phone HTTP and WebSocket server. Outside a container, only loopback addresses are accepted. Phones connect through `tailscale serve` HTTPS. `PHONE_URL` sets that URL. |
| `ALLOWED_ORIGINS` | Unset | Additional permitted origins. |
| `REDIS_URL` | Unset | Connect stage nodes through Redis, or use the in-process bus when unset. |
| `BRAIN` | Enabled in the example configuration | Enables observation and decision-making. |
| `ENGINE_FRAME_MS` | `100` | Interval between phone engine frames. |
| `VLM_FRAME_MS` | `2000` | Normal scene sampling interval. Search and inspection can request faster sampling. |
| `VLM_WINDOW_FRAMES` | `1` | Maximum number of images in a scene request. |
| `BRAIN_YOLO_PATH`, `BRAIN_POSE_PATH` | Segmentation and pose ONNX files under `models/` | Local perception models. `BRAIN_POSE_EVERY` controls pose sampling. |
| `HISTORY_TZ_MINUTES`, `REFLECT_AT` | `540`, `23:30` | Local day boundary and scheduled reflection time. |
| `NEO4J_URL`, `NEO4J_USER`, `NEO4J_DATABASE` | `bolt://127.0.0.1:7687`, `neo4j`, `neo4j` | Record store connection and database. Compose uses `bolt://neo4j:7687`. |
| `NEO4J_PASSWORD` | Unset | Neo4j password. Development Compose uses `noonchi-dev`. |
| `NOONCHI_LEARNING_SESSION` | `resident` for a fresh runtime | Stable learning session ID. Set an empty value to select daily mode. With the setting omitted, an existing daily runtime reopens in daily mode. |
| `KEEP_HEARD_TEXT` | Off | Controls retention of speech text. |
| `VOICE_REQUESTS` | Off | `1` sends phone speech that is not an answer to the shown command or question to the decision input and the dialog agent. Off drops that speech with an empty reply. |
| `PHONE_VIDEO_DIR` | Repository `runtime/videos` | Source directory for phone video mode. Compose sets it to `/data/videos`. |
| `HUB`, `MATTER_TRANSPORT` | `matter`, `network` | Device hub and Matter transport. Compose uses local transport. |
| `THINQ_TOKEN` | Unset | Credentials for live appliances. Additional ThinQ settings control region, polling and readback. |
| `TV_RELAY_URL`, `TV_RELAY_TOKEN`, `TV_RELAY_DEVICE` | Unset | In live mode, the TV with ID `TV_RELAY_DEVICE` is controlled and read through the TV relay. The URL must use `https`, or `http` with a loopback or Tailscale IP (`100.64.0.0/10`). A partial setting, another `http` address, or a learned TV power key in `remotes.json` for the same TV stops startup. `TV_RELAY_TARGET`, `TV_RELAY_POLL_MS` (2000), `TV_RELAY_TIMEOUT_MS` (3000) and `TV_RELAY_COMMAND_TIMEOUT_MS` (60000) are optional. [TV relay](ir-bridge.md#tv-relay) |
| `IR_FAKE` | Unset | `1` adds a simulated IR board (`FAKE`) to the IR port list, so the app registration flow works without the kit. [IR board](ir-bridge.md) |
| `CALL_SERVICE_URL` | Unset | Optional external service for contact requests. |

Set `INFERENCE_MODE` to `openai` for hosted inference or `vllm` for local model endpoints. Use `VLM_BASE_URL` and `PAM_LLM_BASE_URL` to override them independently. The voice and planning agent uses the configured OpenAI or Anthropic provider. See the [deployment settings](deploy.md) and the [example configuration](../.env.example) for provider, GPU, Matter and retention settings.

## HTTP and event interfaces

Routes are implemented under [src/server/routes](../src/server/routes) and [src/server/setup](../src/server/setup). Replace `:id` with the identifier returned by the corresponding list endpoint.

| Endpoints | Purpose |
|---|---|
| `GET /api/health` | Server status, selected home, phone URLs and component readiness. |
| `GET /api/homes`, `GET /api/scene`, `GET /api/layout` | Available homes, active scene and layout edits. Save or reset edits with `POST /api/layout/save` or `POST /api/layout/reset`. |
| `GET /api/setup`, `POST /api/setup/home`, `POST /api/setup/devices`, `POST /api/setup/done` | Read setup progress and `mobile_urls`, choose a home and its devices, then finish setup. `android_twa` reports the selected camera origin when available. `POST /api/setup/mode` selects device operation mode. |
| `GET /api/setup/thinq`, `POST /api/setup/pairs` | List available ThinQ appliances and save their pairings. |
| `POST /api/mobile/client-error` | The Android app reports a screen it could not draw. The hub writes an `[앱 오류]` line with the stack to its log. Accepts only `message`, `stack`, `component_stack`, `app_version` and `at_ms`, up to 16KB and 10 reports a minute. |
| `GET /api/rooms`, `GET /api/devices`, `GET /api/devices/:id` | Inspect room and device IDs, capabilities and current state. Filter the list by `room` or `kind`. |
| `POST /api/devices/:id/command`, `POST /api/devices/:id/twin`, `POST /api/sensors/:id` | Request a device action, submit a twin attribute or update a sensor. Controllable attributes go through command policy. |
| `POST /api/agent/chat` | Start or continue a conversation. |
| `GET /api/matter`, `POST /api/matter/commissioning-window` | Inspect the bridge and open a commissioning window. |
| `GET /api/brain`, `GET /api/world`, `GET /api/decisions` | Read perception and inference status, the current World State and recent decisions. |
| `GET /api/history`, `GET /api/history/day/:day`, `GET /api/memory/day/:day` | Read events, one day's records or its active memory. Use `YYYY-MM-DD` for dates. |
| `POST /api/reflection/run` | Request reflection on recorded experience. |
| `POST /api/learning` | Body `{on: boolean}`. Observation learning: decisions, records, the person FSM, cup events and observation visits continue; no decision action, armed goal, TV rule command, habit visit or spoken request starts. The state lives in server memory and is off after a restart. The dashboard gets `{type: "learning", on}` on connect and on change. |
| `GET /api/leave-compare?to=YYYY-MM-DD[&from=YYYY-MM-DD]` | For each of the two system days, the first choice after the first cup left (`clear`, `observe`, `ask` or `none`, from decision and goal rows 2 s before to 15 s after), the memory version it used with that version's start day, and the outcome. Also the counter observations (`reused`, `missed`) that reflections added from `from` to the day before `to`, and `days` with a cup left. Without `from`, the latest day before `to` whose first choice was `clear`. See the [leave contract](../src/contract/leave.ts). |
| `GET /api/tv-check?day=YYYY-MM-DD` | TV power rows of that system day and who changed the power: the resident's remote, the empty-seat TV rule (`tv:` command ID), an FSM decision plan (`plan:`) or unknown. |
| `GET /api/phone/start-pose`, `POST /api/phone/start-pose` | Read or set the phone's starting pose. Other controls are `POST /api/phone/start-pose/preview`, `POST /api/phone/start-pose/clear` and `GET /api/phone/sync`. |
| `GET /api/plan`, `POST /api/plan`, `POST /api/plan/:id/steps/:stepId` | Read, publish and advance a plan. See the [plan contract](plan-contract.md) for write authorization and revisions. |
| `/events` (WebSocket) | Sends an initial home snapshot and then changes to devices, plans, observations, goals, robot activity, and dashboard messages. `hello.trace_epoch` scopes the public `trace` snapshot and subsequent revisions. See [event types](../src/contract/events.ts). |

Before filming, `npx tsx scripts/demo-check.ts cup --to D [--from D]` and `npx tsx scripts/demo-check.ts tv --day D` print these two reads line by line. Dates are system days; `--api` sets the server (default `http://127.0.0.1:8200`).

### External contact service

A voice request can ask `call_service` to contact an appliance service center. Recipients come only from `RUNTIME_DIR/homes/<home>/contacts.json`. Missing or invalid contacts block the request. The request is sent right away without asking on the phone. When configured, `CALL_SERVICE_URL` receives a JSON POST with a ten-second timeout. After an uncertain delivery, a request for the same contact and incident within 30 minutes reuses the persisted request ID. Service implementations should deduplicate on `id`.

Example contacts file and request body (fictional contacts):

```json
{"as_center":{"name":"Appliance Service","phone":"555-0100"}}
```

```json
{"version":1,"id":"6f1c2a9e-3b7d-4c1e-9a52-0d8e4f7b21c3","kind":"as_center","to":{"name":"Appliance Service","phone":"555-0100"},"home":{"id":"example","name":"Example Home"},"device":{"id":"washer_1","label":"Washer","kind":"washer"},"problem":"Stops during the spin cycle","error_code":"UE","requested_at":"2026-11-17T10:00:00Z"}
```

## Phone alignment and video mode

On the HTTPS web phone home, tap **클로이드 켜기** to start WebXR in the page. In the installed Android app, the same button opens `/phone/` through Chrome TWA. On `/phone/`, tap **카메라 켜기** and grant the required permissions. At the saved starting position, face the saved direction and tap **여기서 시작**. Camera poses and capture timestamps tie observations to the digital twin. Keep the intended appliance in view when a step asks for visual confirmation.

The phone uses the browser's speech recognition and synthesis when available. Spoken replies are scoped to the question or step visible when the person starts speaking. Explicit new instructions and reminders can speak in Korean. A duplicate delivery or a restored command on reconnect keeps the text without speaking it again. The phone pauses listening while it speaks and keeps the relevant answer buttons available.

For prerecorded input, open `/phone/?clip=<file>`. The phone server serves supported clips from `PHONE_VIDEO_DIR`. Configure the home's starting pose before playback. Optional `fov`, `pitch` and `h` describe the camera. Step clips are repeatable (kinds: go, pick, place, do). Matching clips are consumed in the order listed. When a step clip ends, its last frame is held. When the initial clip ends, its last frame is also held. This keeps camera input available for pending checks. Video mode uses the same plan and completion rules as the physical phone.

The video checker reads page telemetry, including `window.__noonchiVideo = { t0, ended, hold, commands: [{ video_ms, id, step, text }], clips: [{ video_ms, clip, duration_ms }], sync: [[server_ms, video_ms]], at }`. Capture timestamps synchronize the video timeline with server events. Use `npx tsx scripts/video-check.ts --help` for the supported options.

## Appliances

During setup, pair live devices with supported ThinQ adapters. The [device registry](../src/devices/kinds.ts) defines names, profiles, and camera evidence. Twin commands and voice requests both pass through policy checks and run without asking.

### Connect an MCP client

Start the NOONCHI server, then configure the client to launch `npx tsx src/agent/mcp/server.ts` from the repository root using stdio. Set `TWIN_HOME_URL` if the REST server is hosted elsewhere. Call `find_devices` or `list_devices` to resolve a label to a device ID before requesting a change. See the [MCP server](../src/agent/mcp/server.ts).

### Connect a Matter controller

For a physical controller on the local network, run the Matter bridge with network transport. The default Compose setup uses local transport. Read `GET /api/matter` for bridge information and use `POST /api/matter/commissioning-window` when the controller needs a fresh pairing window. Enter the pairing code in the controller. Preserve the bridge's Matter storage between restarts to retain existing pairings.

## Troubleshooting

- **Phone cannot start AR.** Open the hub HTTPS URL in Android Chrome on a device that supports WebXR AR. Check the browser's camera permission for the hub and close any AR session in another tab. If the camera opens but the phone cannot connect, check the WebSocket upgrade for `/mobile/phone-events` and use the same tailnet as the dashboard. The AR settings show microphone guidance when voice input is off or blocked.
- **Android camera launch is blocked.** Check the `android_twa` URLs and package in `GET /api/setup`. Fetch `assetlinks_url` on the exact `/phone/` origin and port and verify the installed APK's public certificate fingerprint. The TWA uses `/phone/events` on the camera origin. Confirm the address bar is absent and WebXR starts on the physical phone. [TWA deployment](deploy.md#android-camera-twa)
- **The Android app shows 「화면을 열지 못했어요」.** Read the `[앱 오류]` lines in the hub log for the error, stack and screen components, then press 「다시 시도」 in the app. The app reports only while it is connected to a hub.
- **A model is unavailable.** Check `/api/health`, endpoint URLs and credentials. In GPU mode check the model IDs returned by each endpoint.
- **Device state does not change.** Check the selected home, device ID and supported commands. For a paired appliance, inspect ThinQ readback before retrying.
- **Runtime is locked.** Stop the server or setup process holding the same runtime directory before restarting or running a fresh demo.
