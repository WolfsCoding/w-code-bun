/** The start of a triage draft. The user writes what went wrong after it. */
export const triagePrompt = (file: string) => `Read \`${file}\` and follow it. `;
/** Whether a draft still starts as a triage one does. */
export const isTriage = (draft: string) =>
  /^Read `[^`\n]+[\\/]triage[\\/][^`\n]+` and follow it\./.test(draft);
