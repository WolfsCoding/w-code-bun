import { commandFor, isShim, withEnv, type Env } from "./process";

/** How the CLI of one account is started. */
export type Launch = {
  /** The program, and what goes before the arguments of the provider. */
  command: string[];
  /** What the user adds to the arguments of a turn. The provider decides where they go. */
  args?: string[];
  /** Over the environment of the app. An undefined value takes a variable away. */
  env?: Env;
  /** Values that must not reach a thread, a log or an error message. */
  secrets?: string[];
};
export const toLaunch = (how: string[] | Launch): Launch =>
  Array.isArray(how) ? { command: how } : how;
export const envOf = ({ env }: Launch) => withEnv(env);

/** The command line that starts the CLI with these arguments. */
export function commandLine({ command: [binary, ...prefix], args = [] }: Launch, rest: string[]) {
  // cmd.exe would act on these characters in the arguments of a shim.
  const unsafe = isShim(binary) && args.find((arg) => /[&|<>^%!"]/.test(arg));
  if (unsafe)
    throw Error(
      `${binary} is a script, which cannot take the argument ${unsafe}. Name the program itself.`,
    );
  return commandFor(binary, [...prefix, ...rest]);
}
