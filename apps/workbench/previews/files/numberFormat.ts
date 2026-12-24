const day = 86_400_000;

function formatDate(serial: number, code: string, from1904: boolean) {
  // Excel counts a 29 February 1900 that never was, so its first two months are off by a day.
  const days = from1904 ? serial + 1462 : serial < 60 ? serial + 1 : serial;
  const date = new Date(Math.round(((days - 25569) * day) / 10) * 10);
  if (isNaN(date.getTime())) return String(serial);
  const name = (options: Intl.DateTimeFormatOptions) =>
    date.toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
  const two = (number: number) => String(number).padStart(2, "0");
  const half = /am\/pm|a\/p/i.test(code);
  const hours = half ? date.getUTCHours() % 12 || 12 : date.getUTCHours();
  let minutes = false;
  return code.replace(
    /"([^"]*)"|\\(.)|\[(h+|m+|s+)\]|\[[^\]]*\]|date|am\/pm|a\/p|y+|m+|d+|h+|s+(?:\.(0+))?|_.|\*./gi,
    (part, quoted, escaped, elapsed, fraction, at: number) => {
      if (quoted !== undefined) return quoted;
      if (escaped !== undefined) return escaped;
      const first = part[0].toLowerCase();
      const long = part.length;
      if (elapsed) {
        minutes = first !== "s";
        const unit = { h: 24, m: 1440, s: 86400 }[elapsed[0].toLowerCase() as "h" | "m" | "s"];
        return String(Math.floor(serial * unit + 1e-6));
      }
      if (part === "date") return name({ dateStyle: "short" });
      if (first === "a") return date.getUTCHours() < 12 ? "AM" : "PM";
      if (first === "y")
        return long > 2 ? String(date.getUTCFullYear()) : two(date.getUTCFullYear() % 100);
      if (first === "d")
        return long > 2
          ? name({ weekday: long > 3 ? "long" : "short" })
          : long > 1
            ? two(date.getUTCDate())
            : String(date.getUTCDate());
      if (first === "h") {
        minutes = true;
        return long > 1 ? two(hours) : String(hours);
      }
      if (first === "s") {
        const seconds = two(date.getUTCSeconds());
        const rest = String(date.getUTCMilliseconds()).padStart(3, "0");
        return fraction ? `${seconds}.${rest.slice(0, fraction.length)}` : seconds;
      }
      if (first === "m") {
        // The same letter means minutes after hours or before seconds.
        if (minutes || /^[^a-z]*s/i.test(code.slice(at + long))) {
          minutes = false;
          return long > 1 ? two(date.getUTCMinutes()) : String(date.getUTCMinutes());
        }
        if (long > 2) return name({ month: long > 3 ? "long" : "short" });
        return long > 1 ? two(date.getUTCMonth() + 1) : String(date.getUTCMonth() + 1);
      }
      return "";
    },
  );
}

/** A number the way a spreadsheet shows it, for the formats people use most. */
export function formatNumber(value: number, code = "General", from1904 = false): string {
  // Fifteen digits are all that spreadsheets keep. The rest is rounding.
  const plain = () => String(Number(value.toPrecision(15)));
  if (!Number.isFinite(value)) return String(value);
  const sections = code.match(/(?:"[^"]*"|\\.|[^;"\\])+/g) ?? [code];
  const section =
    value < 0 && sections[1] ? sections[1] : value === 0 && sections[2] ? sections[2] : sections[0];
  const letters = section.replace(/"[^"]*"|\\.|\[[^\]hms]*\]|_.|\*./gi, "");
  if (/general|@/i.test(letters)) return plain();
  if (/[dmyhs]/i.test(letters)) return formatDate(value, section, from1904);
  const digits = /[#0?][#0?,]*(?:\.[#0?]*)?(E[+-]0+)?/i.exec(letters);
  if (letters.includes("/")) return plain();
  const amount = Math.abs(value) * (letters.includes("%") ? 100 : 1);
  const [whole = "", decimals = ""] = digits?.[0].split(".") ?? [];
  const number = !digits
    ? ""
    : digits[1]
      ? amount
          .toExponential(Math.min(20, decimals.replace(/E.*/i, "").length))
          .replace(/e([+-])(\d)$/, "E$10$2")
          .replace("e", "E")
      : amount.toLocaleString(undefined, {
          useGrouping: whole.includes(","),
          minimumIntegerDigits: Math.min(20, Math.max(1, (whole.match(/0/g) ?? []).length)),
          minimumFractionDigits: Math.min(20, (decimals.match(/0/g) ?? []).length),
          maximumFractionDigits: Math.min(20, decimals.length),
        });
  const sign = value < 0 && section === sections[0] ? "-" : "";
  let placed = false;
  const shown = section.replace(
    /"([^"]*)"|\\(.)|\[\$([^\]-]*)[^\]]*\]|\[[^\]]*\]|_.|\*.|[#0?][#0?,.]*(?:E[+-]0+)?/gi,
    (_, quoted, escaped, currency) => {
      const text = quoted ?? escaped ?? currency;
      if (text !== undefined) return text;
      if (placed || !/^[#0?]/.test(_)) return "";
      placed = true;
      return number;
    },
  );
  return sign + shown.trim();
}
