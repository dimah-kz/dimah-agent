export const DEMO_NAME = "Arya";
export const DEMO_EMAIL = "arya@example.com";
export const DEMO_PASSWORD = "demo-password-arya";
export const MONTHLY_LIMIT = 200;
export const TURN_HOLD = 110;
export const REQUEST_LIMIT = 3;
export const WINDOW_SECONDS = 20;
export const PARALLEL_SEARCH = "Run two searches at once";

export function monthBudget(subjectId: string) {
  return `month:${subjectId}:${new Date().toISOString().slice(0, 7)}`;
}

export const EXAMPLE_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET ?? "dimah-agent-example-secret-do-not-use";
