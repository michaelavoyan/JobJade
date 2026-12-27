import {
  allProposedConstraintIds,
  clearAllDecisions as clearDecisionRows,
  clearDecision as clearDecisionRow,
  proposedConstraintIdsForJobs,
  type Db,
} from "../storage/db.ts";

/** Clear one decision and withdraw only the proposals derived from it. */
export function clearDecision(db: Db, jobId: string): boolean {
  return clearDecisionRow(db, jobId, {
    withdrawConstraintIds: proposedConstraintIdsForJobs(db, [jobId]),
  });
}

/** Clear all decisions and withdraw every still-proposed constraint. */
export function clearAllDecisions(db: Db): number {
  return clearDecisionRows(db, {
    withdrawConstraintIds: allProposedConstraintIds(db),
  });
}
