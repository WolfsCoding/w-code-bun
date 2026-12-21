// Standalone worker, loaded as text. Only offsets cross the worker boundary,
// even for overlapping captures such as (?=(.*)).
self.onmessage = ({ data: { text, query, whole, matchCase } }) => {
  try {
    let pattern = new RegExp(query, matchCase ? "dgmu" : "dgimu");
    if (whole) {
      const word = "[\\p{L}\\p{M}\\p{N}_]";
      pattern = new RegExp("(?<!" + word + ")(?:" + query + ")(?!" + word + ")", pattern.flags);
    }

    const matches = [];
    let ranges = 0;
    // matchAll advances by a Unicode code point after a zero-width result.
    for (const match of text.matchAll(pattern)) {
      ranges += match.length;
      if (ranges > 100000) {
        self.postMessage({ matches: [], error: "Too many matches or captures. Narrow the search." });
        return;
      }
      const [start, end] = match.indices[0];
      matches.push({ start, end, captures: match.indices, groups: match.indices.groups });
    }
    self.postMessage({ matches });
  } catch {
    self.postMessage({ matches: [], error: "Invalid regular expression" });
  }
};
