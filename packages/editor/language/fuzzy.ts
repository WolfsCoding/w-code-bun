// A word starts at the first letter, after a separator and at each capital of camelCase.
function starts(word: string, at: number) {
  if (!at) return true;
  const before = word[at - 1];
  const here = word[at];
  return (
    /[^a-zA-Z0-9]/.test(before) ||
    (here !== here.toLowerCase() && before === before.toLowerCase()) ||
    (/\d/.test(here) && !/\d/.test(before))
  );
}

/**
 * Matches what was typed against a word, like the suggestion lists of other editors. The
 * typed letters must appear in order, each going on from the one before or beginning a
 * word of the name, so `rfs` finds `readFileSync`. Failing that, they may stand together
 * anywhere in it. A higher score is a better match. `marks` holds the matched offsets.
 */
export function fuzzy(typed: string, word: string): { score: number; marks: number[] } | undefined {
  if (!typed) return { score: 0, marks: [] };
  const want = typed.toLowerCase();
  const have = word.toLowerCase();
  if (have.startsWith(want))
    return {
      score:
        1000 + (word.startsWith(typed) ? 100 : 0) + (word.length === typed.length ? 50 : 0),
      marks: Array.from(want, (_, i) => i),
    };
  search: for (let first = 0; first < have.length; first++) {
    if (have[first] !== want[0] || !starts(word, first)) continue;
    const marks = [first];
    let score = 100 - first;
    for (let i = 1, at = first + 1; i < want.length; i++) {
      let next = have[at] === want[i] ? at : -1;
      for (let j = at; next < 0 && j < have.length; j++)
        if (have[j] === want[i] && starts(word, j)) next = j;
      if (next < 0) continue search;
      score += next === at ? 8 : 4;
      marks.push(next);
      at = next + 1;
    }
    return { score, marks };
  }
  const found = want.length > 1 ? have.indexOf(want) : -1;
  if (found >= 0)
    return { score: 50 - Math.min(found, 40), marks: Array.from(want, (_, i) => found + i) };
}
