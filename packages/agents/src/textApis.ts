// Adapted from T3 Code's apps/server/src/textGeneration/textGeneratorDrivers.ts.
import { modelPattern } from "@w-code/preferences";
import { limit, readFields, ROLE, schemaOf, TextError, type TextRequest } from "./textGeneration";

export type TextApiKind = "openai" | "anthropic";
/** A model API and its key. `label` names it in errors. */
export type TextApiAccess = { kind: TextApiKind; label: string; url: string; key: string };

const LARGEST = 8 * 1024 * 1024;
const MODEL_PAGES = 10;

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => (value && typeof value === "object" ? (value as Fields) : {});
const list = (value: unknown) => (Array.isArray(value) ? value.map(fields) : []);

function refusal({ label, key }: TextApiAccess, status: number, body: unknown) {
  const reason =
    status === 401 || status === 403
      ? "rejected the API key"
      : status === 404
        ? "does not have that model or address"
        : status === 429
          ? "allows no more requests right now"
          : "answered with HTTP " + status;
  const { message } = fields(fields(body).error);
  const detail = typeof message === "string" ? message.trim() : "";
  return `${label} ${reason}${detail ? ": " + limit(key ? detail.replaceAll(key, "…") : detail) : "."}`;
}

async function ask(
  api: TextApiAccess,
  path: string,
  { signal, timeout, body }: { signal: AbortSignal; timeout: number; body?: object },
) {
  const { kind, label, key } = api;
  const url = new URL(api.url);
  const [folder, query = ""] = path.split("?");
  url.pathname = url.pathname.replace(/\/+$/, "") + folder;
  url.search = query;
  url.hash = "";
  const late = AbortSignal.timeout(timeout);
  try {
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        accept: "application/json",
        ...(body && { "content-type": "application/json" }),
        ...(kind === "anthropic"
          ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
          : key && { authorization: "Bearer " + key }),
      },
      body: body && JSON.stringify(body),
      // A redirect could carry the key to another server.
      redirect: "error",
      signal: AbortSignal.any([signal, late]),
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > LARGEST) throw new TextError(label + " sent more than 8 MB.");
      chunks.push(chunk);
    }
    let answer: unknown;
    try {
      answer = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      if (response.ok) throw new TextError(label + " did not answer with JSON.");
    }
    if (!response.ok) throw new TextError(refusal(api, response.status, answer));
    return fields(answer);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof TextError) throw error;
    if (late.aborted) throw new TextError(label + " took too long to answer.");
    throw new TextError(`${label} could not be reached. Check the address and your connection.`);
  }
}

/** Sends one message and returns the text of the answer. */
export async function completeWithApi(
  api: TextApiAccess,
  model: string,
  prompt: string,
  when: { signal: AbortSignal; timeout: number },
) {
  if (!modelPattern.test(model)) throw new TextError("Unsafe model ID: " + model);
  const messages = [{ role: "user", content: prompt }];
  let text = "";
  let cut = false;
  if (api.kind === "anthropic") {
    const answer = await ask(api, "/messages", {
      ...when,
      body: { model, max_tokens: 8192, messages },
    });
    cut = answer.stop_reason === "max_tokens";
    for (const block of list(answer.content))
      if (block.type === "text" && typeof block.text === "string") text += block.text;
  } else {
    const answer = await ask(api, "/chat/completions", { ...when, body: { model, messages } });
    const [choice] = list(answer.choices);
    cut = choice?.finish_reason === "length";
    const { content } = fields(choice?.message);
    if (typeof content === "string") text = content;
  }
  if (cut) throw new TextError(api.label + " reached its output limit.");
  if (!text.trim()) throw new TextError(api.label + " gave no text.");
  return text.trim();
}

/** Asks a model API once for a few short text fields. */
export async function generateWithApi<Key extends string>(
  api: TextApiAccess,
  model: string,
  { prompt, keys, schemas, ...when }: Omit<TextRequest<Key>, "provider" | "model" | "spent">,
) {
  const form = "Answer with one JSON object that follows this schema: " + schemaOf(keys, schemas);
  const text = await completeWithApi(api, model, [ROLE, form, prompt].join("\n\n"), when);
  const found = readFields(text, keys, schemas);
  if (!found) throw new TextError(api.label + " gave no usable answer.");
  return found;
}

/** The IDs of the models an API offers, in order. */
export async function listApiModels(api: TextApiAccess, signal: AbortSignal) {
  const found = new Set<string>();
  let after = "";
  for (let page = 0; page < MODEL_PAGES; page++) {
    const path =
      api.kind === "anthropic"
        ? "/models?limit=1000" + (after && "&after_id=" + encodeURIComponent(after))
        : "/models";
    const { data, has_more, last_id } = await ask(api, path, { signal, timeout: 25_000 });
    for (const { id } of list(data)) if (typeof id === "string" && modelPattern.test(id)) found.add(id);
    if (has_more !== true || typeof last_id !== "string" || last_id === after) break;
    after = last_id;
  }
  return [...found].sort();
}
