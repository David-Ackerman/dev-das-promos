/** What a prompt may need besides its input. Prices and links are never something the model writes back. */
export interface PromptVars {
  /** NICHE: who the channel is for. */
  niche?: string;
}

export interface Prompt {
  /** "<task>@<date>", saved with each post. Bump it whenever the text changes (test/ai-tasks.test.ts checks). */
  version: string;
  system: (vars: PromptVars) => string;
}
