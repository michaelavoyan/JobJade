// Generic agents orchestrator. Mission workflows register their tools and
// specialist agents on top of the shared runtime.

import { registerPrReviewWorkflow } from "./workflows/pr-review.js";
import { registerSecurityReviewWorkflow } from "./workflows/security-review.js";
import { registerReleaseAuditWorkflow } from "./workflows/release-audit.js";
import { registerDocsReviewWorkflow } from "./workflows/docs-review.js";
import { registerProductionTestWorkflow } from "./workflows/production-test.js";

export default {
  id: "agents-orchestrator",

  async setup(ctx) {
    await registerPrReviewWorkflow(ctx);
    await registerSecurityReviewWorkflow(ctx);
    await registerReleaseAuditWorkflow(ctx);
    await registerDocsReviewWorkflow(ctx);
    await registerProductionTestWorkflow(ctx);
  },
};
