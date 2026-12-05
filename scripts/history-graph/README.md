# SQLite archive history in Neo4j

Run from the checkout with Python 3.10+ and a Neo4j database exposing the transactional HTTP endpoint. The two-take import was tested with Neo4j Community 2026.10.2. Keep the private video-execution archives outside the checkout.

## Import and query

PowerShell example for the local integration database. Point `NOONCHI_TAKES_DIR` at the private directory containing the two takes. Set `NEO4J_PASSWORD` in the environment if authentication is enabled. `NEO4J_USER` and `NEO4J_DATABASE` both default to `neo4j`. The database user needs permission to create the history ID uniqueness constraint and write graph data.

```powershell
$env:NEO4J_HTTP_URL = 'http://localhost:17474'
$takes = $env:NOONCHI_TAKES_DIR
$cli = 'scripts/history-graph/import_history.py'
python -B $cli import --take-dir "$takes/08-6" --segment delivery-13 --dry-run
python -B $cli import --take-dir "$takes/08-6" --segment delivery-13
python -B $cli import --take-dir "$takes/09-4" --segment delivery-15
python -B $cli query why-move --take-dir "$takes/08-6"
python -B $cli query drink-tv --take-dir "$takes/09-4"
```

Each import prints the scope, fingerprint, and counts for the take's projection. Neo4j also stores a shared `OntologyCatalog` and a link from each take's catalog reference. Both queries accept `--scope-id <scope_id>` from the import output, so they can run after the private files are unmounted. The runnable Cypher files in [queries](queries) take a `$scope_id` parameter.

In Neo4j Browser, set `:param scope_id => '<scope_id from the import>'` and run [first-move-graph.cypher](queries/first-move-graph.cypher) to see the first move, its plan, the recorded decision and the observation behind the timer. A check on the same plan and decision is shown alongside the move. The trace's own cause ID is a separate relationship.

Every selected row from the source `events` table has a `LedgerEvent` with the row ID, kind, journal timestamp and selection basis. Typed projections link to the specific row through `FROM_LEDGER_EVENT`. Media stays in the archive. `RecordingFrame` stores its reference and offset.

## What the graph can explain

| Question | Evidence |
| --- | --- |
| Which take and segment? | `job.json` supplies home, session and media SHA. The take directory supplies the take name. The recorded camera pass supplies its delivery anchor. Use `--segment` to disambiguate repeated passes. Events without direct media references carry their capture-time or journal-time selection basis. |
| Why did the robot move? | A recorded robot sample points to its plan step using plan ID, step number and label. Trace revisions preserve recorded step, decision and cause IDs. A decision can link to a user action when its recorded ID and sequence match the producer's deterministic algorithm. The latest prior user sample is partial temporal context. |
| Did drinking and TV overlap? | `drink-tv` returns the source event IDs for observed mouth-on-cup and TV power, any judgment on the same recorded frame, and the count of answers containing both visual facts. If no judgment has an activities map, the joint FSM count is `null`. |
| Which definitions apply? | The graph preserves archived home User FSM versions, state and transition rules, and session manual-learning versions. Decision memory-version joins and candidate version matches have distinct relationship types. The ontology and robot state projection come from a checkout reference with source paths, revision and digests. A missing archived robot FSM version is represented by `MissingDefinition`. |

The two takes share a home and session. Even their User FSM v3 definitions differ. Each historical record has a deterministic ID within its home, session, take and segment. A uniqueness constraint and a single data transaction keep retries atomic. A different graph fingerprint for a previously imported scope stops the write. Use a fresh integration database to compare changed projections. The importer reads sealed SQLite copies and keeps any WAL scratch files in an OS temporary directory.

## Verification

```powershell
python -B -m unittest discover -s scripts/history-graph/tests -v
```

The checked-in catalog contains public source definitions. To refresh it in a checkout with the project's development dependencies installed, run `node --import tsx scripts/history-graph/generate_reference.mjs` and review the generated [catalog](reference_catalog.json).

## Replay the rule-first experiment

Run from the checkout root with Node and the project dependencies installed. The two capture source directories must match the takes in argument order. The cache directory contains the recorded predictor replies. Keep the detailed output with the private recordings.

```powershell
node --import tsx scripts/offline-model-bypass.ts --cache-root $env:NOONCHI_JUDGMENT_CACHE --capture-src $env:NOONCHI_CAPTURE_08 --capture-src $env:NOONCHI_CAPTURE_09 --out "$takes/replay-result.json" "$takes/08-6" "$takes/09-4"
```

The experiment tests the first empty, quiet scene on each take. It replays later camera judgments, appliance deliveries and clock callbacks in recorded order. The report compares states, actions and timer deadlines for both runners, and distinguishes historical completion latency from the time to evaluate the local rule. The production service does not use the experiment.
