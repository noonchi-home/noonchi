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
![Qwen](https://img.shields.io/badge/Qwen3.5--35B--A3B_FP8-615CED)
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

**Cup example.** While the resident drinks at the table, the user FSM is in *drinking*. When they leave, a timer starts and the agent prepares a clearing plan in the background. If the resident starts watching TV from the sofa, the combined routine can clear the cup before the timer expires once the system verifies that they are watching. If they come back within the timer, the plan is dropped. If they pick the cup up while the robot is on its way, the robot stops, and that night the user FSM is fixed so the same mistake does not happen again.

## I. Related Work

| Work | Goal and method | Limitation | What NOONCHI does |
|---|---|---|---|
| **Action Genome** (Ji et al., CVPR 2020, Stanford) | Recognizes 157 human actions in video by decomposing each action into how person-object relations change over time. Reading the relations accurately raises mAP from 42.5% to 60.3% (44.3% with predicted relations). | 230K frames were labeled by hand, so every new environment needs relabeling. The output is only an action name, which cannot tell *when* to help. Scene graphs are limited to a fixed set of 35 objects and 25 relations. | Uses a **home-robot ontology** so a lightweight VLM alone interprets the scene and tracks state, without new labels. |
| **SLaTe-PRO** (Patel, Prakash & Chernova, CoRL 2023, Georgia Tech) | Predicts which objects the user will need in the next 30 minutes from object locations and activity history, sets them out in advance and tidies them after use. Asks a question when the prediction is uncertain (e.g. *"Will you have cereal this morning?"*). F1 rises from 0.43 (prior work) to 0.57, and to 0.60 with questions, in three simulated homes. | Prediction fails when the user deviates from the learned pattern. If a meal runs late, the robot tidies objects that are still in use, and it has to ask whenever it is unsure. | Moves the target of routine learning **from objects to the user FSM**. |
| **Conventional robots** (behavior trees, state machines, ROS 2 Nav2) | Act on a command or a scheduled time and check only conditions coded in advance. | Recognize only commands and sensor values. A developer has to edit the rules when habits change. | Helps **at the moment the user state changes**. |
| **LLM agents** (an LLM or VLM decides each time) | Interpret the scene anew and decide on each request. | Checks before acting depend on prompt rules, and nothing is learned between runs. | Re-checks before executing and cancels when the situation changes. **Learns habits by nightly reflection** that passes a format check. |

## II. Architecture

![NOONCHI architecture: phone sensors feed a local Node.js core; a shared Qwen model interprets scenes and reasons over changes.](docs/architecture/architecture-overview.png)

The prototype splits the robot across an Android phone, a local Node.js service (**NOONCHI Core**) and an AWS EC2 g6e.2xlarge with one NVIDIA L40S (48 GB). The selected architecture shares **Qwen3.5-35B-A3B (FP8)** across two roles. Scene interpretation records what is visible, such as a cup touching a person's lips. Action-stage reasoning reads recent changes in those records to decide whether the person is still drinking or has finished. YOLO26 handles object detection separately.

| Stage | Input and output |
|---|---|
| **Sensing Module** | The phone sends camera frames and ARCore/WebXR pose over Tailscale. YOLO26 supplies detections; Qwen describes the latest frame using the ontology. World State tracks objects and confirms changes across observations. |
| **Decision Agent** | During the day, the agent reads changes in World State and selects an event supported by those records. The user FSM checks the current state and transition conditions before starting a timer, cancelling a plan or requesting a task. At night the agent reviews events and outcomes to revise transition rules and timers. |
| **Execution Module** | When a transition requests a task, this module rechecks its preconditions and runs the robot FSM steps. It can stop if the scene changes. The prototype controls appliances through Matter or LG ThinQ; a person stands in for the robot's arm and wheels. |

**State and transport.** World State holds the current scene; Redis Streams carries events between modules. The architecture assigns the ontology, user FSM, robot FSM and history to Neo4j. These are different responsibilities: a photo updates the scene, an event describes what changed, and an FSM rule determines whether the robot should act.

**What runs by default.** The diagram shows the selected design, not the configuration started by [Docker Compose](deploy/compose.yaml). The checked-in GPU profile starts one vLLM service, Qwen3.5-35B-A3B, for both vision and reasoning. With no `REDIS_URL`, modules use the in-process bus; the [history implementation](src/brain/history/db.ts) uses SQLite. See [.env.example](.env.example) for overrides.

**Why this model?** Two separate L40S experiments used five home videos of one person. In the [photo experiment](https://github.com/noonchi-home/experiment/blob/b90a6ec13c7b2a68fd005da05eed5222971ecfb0/seokjun/2026-12-04_photo-ai-size-aws/report.pdf), median time per photo fell from 7.18 s (9B) to 4.02 s (35B-A3B); GPU memory allocations and run dates differed. In the [judgment experiment](https://github.com/noonchi-home/experiment/blob/b90a6ec13c7b2a68fd005da05eed5222971ecfb0/seokjun/2026-12-03_judge-model-size-aws/report.pdf), median time fell from 6.22 s (27B) to 1.31 s (35B-A3B), with 132 vs. 134 correct answers out of 180. Neither experiment measured both roles running together end to end.

## III. How It Works

### A. Ontology-Constrained Scene Graph Generation

In its scene-interpretation role, Qwen receives the latest photo and YOLO detections. Earlier frames, when supplied, provide context; the model records only what is visible in the latest frame. World State represents the result as a scene graph $G_t = (V_t, E_t)$. The tuples below show the subject, relation, object and place.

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

**The same observed relation has the same label across frames.** Short, enum-only output lowers latency, leaves less room for hallucination, and feeds World State and FSM conditions directly. Every scene graph passes a format check against the ontology. World State adds a relation after two agreeing observations and removes it after three misses; what is out of view is not evidence, and appliance signals arrive separately from Matter and ThinQ.

### B. FSM-Gated Proactive Decision Agent

The Decision Agent uses the shared model to interpret changes; the FSM, not the model, determines which transition can run.

**1. Trigger Perception.** The agent reads timestamped changes in the scene graph, not the photos themselves. For example, a change in the person's location from the living room to `not_visible` is evidence for `person disappeared`. A cup that remains on the table is context, not a new event. The [trigger picker](src/brain/userfsm/pick.ts) rejects camera triggers whose evidence does not match a new observation.

**2. User FSM.** Triggers move the resident's activity FSM. Each transition may carry a guard, a timer and a robot task. The FSM starts in idle and tracks each ongoing activity separately. For example, the resident can keep drinking when they start watching TV. See the [activity and timer rules](docs/keyword-pipeline.md#fsm-활동과-타이머).

The baseline diagram uses a 10 s cup timer and a 5 s TV timer. In the learned replay, leaving the chair starts a learned 30 s cup timer. The TV policy migration adds a 2 s timer to *watching TV done*. After the resident leaves the sofa, it starts when camera evidence confirms the viewing area is visible and vacant. A returning viewer or lost coverage stops the countdown. If the timer expires with the area still vacant, the system requests TV power-off.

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

**3. Task Manager.** In the baseline cup example, the agent uses the following rules to decide when to run the plan.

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
| Execution checks | The same cup was seen recently, is still out of the sink, and is free to pick up. The four-step plan can proceed when the cup reports `has_contents`. Water and cola refill tasks require a confirmed empty cup. |
| Steps (robot FSM) | move → pick → move → place |
| Stop condition | `(person, holding, cup1)` starts |

```text
Algorithm 1 · Proactive Decision Loop
on scene-graph change ΔG_t:
  e ← trigger(ΔG_t)                     # Trigger Perception, ontology words only
  if e has no eligible transition: reject
  update the destination activities    # User FSM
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

### Earlier 9B/27B experiment: scene graphs vs. free text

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

### Learned replay

Learned replay starts with a saved learned FSM. It uses recorded camera observations and appliance events, with human-reviewed frame metadata for TV attention and for viewing-area coverage and occupancy when supplied. It reuses archived user FSM model judgments matched by source frame time and archived planner responses matched by task. The runtime recomputes FSM transitions and execution results from those inputs. [Replay script](scripts/record-learned-take.ts).

The film has no phone position, so the runtime reads arrival from the picture: going to the table ends on the first photo after the go command that reads the inside of the cup the next step picks up (empty or not, `picturedCupArrival` in `src/act/robot/steps.ts`), and going to the sink ends as `picturedSinkArrival` describes. Without the first rule the pick-up command left only after the performer was seen holding the cup (film 09: 63.8 s, the hand reaches at 57.6 s; with the rule 56.3 s). Pass `--chrome headless-gpu` to `scripts/record-learned-take.ts` when the film page dies part-way under the default software GL. The run is real time: the TV-off at the end of film 09 needs the frame results inside its 2 s vacancy timer and came in one of four complete runs, so check the result for `/manager/directive` and run again when it is missing.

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

Open the local dashboard at `http://127.0.0.1:8200`. To connect a physical phone, expose the hub on an HTTPS origin that the phone can reach. Scan the dashboard's QR code inside the installed Android app, or open the same `/mobile/` URL in the browser. Configure the AR origin and the APK's public signing certificate before using TWA.

To run the checked-in two-service GPU profile (not the shared 35B-A3B configuration in the architecture diagram):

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

The code is licensed under AGPL-3.0. The YOLO26 models in `models/` are distributed under AGPL-3.0 by Ultralytics. The day and night prompts in `src/brain/userfsm/pick.ts` and `src/brain/userfsm/night.ts` are translated into Korean and modified from the PAM paper prompts: D. Lee, M. Park et al., [An Agentic Framework for Proactive Robots with Procedural Assistance Memory](https://arxiv.org/abs/2610.21211), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
