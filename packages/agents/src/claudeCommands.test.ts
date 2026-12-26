import { expect, test } from "bun:test";
import { claudeCommands } from "./claudeCommands";

const call = (message: string, id: string, name = "Bash") => ({
  type: "assistant",
  message: { id: message, content: [{ type: "tool_use", id, name, input: { command: id } }] },
});
const result = (id: string) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id }] },
});

test("a command that later calls of its message wait for is not held to block", () => {
  const commands = claudeCommands();
  const blocking = () => commands.blocking().map(({ id }) => id);
  commands.read(call("one", "build"));
  expect(blocking()).toEqual(["build"]);
  commands.read(call("one", "Read the output", "Read"));
  expect(blocking()).toEqual([]);
  commands.read(call("one", "deploy"));
  expect(blocking()).toEqual(["deploy"]);
  commands.read(result("deploy"));
  commands.read(result("Read the output"));
  expect(blocking()).toEqual(["build"]);
  commands.read(call("two", "Edit", "Edit"));
  expect(blocking()).toEqual(["build"]);
});
