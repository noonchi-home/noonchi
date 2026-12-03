# Agentic FSM for Proactive Home Robot

**NOONCHI** · LG Electronics × Hanyang University · Software Engineering 26-2

![Node.js](https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![three.js](https://img.shields.io/badge/three.js-r187-000000?logo=threedotjs&logoColor=white)
![Matter](https://img.shields.io/badge/matter.js-0.17-1A1A1A)
![Redis](https://img.shields.io/badge/Redis-8.10-FF4438?logo=redis&logoColor=white)
![MCP](https://img.shields.io/badge/MCP_SDK-1.32-D97757)
![OpenAI](https://img.shields.io/badge/OpenAI_SDK-7-412991?logo=openai&logoColor=white)

## Overview

A resident has left the dining table, and their cup is still on it. If the robot clears it right away, it may take a cup the resident meant to use again. If it asks every time, the resident has to answer whenever anything is tidied. The robot has to know what it can check for itself and when it should ask.

NOONCHI is a prototype of the decision system for LG’s home robot CLOiD. It tracks activity against the **resident’s FSM (the user FSM)**, not the robot’s, and the agent helps at the **moment the user state changes**. Before executing, it checks again and cancels if the situation has changed. Each night, **self-reflection** revises the FSM rules. The user FSM and the agent work together.

| Level | What it represents | Cup example |
|---|---|---|
| 01 · Perception | Camera frames become structured states of people, objects and actions, recorded on the home’s floor plan | `person · sitting on · chair · living room`, `person · holding to mouth · cup · living room` |
| 02 · State tracking | The resident’s activities are modeled as states and transitions, so the current activity and its changes are tracked in real time | Both relations hold, so *drinking started* moves the user FSM to drinking |
| 03 · Reflection | Each night the day’s record is reviewed, and only revisions that pass the checks go into the rules | A cancelled clearing becomes a counterexample, and the next version adjusts a transition condition or a timer |
| 04 · Proactive action | The situation is judged, help comes at the moment it is needed, and the plan changes as soon as something changes | The cup is cleared after the resident moves to the TV, and clearing stops when they pick the cup up again |

When the user FSM reaches a transition that carries a task, it calls the agent. The agent decides whether to run now, observe more, or wait, and the robot FSM carries out the steps. If the resident returns and picks up the cup during execution, the agent decides again and cancels the remaining steps.

Live and recorded scenes use the same viewing layout. The camera image fills the Vision panel. The Digital Twin places each state in a speech bubble next to its subject. In the System Monitor, the resident and robot state cards open their transition diagrams. The Node Bus highlights the sender and receiver of a message across four fixed rows, and the decision card shows the evidence for the current action.

## I. Background

### A. Why It Matters

A cup sits on the table beside an empty chair. The resident may have gone to fetch more water, and clearing should wait. Or they may have finished and sat down on the sofa to watch TV, and clearing can start. The cup is in the same place in both cases, but the situation is different.

Prior work predicts where objects go next. STOT (Georgia Tech) predicts each object’s next location from the current arrangement and the time of day, and SLaTe-PRO asks the resident when a day differs from the routine. Knowing where the cup goes is a different decision from knowing whether it can be cleared now. Before asking every time, the robot needs cues it can check for itself.

### B. The Question

> **What should a home robot check for itself, and when should it ask the resident?**

1. Which visible cues show what the resident is doing now?
2. Which change in activity marks the moment to help?
3. What must the robot confirm again before acting, and what should make it cancel?
4. How can the robot correct its rules from each day’s record?

### C. Goals

- **Perception.** Write each scene only in ontology keywords, so the same scene always yields the same keywords and the scene graph feeds World State and FSM conditions directly.
- **State tracking.** Model the resident’s activities as states and transitions of the user FSM, and track the current activity and its changes in real time.
- **Reflection.** Each night, review the day’s record and add only revisions that pass the checks to the rules.
- **Proactive action.** Decide the timing when the user state changes, check again before executing, and cancel when the situation changes.

## II. Data

Each observation in a manual session has a source, actor, object and time. An annotated recording identifies the original file by its SHA-256 digest and the observation by its offset in that file. Replaying a recording preserves those identifiers. A filmed appliance switching off records a visible outcome. A device acknowledgement and a confirmed power reading each require their own records.

| Dataset | Contents | What it tests |
|---|---|---|
| Home videos of cup clearing | Three videos, filmed with a glass mug, a tall glass, and a white mug. Each has five clips from leaving the table through placing the cup in the sink. | Whether the server issues commands in order and completes the clearing plan. |
| Synthetic household records | One resident’s week of daily-life records. Each entry is marked as synthetic. | Whether nightly reflection finds where the FSM’s actions and the outcomes diverged and saves a next-day user FSM. |
| Routine videos | A study routine and an evening routine, each filmed across two days. | How FSM memory affects action selection on the same videos. |

The planned end-to-end evaluation separates **learning occasions from assistance occasions**. The learning recordings show the resident clearing their own cup. The evaluation recordings start with the resident leaving it behind. One ending shows the resident continuing another activity. In the other, they return and pick up the cup again.

## III. How It Works

### A. Architecture

A GPU server and a phone, joined on a private network, stand in for one robot. The phone is CLOiD’s eyes and sends camera frames with its ARCore pose. The phone and the server connect only over a Tailscale private network, closed to outside access. Instead of a GPU on the robot, one AWS EC2 instance (g6e.2xlarge) runs the recognition and reasoning models as the robot’s brain. The Decision Agent decides when to help, and the Execution Module sends instructions to the phone or controls appliances through Matter and LG ThinQ. A person follows the phone’s instructions in place of a robot arm and wheels.

| Process | Input | Output |
|---|---|---|
| Daytime observation | Camera frames, phone pose, appliance signals | A scene graph in ontology keywords: relations such as sitting on and holding, and attributes such as location, contents, visual state and signal state |
| Activity inference | Changed scene-graph relations, the user FSM’s transition conditions | The current user FSM state and transition, such as *drinking started* → drinking |
| Planning and execution | The task passed when the user FSM calls the agent, the current scene graph | Run now, observe more, or wait; the robot FSM steps move, pick, move, place; cancel when the situation changes |
| Nightly reflection | The user FSM, the day’s record of scene-graph changes and signals, robot execution results | A new version of the user FSM, applied from the next day |

On the local server, three Node.js modules, the Sensing Module, the Decision Agent and the Execution Module, exchange events over Redis Streams. The Sensing Module asks the vision models on EC2 about objects and the scene. The Decision Agent decides with the reasoning model, which also runs nightly reflection. Decisions read and write World State, the robot FSM and the user FSM, and history accumulates in SQLite. The dashboard brings together the live camera view, the digital twin, and the decision trace. [Architecture notes](docs/architecture/architecture-notes.md) · [Android architecture](docs/architecture/android-app-system.md) · [WebXR step round trip](docs/architecture/webxr-roundtrip.md)

### B. Observation: YOLO26 and the VLM

YOLO26 detects people and objects. Qwen3-VL-8B writes the scene only in the words of a fixed **ontology**, and only what it can see, as subject · relation · target · place: `person · sitting on · chair · living room`, `person · holding to mouth · cup · living room`. Turning each line into nodes and relations gives the **scene graph**.

The ontology has three classes. A **person** has a location (living room, kitchen, …, not visible). An **object** such as a cup, bottle, bowl or book has a location and contents (empty, filled, not visible). **Furniture and appliances** such as a chair, sofa, bed, sink, floor or TV have a location, a visual state seen by the camera (on, off, not visible) and a signal state reported by the appliance (on, off, unknown). Relations are fixed together with their subject and target: a person is *holding* or *holding to mouth* an object, an object is *on* or *in* furniture or an appliance, and a person is *sitting on*, *lying on* or *standing on* furniture.

**The same scene always yields the same keywords.** Short output lowers latency and leaves less room for hallucination, and the keywords feed World State and FSM conditions directly. Each scene graph passes a format check against the ontology, and only the changed relations go to the agent.

### C. World State

World State keeps the scene graph’s instances, such as person1, chair1 and cup1, with their attributes, their relations and when each was last confirmed. ARCore combines the camera with the inertial sensor to track the phone’s pose in meters, and Android Chrome’s WebXR passes each frame’s image, 6DoF pose and projection matrix together. The server can therefore place a cup seen in a photo in home coordinates on the digital twin, which stays a common reference when the camera turns away and later returns to the same table or sink.

For cup clearing, the system must identify **the cup the resident used**, verify **whether it is still on the table**, and distinguish **an empty cup from one whose contents are not visible**.

Appliances keep the visual state from the camera and the signal state from Matter or ThinQ separately. The daily workflow also turns observations into timestamped text for the decision model. [World State vocabulary](src/world/vocab.ts) · [Observation text](src/world/text.ts) · [Manual observation contract](src/contract/manual-learning.ts)

<a id="d-behavior-prediction-person-state-fsm-and-decision-policy"></a>

### D. Behavior Prediction: Person-State FSM and Decision Policy

The dashboard calls this step **FSM decision (FSM 판단)**. The agent reads the scene graph and compares it with the transition conditions. When condition 1, `person → chair = sitting on`, and condition 2, `person → cup = holding to mouth`, both hold, it reads the transition *drinking started* and sets the user FSM to **drinking**. Keeping the activity FSM as memory that the model reads at each decision follows Lee et al. (2026). NOONCHI attaches each robot task to a transition rather than to a rule inside a state.

**The agent is called at a user FSM transition.** When the resident leaves the seat, the user FSM starts a timer and stays in drinking. When the TV turns on and the resident’s location is confirmed, it moves to watching TV and calls the agent with the task *clear cup*. [User FSM and validation rules](src/brain/decision.ts)

| Decision | Evidence |
|---|---|
| What is the resident doing? | person1 is sitting on chair1 and holding cup1 to their mouth, so the user FSM is in drinking. |
| When is the agent called? | The resident left the seat, the TV turned on, and the resident’s location was confirmed. |
| Can execution begin? | The same cup is confirmed empty and nobody is using it. |
| What would change the decision? | The resident returns and picks up the cup again. |

In the demonstration, seeing the resident sit on the sofa and watch TV provides evidence that they have moved on to another activity. If they had left to fetch more water, clearing would wait.

### E. Plans Prepared Ahead and Step Execution

The agent decides the timing: run now, observe more, or wait. When it runs the plan, the robot FSM goes from idle through move, pick, move and place, and the agent confirms that placing is done before the robot waits in front of the TV. The clearing plan can be prepared while the resident is still drinking, but the scene is checked again after the resident leaves, before the first command.

The prototype uses the phone to guide a person through the physical steps, one instruction at a time: pick up the cup, walk to the sink, and put it down. If a drink remains, the system asks whether to discard it. If the contents remain unknown, the plan stops.

If the resident returns and picks up the cup during execution, the user FSM goes from watching TV back to drinking. The agent decides again and chooses to cancel rather than continue or wait. The robot FSM cancels the remaining move and pick steps and returns to idle, and the phone says “Stopped because the person is using that object.” The cancelled task is recorded and becomes a counterexample for that night’s reflection.

<a id="f-learning-nightly-reflection-and-fsm-updates"></a>

### F. Learning: Reflection and FSM Updates

Each night, self-reflection takes three inputs: the current user FSM, the day’s record of scene-graph changes and signals, and the robot’s execution results.

Reflection first splits the day’s record into episodes of activity. It then finds where the actions the FSM produced and the actual outcomes diverged, and drafts revisions to transition conditions or timer lengths using the ontology’s attributes and relations. The new version of the user FSM applies from the next day, and that day’s results become the next record.

**Format check.** A revision passes only if it uses no word or combination outside the ontology lists and keeps one arrow per signal. Revisions that pass go into the new version. [Nightly reflection](src/brain/userfsm/night.ts) · [Assistance outcomes](src/contract/assistance-outcome.ts)

**Planned reinforcement learning.** The learning decision is which FSM edit to make during nightly reflection: keep a rule, refine its conditions, or change a timer. Later records reveal the value of the revision. For example, a revised rule should earn a higher reward if it still clears cups left behind and stops clearing when the resident comes back for the cup. The reward design and the evaluation of this learning process are future work.

**How long does learning take?** In the experiment of Lee et al., the first night’s reflection produced an empty-bowl storage rule that was available for decisions on day 2. After day 3, the rule also recognized putting down the spoon as a cue, in addition to opening the laptop. For NOONCHI, the number of observations and nights before the cup-clearing rule enters the user FSM is an evaluation target. [Day-by-day FSM records from that experiment](https://github.com/DAVIAN-Robotics/PAM/blob/main/docs/static/data/pam-fsm.json)

### G. Screens People See

| View | What it shows |
|---|---|
| Android app | Hub pairing, reference photos, appliance registration, and observation positions |
| Phone camera and instructions | WebXR video and pose, step-by-step voice or screen instructions, and resident responses |
| Vision | The people, objects, and relations visible to the robot |
| Digital Twin | Appliance states, the planned route, and the object the current task targets |
| Agent Trace | The sequence of observations, decisions, and execution steps |
| Manual session dashboard | The recorded FSM and policy versions, user and robot states, actual Node Bus deliveries, the current decision and task progress. The playback controls select historical records. |

The cup demonstration is designed to expose the point where the two runs diverge. In the first, confirmation that the same empty cup remains on the table supports execution. In the second, seeing the resident pick the cup up again explains why the plan is cancelled. [Dashboard reference](docs/reference.md#dashboard-and-agent-trace)

## IV. Results

**Cup-clearing video replays.** The server received each video through the phone input path. The evaluation checked command order and plan completion.

| Video | Verdict | First command after the resident left |
|---|---|---:|
| Glass mug | Pass | 3.5 s |
| Tall glass | Pass | 3.2 s |
| White mug | Pass | 1.9 s |

**Routine experiment.** The team measured action-choice F1 on the same videos with and without FSM memory.

| Routine | With FSM memory | Without memory |
|---|---:|---:|
| Study, day 2 | 0.41 | 0.04 |
| Evening, day 1 (routine changed) | 0.27 | 0.00 |
| Evening, day 2 | 0.25 | 0.08 |

In the evening routine, the system missed an opportunity to hand over a cup during the meal on day 1. After that night’s reflection, it predicted the handover on time on day 2. The team ran each condition once. In these videos the resident carried the cup away, so the experiment did not establish how many days it takes to learn to clear a cup that is left behind. [Team experiment record](https://github.com/noonchi-home/docs/blob/main/03_Sprints/Sprint-01/Tickets/S01-PSJ-02_4%EC%9D%BC-%EC%9D%BC%EA%B3%BC-%EC%98%81%EC%83%81-PAM-%EC%9E%AC%ED%98%84-%EC%8B%A4%ED%97%98.md)

The next evaluation will measure how many observations and nights pass before the clearing rule enters the user FSM, how often the robot correctly clears a cup left behind, how often it attempts to clear a cup the resident reuses, and how much time elapses between obtaining sufficient evidence and issuing the first command.

## V. Comparison with Prior Work

| Prior work | What it does | What NOONCHI does differently |
|---|---|---|
| Patel and Chernova, *STOT* (Georgia Tech) | Records object locations over many days and predicts each object’s next location from the current arrangement and the time of day. Before a meal the robot sets the table with milk, cereal and a bowl; after it, the robot puts the milk and cereal back and takes the bowl to the sink. The main experiment scored which objects move where within 30 minutes. | Where the bowl goes and whether it can be cleared now are different decisions: if a meal runs longer than usual, the predicted move can come while the resident is still eating. NOONCHI follows the resident’s activity in the user FSM and starts clearing only after the activity changes and the same cup is confirmed again. |
| Patel, Prakash and Chernova, *SLaTe-PRO* (Georgia Tech) | Records objects and their locations as a scene graph and learns its changes together with the resident’s activity history to predict which objects move where. On a day that differs from the routine, such as cereal instead of the usual apple, it asks the question with the largest expected information gain, only when that gain passes a threshold, and updates the prediction from the answer. | The same object positions can mean different situations: leaving to fetch more water calls for holding off, and watching TV on the sofa after a meal calls for clearing. The paper does not model object states such as clean or dirty dishes. Before asking, NOONCHI checks cues it can see for itself: scene-graph relations in ontology keywords, the user FSM transition, and the cup’s contents. |
| Conventional robots (behavior trees, state machines, ROS 2 Nav2) | Recognize only commands and sensor values, act on a command or a scheduled time, check only conditions coded in advance, and need a developer to edit the rules when habits change. | NOONCHI tracks the resident’s activity in the user FSM, helps at the moment the user state changes, checks again before executing and cancels when the situation has changed, and revises its rules each night after checks. |
| LLM agents (an LLM or VLM decides each time) | Interpret the scene anew each time, act on a request or a fresh decision each time, rely on prompt rules for checks before acting, and start from scratch each time without learning. | NOONCHI keeps the flexibility of LLM decisions but writes scenes only in ontology keywords, so the same scene always yields the same keywords, and keeps each decision traceable in the user FSM, the robot FSM and the nightly versions. |

## VI. Limitations and Next Steps

So far a phone and a person have stood in for the robot’s eyes and body, in one home with one resident. Navigation and grasp success on a physical robot need separate evaluation. The system does not judge reuse intent, such as pouring more water, directly, and most learning records are synthetic. Long input is untested: there is no continuous video of a whole day.

1. **Connect to robot motion models.** Link NOONCHI to VLA and WAM motion models, so NOONCHI decides and the robot’s policy carries out the motion.
2. **Build a dataset of 2–4 person households.** Tell residents apart and learn each resident’s habits.
3. **Validate all day with a local lightweight VLM.** Run on real daily-life video.
4. **Measure routine acquisition on held-out days.** Measure when a rule enters the user FSM as observations accumulate, and test assistance and cancellation on days not used for learning.
5. **Apply reinforcement learning to FSM revision.** Choose FSM revisions with a designed reward, and extend the method to other household tasks.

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

## Sources

- Kaelbling and Lozano-Pérez coupled perception to manipulation decisions in simulation and on a PR2. NOONCHI uses the narrower idea of requesting a view of the original cup when its contents matter. [IJRR, 2013](https://lis.csail.mit.edu/pubs/tlp/IJRRBelFinal.pdf)
- Cakmak and Thomaz compared question types in robot teaching experiments. NOONCHI reserves the question about a remaining drink for a resident preference and uses observation for visible facts. The teaching experiment did not measure home cleanup performance. [HRI, 2012](https://sites.cc.gatech.edu/social-machines/papers/cakmak12_hri_active.pdf)
- Reflexion carried feedback between trials, and ExpeL extracted reusable guidance from prior experiences. NOONCHI evaluates structured changes to a versioned decision policy against recorded episodes. The cited experiments used other tasks. Household performance requires separate evidence. [Reflexion, NeurIPS 2023](https://proceedings.neurips.cc/paper/2023/file/1b44b878bb782e6954cd888628510e90-Paper-Conference.pdf) · [ExpeL, AAAI 2024](https://ojs.aaai.org/index.php/AAAI/article/view/29936)

- M. Patel and S. Chernova, *Proactive Robot Assistance via Spatio-Temporal Object Modeling*, CoRL 2022, PMLR 205. [Paper](https://proceedings.mlr.press/v205/patel23a/patel23a.pdf)
- M. Patel, A. Prakash, and S. Chernova, *Predicting Routine Object Usage for Proactive Robot Assistance*, CoRL 2023, PMLR 229. [Paper](https://proceedings.mlr.press/v229/patel23a.html)
- D. Lee, M. Park et al., *An Agentic Framework for Proactive Robots with Procedural Assistance Memory*, 2026. [Project and paper](https://davian-robotics.github.io/PAM/)
- Ultralytics, *YOLO26*. Qwen Team, *Qwen3-VL* and *Qwen3.5*.
- Google, *ARCore*. W3C, *WebXR Device API* and *WebXR Raw Camera Access*. Connectivity Standards Alliance, *Matter 1.4*.

## License

The code is licensed under AGPL-3.0. The YOLO26 models in `models/` are distributed under AGPL-3.0 by Ultralytics. The day and night prompts in `src/brain/userfsm/pick.ts` and `src/brain/userfsm/night.ts` are translated into Korean and modified from the PAM paper prompts: D. Lee, M. Park et al., [An Agentic Framework for Proactive Robots with Procedural Assistance Memory](https://arxiv.org/abs/2610.21211), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [License](LICENSE) · [Third-party notices](THIRD_PARTY.md)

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

Open the local dashboard at `http://127.0.0.1:8200`. To connect a physical phone, expose the hub on an HTTPS origin that the phone can reach. Scan the dashboard’s QR code inside the installed Android app, or open the same `/mobile/` URL in the browser. Configure the AR origin and the APK’s public signing certificate before using TWA. [Android guide](apps/android/README.md) · [Server and phone reference](docs/reference.md)

For GPU server deployment, run the following command. [Deployment guide](docs/deploy.md)

```bash
docker compose --env-file .env -f deploy/compose.yaml --profile gpu up -d --build
```
