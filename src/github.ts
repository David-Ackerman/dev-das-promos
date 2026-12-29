import type { Config } from "./config.ts";

/** Starts a GitHub Actions workflow of this repo (needs GH_DISPATCH_TOKEN + GH_REPO). */
export async function dispatchWorkflow(
  gh: NonNullable<Config["githubDispatch"]>,
  workflow: string,
  inputs?: Record<string, string>,
): Promise<Response> {
  return fetch(
    `https://api.github.com/repos/${gh.repo}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${gh.token}`,
        accept: "application/vnd.github+json",
        "user-agent": "das-promos-bot",
        "content-type": "application/json",
      },
      body: JSON.stringify({ ref: gh.ref, ...(inputs ? { inputs } : {}) }),
    },
  );
}
