// Standalone worker, loaded as text. Only offsets cross the worker boundary,
// even for overlapping captures such as (?=(.*)).
function spansLines(query) {
  for (let i = 0; i < query.length; i++) {
    if (query[i] === "\n") return true;
    if (query[i] === "\\" && "nrW".includes(query[++i])) return true;
  }
  return false;
}

self.onmessage = ({ data: { text, query, whole, matchCase, start } }) => {
  try {
    let pattern = new RegExp(query, matchCase ? "dgmu" : "dgimu");
    if (whole) {
      const word = "[\\p{L}\\p{M}\\p{N}_]";
      pattern = new RegExp("(?<!" + word + ")(?:" + query + ")(?!" + word + ")", pattern.flags);
    }

    const matches = [];
    let ranges = 0;
    // W Code runs ordinary patterns on each line separately, including blank
    // lines. Only explicit multiline patterns see the normalized newlines.
    const multiline = spansLines(query);
    for (let at = 0; at <= text.length;) {
      const newline = multiline ? -1 : text.indexOf("\n", at);
      const segment = text.slice(at, newline < 0 ? text.length : newline);
      const offset = start + at;
      const absolute = (range) => range && [range[0] + offset, range[1] + offset];
      // matchAll advances a Unicode code point after a zero-width result.
      for (const match of segment.matchAll(pattern)) {
        ranges += match.length;
        if (ranges > 100000) {
          self.postMessage({ matches: [], error: "Too many matches or captures. Narrow the search." });
          return;
        }
        const captures = match.indices.map(absolute);
        const groups = match.indices.groups;
        if (groups) for (const name of Object.keys(groups)) groups[name] = absolute(groups[name]);
        matches.push({ start: captures[0][0], end: captures[0][1], captures, groups });
      }
      if (newline < 0) break;
      at = newline + 1;
    }
    self.postMessage({ matches });
  } catch {
    self.postMessage({ matches: [], error: "Invalid regular expression" });
  }
};
