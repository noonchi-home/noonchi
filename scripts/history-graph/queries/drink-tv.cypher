MATCH (segment:TakeSegment {history_id:$scope_id})
CALL {
  WITH segment
  MATCH (o:Observation)-[:HAS_RELATION]->(r:ObservedRelation)
  WHERE o.scope_id = segment.history_id
    AND ((r.predicate = 'mouth_on' AND r.subject =~ 'person(_[0-9]+)?' AND r.object =~ 'cup(_[0-9]+)?')
       OR (r.subject =~ 'tv(_[0-9]+)?' AND r.predicate IN ['turned_on','turned_off']))
  WITH o, collect(DISTINCT r.predicate) AS predicates
  OPTIONAL MATCH (o)-[:AT_RECORDED_FRAME]->(:RecordingFrame)<-[:AT_RECORDED_FRAME]-(j:UserJudgment)
  WITH o, predicates, collect(DISTINCT j { .event_id, .state }) AS judgments_at_same_frame
  ORDER BY o.observed_ms, o.event_id
  RETURN collect({event_id:o.event_id, observed_ms:o.observed_ms, frame_id:o.frame_id,
                  mouth_on_cup:'mouth_on' IN predicates, tv_on:'turned_on' IN predicates,
                  tv_off:'turned_off' IN predicates, judgments_at_same_frame:judgments_at_same_frame}) AS observations
}
CALL {
  WITH segment
  MATCH (j:UserJudgment) WHERE j.scope_id = segment.history_id
  OPTIONAL MATCH (j)-[:HAS_ACTIVE_STATE]->(a:ActivityState)
  WITH j, collect(DISTINCT a.state) AS active
  ORDER BY j.observed_ms, j.event_id
  RETURN collect({event_id:j.event_id, state:j.state, observed_ms:j.observed_ms,
                  map_recorded:j.activities_recorded, active:active}) AS judgments
}
WITH observations, judgments, [j IN judgments WHERE j.map_recorded] AS mapped
RETURN size([o IN observations WHERE o.mouth_on_cup]) AS mouth_on_cup_observations,
       size([o IN observations WHERE o.tv_on]) AS tv_on_observations,
       size([o IN observations WHERE o.mouth_on_cup AND o.tv_on]) AS same_answer_observations,
       size(mapped) AS judgments_with_activity_map,
       CASE WHEN size(mapped) = 0 THEN null ELSE
         size([j IN mapped WHERE 'drinking ongoing' IN j.active AND 'watching_tv ongoing' IN j.active])
       END AS recorded_joint_activity_samples,
       [j IN judgments WHERE j.state IN ['drinking ongoing','watching_tv ongoing'] |
         {event_id:j.event_id, observed_ms:j.observed_ms, state:j.state}] AS recorded_state_samples,
       observations AS observation_evidence
