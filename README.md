# Agentic FSM for Proactive Home Robot

**NOONCHI** · LG Electronics × Hanyang University · Software Engineering 26-2

![Node.js](https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![three.js](https://img.shields.io/badge/three.js-r187-000000?logo=threedotjs&logoColor=white)
![Redis](https://img.shields.io/badge/Redis_Streams-8.10-FF4438?logo=redis&logoColor=white)
![Neo4j](https://img.shields.io/badge/Neo4j-graph-4581C3?logo=neo4j&logoColor=white)
![Matter](https://img.shields.io/badge/matter.js-0.17-1A1A1A)
![MCP](https://img.shields.io/badge/MCP_SDK-1.32-D97757)
![Qwen](https://img.shields.io/badge/Qwen3--VL--9B_·_Qwen3.5--27B-615CED)
![AWS](https://img.shields.io/badge/AWS_EC2-g6e.2xlarge-FF9900?logo=amazonwebservices&logoColor=white)
![Tailscale](https://img.shields.io/badge/Tailscale-VPN-242424?logo=tailscale&logoColor=white)

> **NOONCHI tracks a user FSM with a home-robot ontology, and an agent decides the robot's action from events and context.**

## Overview

### When should a home robot help first?

The resident has left the dining table. *Can the robot clear the cup now?*

- **Clear it right away**, and the robot may take a cup the resident meant to use again.
- **Ask every time**, and the resident has to answer whenever anything is tidied.

> **What should the robot check for itself, and when should it ask the resident?**

NOONCHI is a prototype of the decision system for LG's home robot CLOiD. It is built on four ideas.

| | Idea | What it means |
|---|---|---|
| 01 | **Home-robot ontology** | The VLM, the FSM and the agent share one vocabulary, so they connect without translation and every decision leaves its evidence. |
| 02 | **User FSM** | The FSM models the state of the person who lives in the home, not the robot or the objects, and the robot's actions follow from it. |
| 03 | **Proactive decision** | The agent reads the scene graph, decides when and how to help before being asked, and adjusts to the situation. |
| 04 | **Self-reflection** | Every night the agent reviews help that went wrong and fixes the conditions and timers of the user FSM. |

**Cup example.** While the resident drinks at the table, the user FSM is in *drinking*. When they leave, a timer starts and the agent prepares a clearing plan in the background. If they sit down on the sofa and turn on the TV, the user FSM moves to *watching TV* and the cup is cleared at once. If they come back within the timer, the plan is dropped. If they pick the cup up while the robot is on its way, the robot stops, and that night the user FSM is fixed so the same mistake does not happen again.

## I. Related Work

| Work | Goal and method | Limitation | What NOONCHI does |
|---|---|---|---|
| **Action Genome** (Ji et al., CVPR 2020, Stanford) | Recognizes 157 human actions in video by decomposing each action into how person-object relations change over time. Reading the relations accurately raises mAP from 42.5% to 60.3% (44.3% with predicted relations). | 230K frames were labeled by hand, so every new environment needs relabeling. The output is only an action name, which cannot tell *when* to help. Scene graphs are limited to a fixed set of 35 objects and 25 relations. | Uses a **home-robot ontology** so a lightweight VLM alone interprets the scene and tracks state, without new labels. |
| **SLaTe-PRO** (Patel, Prakash & Chernova, CoRL 2023, Georgia Tech) | Predicts which objects the user will need in the next 30 minutes from object locations and activity history, sets them out in advance and tidies them after use. Asks a question when the prediction is uncertain (e.g. *"Will you have cereal this morning?"*). F1 rises from 0.43 (prior work) to 0.57, and to 0.60 with questions, in three simulated homes. | Prediction fails when the user deviates from the learned pattern. If a meal runs late, the robot tidies objects that are still in use, and it has to ask whenever it is unsure. | Moves the target of routine learning **from objects to the user FSM**. |
| **Conventional robots** (behavior trees, state machines, ROS 2 Nav2) | Act on a command or a scheduled time and check only conditions coded in advance. | Recognize only commands and sensor values. A developer has to edit the rules when habits change. | Helps **at the moment the user state changes**. |
| **LLM agents** (an LLM or VLM decides each time) | Interpret the scene anew and decide on each request. | Checks before acting depend on prompt rules, and nothing is learned between runs. | Re-checks before executing and cancels when the situation changes. **Learns habits by nightly reflection** that passes a format check. |

## II. Architecture

![NOONCHI architecture](docs/architecture/architecture-overview.png)

A phone and a GPU server, joined on a private network, stand in for one robot. NOONCHI Core runs locally like the robot's on-board host. Only the vision and reasoning models run in the cloud.

| Part | Components | Role |
|---|---|---|
| **Sensor** | Android phone · ARCore · WebXR | CLOiD's eyes. ARCore fuses the camera and IMU (VIO) to track the phone's 6DoF pose in meters, and Android Chrome WebXR sends each frame together with its pose and projection matrix, so a cup seen in a photo can be placed in home coordinates. |
| **Network** | Tailscale VPN | Connects the phone, the core and the appliances on a private network closed to outside access. |
| **Vision models** | YOLO26 · Qwen3-VL-9B | **Perception.** YOLO26 detects people and objects. The VLM writes the scene as an ontology-constrained scene graph. |
| **Reasoning model** | Qwen3.5-27B | **Decision** during the day and **Reflection** at night. |
| **GPU server** | AWS EC2 g6e.2xlarge · NVIDIA L40S 48GB | Hosts the vision and reasoning models. |
| **NOONCHI Core** | Node.js: Sensing Module · Decision Agent · Execution Module | Three modules exchange events over **Redis Streams**. |
| **World State** | Local state store | The current scene-graph instances (person1, cup1, sofa1, …) with attributes, relations and when each was last confirmed. |
| **Graph store** | Neo4j | **Ontology**, **User FSM**, **Robot FSM** and **History** in one graph, so states, transitions and evidence share the ontology's nodes. |
| **Actuator** | CLOiD · home appliances | The Execution Module drives the robot FSM steps and controls appliances through **Matter** and **LG ThinQ**. In the prototype, a person follows the phone's instructions in place of the robot's arm and wheels. |

[Architecture notes](docs/architecture/architecture-notes.md) · [Android architecture](docs/architecture/android-app-system.md) · [WebXR step round trip](docs/architecture/webxr-roundtrip.md)

## III. How It Works

### A. Ontology-Constrained Scene Graph Generation

The VLM $f_\theta$ (Qwen3-VL-9B) receives the last five frames $I_{t-4},\dots,I_t$, taken two seconds apart, and a prompt $p$: *report only what is visible in the latest photo, using only the words of $O$*. It answers with tuples $(s, r, o, \ell)$ (subject, relation, object, place), which become the scene graph $G_t = (V_t, E_t)$.

The **ontology** $O = (C, R)$ fixes the classes, their attributes and the relations between them.

| Class | Attributes |
|---|---|
| **Person** | location: {living room, kitchen, …, not visible} |
| **Object** (cup, bottle, bowl, book, …) | location: {living room, kitchen, …} · contents: {empty, filled, not visible} |
| **Furniture · appliance** (chair, sofa, bed, sink, floor, TV, …) | location: {living room, kitchen, …} · visual state: {on, off, not visible} · signal state: {on, off, unknown} |

| Relation | Between | Values |
|---|---|---|
| **contact** | person → object | holding, holding to mouth |
| **spatial** | object → furniture · appliance | on, in |
| **posture** | person → furniture | sitting on, lying on, standing on |

```text
VLM output                                   Scene graph G_t
(person, sitting on, sofa, living room)      person1 [location = living room] --sitting on--> sofa1
(person, holding to mouth, cup, living room) person1 --holding to mouth--> cup1 [contents = filled]
(book, on, sofa, living room)                book1 --on--> sofa1
(bowl, on, sofa, living room)                bowl1 --on--> sofa1
                                             TV1 [visual state = off]
```

**The same scene always yields the same words.** Short, enum-only output lowers latency, leaves less room for hallucination, and feeds World State and FSM conditions directly. Every scene graph passes a format check against the ontology. World State adds a relation after two agreeing observations and removes it after three misses; what is out of view is not evidence, and appliance signals arrive separately from Matter and ThinQ.

### B. FSM-Gated Proactive Decision Agent

The Decision Agent (Qwen3.5-27B) has three parts.

**1. Trigger Perception.** The agent reads the scene-graph change $\Delta G_t$ between $t-1$ and $t$ and names it as a trigger in ontology words.

```json
{
  "trigger": {
    "class": "person",
    "attribute": "location",
    "from": "living room",
    "to": "not visible"
  }
}
```

`= person.location → not visible`

**2. User FSM.** Triggers move the resident's activity FSM. Each transition may carry a guard, a timer and a robot task. On start, the state is unknown and the FSM enters the state that matches the scene.

```mermaid
stateDiagram-v2
    direction LR
    state "Drinking (timer 10 s)" as Drinking
    state "Drinking done" as DrinkingDone
    state "Watching TV (timer 5 s)" as WatchingTV
    state "Watching TV done" as TVDone

    Drinking --> Drinking : person.location to not visible / Start_Timer(10 s)
    Drinking --> Drinking : person.location to living room / Stop_Timer
    Drinking --> DrinkingDone : Timeout / clear(cup)
    Drinking --> DrinkingDone : (cup, in, sink) starts
    DrinkingDone --> Drinking : (person, holding to mouth, cup) starts
    Drinking --> WatchingTV : TV.signal to on, if (person, sitting on, sofa) / clear(cup)
    WatchingTV --> WatchingTV : person.location to not visible / Start_Timer(5 s)
    WatchingTV --> WatchingTV : person.location to living room / Stop_Timer
    WatchingTV --> TVDone : Timeout / turn_off(TV)
    WatchingTV --> TVDone : TV.signal to off
    TVDone --> WatchingTV : TV.signal to on, if (person, sitting on, sofa)
```

**3. Task Manager.** The agent decides the execution timing.

| Event | What the agent does |
|---|---|
| `person.location → not visible` | Waits 10 s and prepares the plan ahead |
| `person.location → living room` within 10 s | Drops the plan |
| `Timeout` | Checks the preconditions, then executes |
| `TV.signal → on` with `(person, sitting on, sofa)` | Executes at once without waiting |

Every plan is written in ontology conditions, and its steps are robot FSM states.

| Field | Clear cup |
|---|---|
| Target | `clear(cup) → cup1` |
| Goal | `(cup1, in, sink)` |
| Preconditions | `cup1.contents = empty` · `person.location = not visible` |
| Steps (robot FSM) | move → pick → move → place |
| Stop condition | `(person, holding, cup1)` starts |

```text
Algorithm 1 · Proactive Decision Loop
on scene-graph change ΔG_t:
  e ← trigger(ΔG_t)                     # Trigger Perception, ontology words only
  if e ∉ Out(ŝ): reject                  # only arrows leaving the current state
  ŝ ← next(ŝ, e)                         # User FSM
  if e starts a timer: P* ← plan(task(e)) in background
  if e stops a timer:  drop P*
  if e carries a task (or Timeout):
    P ← P* ? recheck(P*) : plan(task(e))
    wait until pre(P)
    for step in P.steps:                 # Robot FSM
      if stop(P): cancel the rest; break # the resident picks the cup up again
      exec(step)
  log(e, P, result)                      # input for nightly reflection
```

### C. Nightly Self-Reflection

Each night the agent takes the day's record (triggers and execution results) and today's user FSM, and writes **tomorrow's user FSM** (transition rules and timers).

1. **Split episodes.** Cut the scene-graph changes into episodes, one per state.
2. **Find mismatches.** Compare the actions the FSM produced with what actually happened.
3. **Draft revisions.** Change attribute and relation conditions or adjust timer lengths.
4. **Format check.** No word or combination outside the ontology lists, and one arrow per signal. Only revisions that pass go into the new version.

| Step | Example |
|---|---|
| Mismatch | During `clear(cup1)`, `(person, holding, cup1)` started → the resident was still using the cup, so the task was cancelled |
| Revised FSM | Add the transition `person.location → living room / Stop_Timer`, or lengthen the 10 s timer in *drinking* |
| Next day | When the resident comes back, the timer stops and the plan is dropped → the cup in use is not cleared |

The next day the new version decides, and its results become the next record, every night.

## IV. Results

### Cost and accuracy of a 9B ontology

Photos from the same video were described either as free-form text or as an ontology scene graph. Each description, together with the ground-truth FSM, went to the same 27B agent, which extracted the triggers.

| Metric | Qwen3.5-27B free text | Qwen3.5-27B ontology | Qwen3.5-9B free text | **Qwen3.5-9B ontology** |
|---|---:|---:|---:|---:|
| Description accuracy (share of answers that are correct) | 100.0% | 96.4% | 97.5% | **93.5%** |
| Events detected in time (Event Recall, of 12, window −2 to +8 s) | 8 | 3 | 7 | **9** |
| False positives (lower is better) | 1 | 10 | 3 | **6** |
| "Pouring water" detection latency (ground truth at 15 s) | +0 s | – | +1.5 s | **+6 s** |
| Call cost (27B free text = 1.0) | 1.00 | 2.56 | 0.28 | **0.51** |

- **About 1/5 of the cost of 27B.** 27B ontology costs 2.56 against 0.51 for 9B ontology, with about 3 %p lower description accuracy (96.4% vs 93.5%).
- **9B detects more events in time.** 9 of 12 events were detected within the window against 3, with fewer false positives (6 vs 10).
- **Runs on a robot's on-board chip.** An 8B-class VLM needs about 5 GB of GPU memory, within the Jetson Thor (128 GB) used in robots such as 1X NEO and Atlas.

## V. Limitations and Next Steps

**From a decision system to a real robot.**

| Limitation | Next step |
|---|---|
| **Not verified on a physical robot.** Navigation and grasp success rates are unmeasured. | **Connect to VLA and WAM motion models.** NOONCHI decides, and the robot's policy carries out the motion. |
| **Single-person household data only.** Homes with several residents are untested. | **Build a 2–4 person household dataset.** Tell residents apart and learn each resident's habits. |
| **Long input is unverified.** There is no continuous video of a whole day. | **Validate all day with a local lightweight VLM** on real daily-life video. |

## Team

| Name | Responsibilities |
|---|---|
| Jeong-O Heo | **Agent Runtime & Systems Integration** — Designed the node-and-topic message bus and World State, and built the NOONCHI server's goal, manager, and execution layers. Connected the Android app and AR camera, the 3D home twin, appliance control, and the live dashboard, and built the scenario replay tests. |
| Seokjun Park | **Decision Models & Habit Learning** — Developed the FSM decision and nightly reflection logic, ran experiments on daily routines, and documented the system architecture. |
| Junhyeong Kim | **Model Research & Evaluation** — Contributed to the FSM decision implementation and turned household video scenarios into timestamped model inputs for testing. |
| Jihun Shin | **Security Architecture & Privacy** — Designed controls for handling camera frames and built monitoring tools to detect images saved during inference. |

## Repository Layout

| Path | Contents |
|---|---|
| `src/` | Node.js and TypeScript server for observation, World State, decisions, planning, and execution |
| `ui/` | Dashboard, mobile portal, setup, and WebXR pages |
| `apps/android/` | Native Android app and Chrome TWA bridge |
| `twin/` | Home layouts and the 3D digital twin |
| `models/` | YOLO26 ONNX models |
| `scripts/` · `tests/` | Video replays, demonstration setup, and server and runtime tests |
| `deploy/` · `docs/` | Deployment configuration, architecture, and interface references |

## Getting Started

Starting NOONCHI with a fresh runtime opens the manual dashboard and resumes its `resident` session on later launches. Existing daily histories reopen in their original mode. To name a separate filming session, set `NOONCHI_LEARNING_SESSION` to a stable ID and use a separate `RUNTIME_DIR`. Reuse both values across TV, cup and combined scenes. To prepare recordings on a machine with Python 3.11+, FFmpeg and FFprobe, run `npm run heavy -- python scripts/import-session-videos.py SOURCE OUTPUT` and point `PHONE_VIDEO_DIR` at the output directory. Its private `sources.json` lists each original recording, duration and phone input URL. Keep both directories outside version control.

```bash
npm install
npm --prefix ui install
cp .env.example .env
```

Set `OPENAI_API_KEY` in `.env`, then start the server.

```bash
npm start
```

Open the local dashboard at `http://127.0.0.1:8200`. To connect a physical phone, expose the hub on an HTTPS origin that the phone can reach. Scan the dashboard's QR code inside the installed Android app, or open the same `/mobile/` URL in the browser. Configure the AR origin and the APK's public signing certificate before using TWA. [Android guide](apps/android/README.md) · [Server and phone reference](docs/reference.md)

For GPU server deployment, run the following command. [Deployment guide](docs/deploy.md)

```bash
docker compose --env-file .env -f deploy/compose.yaml --profile gpu up -d --build
```

## References

1. J. Ji, R. Krishna, L. Fei-Fei and J. C. Niebles, *Action Genome: Actions as Compositions of Spatio-Temporal Scene Graphs*, CVPR 2020, pp. 10236–10247. [Paper](https://openaccess.thecvf.com/content_CVPR_2020/html/Ji_Action_Genome_Actions_As_Compositions_of_Spatio-Temporal_Scene_Graphs_CVPR_2020_paper.html)
2. M. Patel, A. Prakash and S. Chernova, *Predicting Routine Object Usage for Proactive Robot Assistance*, CoRL 2023, PMLR 229. [Paper](https://proceedings.mlr.press/v229/patel23a.html)
3. R. Krishna et al., *Visual Genome: Connecting Language and Vision Using Crowdsourced Dense Image Annotations*, IJCV 123, 32–73, 2017. [doi:10.1007/s11263-016-0981-7](https://doi.org/10.1007/s11263-016-0981-7)
4. P. Liu et al., *OK-Robot: What Really Matters in Integrating Open-Knowledge Models for Robotics*, 2024. [Project](https://ok-robot.github.io)
5. LG Electronics, *LG CLOiD: AI in Action in the Zero Labor Home*, LG World Premiere press release, 2026.
6. Ultralytics, *YOLO26*. Qwen Team, *Qwen3-VL* and *Qwen3.5*.
7. Google, *ARCore*. W3C, *WebXR Device API* and *WebXR Raw Camera Access*. Connectivity Standards Alliance, *Matter 1.4*.

## License

The code is licensed under AGPL-3.0. The YOLO26 models in `models/` are distributed under AGPL-3.0 by Ultralytics. The day and night prompts in `src/brain/userfsm/pick.ts` and `src/brain/userfsm/night.ts` are translated into Korean and modified from the PAM paper prompts: D. Lee, M. Park et al., [An Agentic Framework for Proactive Robots with Procedural Assistance Memory](https://arxiv.org/abs/2610.21211), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [License](LICENSE) · [Third-party notices](THIRD_PARTY.md)
