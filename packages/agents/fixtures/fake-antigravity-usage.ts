const problems: Record<string, string> = {
  "signed-out": "Error: please sign in first",
  outdated: 'error: unexpected argument "usage"',
  broken: "Something else went wrong",
};
/** What `agy usage --json` prints for a made-up account, or why it prints nothing. */
export function fakeAntigravityUsage(mode: string): never {
  if (problems[mode]) {
    console.error(problems[mode]);
    process.exit(1);
  }
  const unused = "1970-01-01T00:00:00Z";
  const groups = [
    {
      name: "Gemini Models",
      buckets: [
        {
          id: "gemini-5h",
          window: "5h",
          remaining_fraction: 0.75,
          reset_time: new Date(1_900_000_000_000).toISOString(),
        },
        { id: "gemini-weekly", window: "weekly", remaining_fraction: 1, reset_time: unused },
      ],
    },
    {
      name: "Claude and GPT Models",
      buckets: [
        { id: "3p-5h", window: "5h", remaining_fraction: 0.395, reset_time: unused },
        { id: "3p-other", window: "weekly" },
      ],
    },
  ];
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups } } }));
  process.exit(0);
}
