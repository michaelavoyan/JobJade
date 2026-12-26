// Generic agents orchestrator. Mission workflows register their tools and
// specialist agents on top of the shared runtime.

import { registerPrReviewWorkflow } from "./workflows/pr-review.js";

export default {
  id: "agents-orchestrator",

  async setup(ctx) {
    await registerPrReviewWorkflow(ctx);
  },
};
