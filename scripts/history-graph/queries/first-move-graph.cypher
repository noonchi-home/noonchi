MATCH stepPath=(step:PlanStep {scope_id:$scope_id, kind:'move'})
               <-[:REFERS_TO_STEP]-(rev:TraceRevision {kind:'EXECUTION', state:'pending'})
WITH stepPath, rev ORDER BY rev.event_id LIMIT 1
OPTIONAL MATCH causePath=(rev)-[:RECORDS_CAUSE]->(:TraceRow)
OPTIONAL MATCH decisionPath=(rev)-[:REFERS_TO_DECISION]->(d:Decision)
OPTIONAL MATCH actionPath=(d)-[:DERIVED_FROM_ACTION]->(action:UserTransition)
OPTIONAL MATCH timerPath=(action)-[:EXPIRES_TIMER_STARTED_BY]->(start:UserTransition)
OPTIONAL MATCH observationPath=(start)-[:TRIGGERED_BY]->(:Trigger)-[:SUPPORTED_BY]->(:TriggerEvidence)
OPTIONAL MATCH framePath=(start)<-[:HAS_EVENT]-(:UserJudgment)-[:AT_RECORDED_FRAME]->(:RecordingFrame)
OPTIONAL MATCH checkPath=(rev)-[:REFERS_TO_PLAN]->(:Plan)<-[:REFERS_TO_PLAN]-(check:TraceRevision {kind:'GUARDRAIL', state:'done'})-[:REFERS_TO_DECISION]->(d)
WHERE check.event_id <= rev.event_id
RETURN stepPath, causePath, decisionPath, actionPath, timerPath, observationPath, framePath, checkPath
