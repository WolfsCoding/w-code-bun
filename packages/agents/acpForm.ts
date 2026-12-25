import type { AgentQuestion } from "./requests";

type Json = Record<string, unknown>;
type Value = string | number | boolean | string[];
type Option = { label: string; description?: string; value: string };
type Field = {
  id: string;
  kind: "text" | "number" | "integer" | "boolean" | "choice" | "choices";
  title?: string;
  description?: string;
  options: Option[];
  required: boolean;
  /** The text field that takes an answer which is none of the options. */
  other?: string;
};
export type AcpForm = {
  /** Empty when the agent only wants a yes to its message. */
  questions: AgentQuestion[];
  /** What to send back, or nothing when an answer does not fit its field. */
  content: (answers: Record<string, string>) => Record<string, Value> | undefined;
};

const isRecord = (value: unknown): value is Json =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

const notes: Partial<Record<Field["kind"], string>> = { number: "a number", integer: "a whole number" };

/** Reads `enum` lists and lists of titled constants. Nothing when one entry cannot be shown. */
function readOptions(entries: unknown): Option[] | undefined {
  if (!Array.isArray(entries) || !entries.length) return;
  const options = entries.map((entry: unknown): Option | undefined => {
    const titled = isRecord(entry) ? entry : { const: entry };
    if (typeof titled.const !== "string") return;
    const description = text(titled.description);
    return {
      label: text(titled.title) ?? text(titled.const) ?? JSON.stringify(titled.const),
      ...(description && { description }),
      value: titled.const,
    };
  });
  if (!options.every((option) => option !== undefined)) return;
  // The answer comes back as the label, so two options never share one.
  const taken = (label: string) => options.filter((option) => option.label === label).length > 1;
  const named = options.map((option) =>
    taken(option.label) ? { ...option, label: `${option.label} (${option.value})` } : option,
  );
  return new Set(named.map(({ label }) => label)).size === named.length ? named : undefined;
}
function readField(id: string, property: Json, required: boolean): Field | undefined {
  const field = {
    ...{ id, required, options: [] },
    title: text(property.title),
    description: text(property.description),
  };
  if (property.type === "string") {
    const entries = property.enum ?? property.oneOf;
    if (entries == null) return { ...field, kind: "text" };
    const options = readOptions(entries);
    return options && { ...field, kind: "choice", options };
  }
  if (property.type === "array") {
    const items = isRecord(property.items) ? property.items : {};
    const options = readOptions(items.enum ?? items.anyOf ?? items.oneOf);
    return options && { ...field, kind: "choices", options };
  }
  if (property.type === "boolean") {
    const options = [
      { label: "Yes", value: "true" },
      { label: "No", value: "false" },
    ];
    return { ...field, kind: "boolean", options };
  }
  if (property.type === "number" || property.type === "integer")
    return { ...field, kind: property.type };
}

/** Splits "A, B, own words" into the options at its start and the rest. */
function split(answer: string, options: Option[]) {
  const values: string[] = [];
  let rest = answer;
  const longest = options.toSorted((a, b) => b.label.length - a.label.length);
  while (rest) {
    const next = longest.find(
      ({ label, value }) => !values.includes(value) && (rest === label || rest.startsWith(label + ", ")),
    );
    if (!next) break;
    values.push(next.value);
    rest = rest.slice(next.label.length + 2);
  }
  return { values, rest };
}

/**
 * The questions of an elicitation, or nothing when a part of the form cannot be asked. Agents add a
 * text field to a choice for answers that are none of its options, which becomes one question here.
 */
export function readForm(schema: unknown, message: unknown): AcpForm | undefined {
  const { properties, required } = isRecord(schema) ? schema : {};
  const needed = Array.isArray(required) ? required : [];
  let entries = Object.entries(isRecord(properties) ? properties : {});
  // Some agents number their fields and send them in the order of the alphabet.
  if (entries.every(([id]) => /^q\d+/.test(id)))
    entries = entries.toSorted(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  const all = entries.map(([id, property]) =>
    isRecord(property) ? readField(id, property, needed.includes(id)) : undefined,
  );
  if (!all.every((field) => field !== undefined)) return;
  const others = new Set<string>();
  for (const field of all) {
    if (!field.kind.startsWith("choice") || field.required) continue;
    const names = ["__other", "_other", "_custom"].map((end) => field.id + end);
    field.other = all.find(
      ({ id, kind, required }) => names.includes(id) && kind === "text" && !required,
    )?.id;
    if (field.other) others.add(field.other);
  }
  const fields = all.filter(({ id }) => !others.has(id));
  const intro = text(message);
  const asked = new Set<string>();
  const questions = fields.map((field, index): AgentQuestion => {
    const { title, description, kind, options } = field;
    const said = description ?? title ?? (intro && !index ? undefined : field.id);
    const own = said && notes[kind] ? `${said} (${notes[kind]})` : said;
    // The message is said once, unless a field repeats it.
    let question = [!index && intro !== said && intro, own].filter(Boolean).join("\n\n");
    // Answers come back by the text of their question.
    while (asked.has(question)) question += ` (${field.id})`;
    asked.add(question);
    const multiple = kind === "choices";
    return {
      ...(description && title && { header: title }),
      question,
      ...(options.length && {
        options: options.map(({ label, description }) => ({
          label,
          ...(description && { description }),
        })),
      }),
      ...(multiple && { multiSelect: true }),
      ...(!field.required && { optional: true }),
      ...(options.length && !field.other && { closed: true }),
    };
  });
  return {
    questions,
    content(answers) {
      const content: Record<string, Value> = {};
      for (const [index, { id, kind, options, required, other }] of fields.entries()) {
        const answer = answers[questions[index].question]?.trim() ?? "";
        if (!answer) {
          if (required) return;
          continue;
        }
        if (kind === "text") content[id] = answer;
        else if (kind === "number" || kind === "integer") {
          const number = Number(answer);
          if (!Number.isFinite(number) || (kind === "integer" && !Number.isInteger(number))) return;
          content[id] = number;
        } else {
          const { values, rest } = split(answer, options);
          if (kind === "choices") {
            if (values.length) content[id] = values;
            if (rest && other) content[other] = rest;
            else if (rest) return;
          } else if (values.length === 1 && !rest)
            content[id] = kind === "boolean" ? values[0] === "true" : values[0];
          else if (other) content[other] = answer;
          else return;
        }
      }
      return content;
    },
  };
}
