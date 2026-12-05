MATCH (step:PlanStep {scope_id:$scope_id, kind:'move'})
OPTIONAL MATCH (sample:RobotStateSample)-[:FOR_STEP]->(step)
WITH step, collect(DISTINCT sample.event_id) AS robot_event_ids, collect(DISTINCT sample.state) AS robot_states
OPTIONAL MATCH (revision:TraceRevision)-[:REFERS_TO_STEP]->(step)
OPTIONAL MATCH (revision)-[:RECORDS_CAUSE]->(cause:TraceRow)
OPTIONAL MATCH (revision)-[:REFERS_TO_DECISION]->(decision:Decision)
OPTIONAL MATCH (decision)-[derived:DERIVED_FROM_ACTION]->(action:UserTransition)
OPTIONAL MATCH (judgment:UserJudgment)-[:HAS_EVENT]->(action)
OPTIONAL MATCH (action)-[:EXPIRES_TIMER_STARTED_BY]->(start:UserTransition)<-[:HAS_EVENT]-(starter:UserJudgment)
OPTIONAL MATCH (start)-[:TRIGGERED_BY]->(:Trigger)-[:SUPPORTED_BY]->(evidence:TriggerEvidence)
OPTIONAL MATCH (starter)-[:AT_RECORDED_FRAME]->(frame:RecordingFrame)
OPTIONAL MATCH (revision)-[:REFERS_TO_PLAN]->(plan:Plan)<-[:REFERS_TO_PLAN]-(guard:TraceRevision {kind:'GUARDRAIL', state:'done'})-[:REFERS_TO_DECISION]->(decision)
WHERE guard.event_id <= revision.event_id
RETURN step.step_id AS move_step, robot_states, robot_event_ids,
       revision.event_id AS trace_event_id, revision.rev AS revision_number,
       cause.trace_id AS recorded_cause_id, cause.name AS recorded_cause_name,
       decision.decision_id AS recorded_decision_id, derived.basis AS action_link_basis,
       action.action AS action, action.trigger AS action_trigger, judgment.event_id AS judgment_event_id,
       collect(DISTINCT guard { .event_id, .name, .output }) AS checks_on_same_plan_and_decision,
       start.trigger AS timer_start_trigger, action.event_ms AS action_event_ms,
       evidence { .event_id, .subject, .relation, .object, .change, .class, .attribute, .from, .to } AS timer_start_evidence,
       frame.offset_ms AS timer_judgment_frame_ms,
       CASE WHEN cause IS NULL THEN 'missing' ELSE 'recorded trace cause_id' END AS cause_provenance,
       CASE WHEN action IS NULL THEN 'missing' ELSE 'derived from recorded action identity' END AS action_provenance
ORDER BY move_step, trace_event_id
