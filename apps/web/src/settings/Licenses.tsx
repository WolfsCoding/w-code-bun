import { useState } from "react";
import { ChevronRight, ExternalLink, Search } from "@w-code/icons";
import { t } from "../i18n";
import { SearchField } from "../ui/TextField";
import { Group } from "./Controls";
import codeOss from "../../../../licenses/code-oss.txt" with { type: "text" };
import codemirror from "../../../../licenses/codemirror.txt" with { type: "text" };
import dompurify from "../../../../licenses/dompurify.txt" with { type: "text" };
import heicTo from "../../../../licenses/heic-to.txt" with { type: "text" };
import vscicons from "../../../../licenses/vscicons.txt" with { type: "text" };
import inter from "../../../../licenses/inter.txt" with { type: "text" };
import diff from "../../../../licenses/diff.txt" with { type: "text" };
import katex from "../../../../licenses/katex.txt" with { type: "text" };
import lezer from "../../../../licenses/lezer.txt" with { type: "text" };
import lunicons from "../../../../licenses/lunicons.txt" with { type: "text" };
import mdastUtilFromMarkdown from "../../../../licenses/mdast-util-from-markdown.txt" with { type: "text" };
import mobile from "../../../../licenses/mobile.txt" with { type: "text" };
import pele from "../../../../licenses/pele.txt" with { type: "text" };
import remark from "../../../../licenses/remark.txt" with { type: "text" };
import schemastore from "../../../../licenses/schemastore.txt" with { type: "text" };
import scrcpy from "../../../../licenses/scrcpy.txt" with { type: "text" };
import t3code from "../../../../licenses/t3code.txt" with { type: "text" };
import uqr from "../../../../licenses/uqr.txt" with { type: "text" };
import xterm from "../../../../licenses/xterm.txt" with { type: "text" };
import xtermFit from "../../../../licenses/xterm-fit.txt" with { type: "text" };
import xtermSerialize from "../../../../licenses/xterm-serialize.txt" with { type: "text" };

const notices = [
  { name: "Code - OSS", license: "MIT", source: "https://github.com/microsoft/vscode", text: codeOss },
  { name: "CodeMirror", license: "MIT", source: "https://github.com/codemirror/dev", text: codemirror },
  {
    name: "DOMPurify",
    license: "Apache-2.0",
    source: "https://github.com/cure53/DOMPurify",
    text: dompurify,
  },
  { name: "heic-to", license: "LGPL-3.0", source: "https://github.com/hoppergee/heic-to", text: heicTo },
  {
    name: "Icons - Maintained",
    license: "MIT",
    source: "https://github.com/yusifaliyevpro/vscode-icons",
    text: vscicons,
  },
  { name: "Inter", license: "OFL-1.1", source: "https://github.com/rsms/inter", text: inter },
  { name: "jsdiff", license: "BSD-3-Clause", source: "https://github.com/kpdecker/jsdiff", text: diff },
  { name: "KaTeX", license: "MIT", source: "https://github.com/KaTeX/KaTeX", text: katex },
  { name: "Lezer", license: "MIT", source: "https://github.com/lezer-parser/lezer", text: lezer },
  { name: "LunIcons", license: "LunIcons", source: "https://lunicons.app", text: lunicons },
  {
    name: "mdast-util-from-markdown",
    license: "MIT",
    source: "https://github.com/syntax-tree/mdast-util-from-markdown",
    text: mdastUtilFromMarkdown,
  },
  { name: "Mobile dependencies", license: "MIT", source: "https://github.com/expo/expo", text: mobile },
  { name: "Pele", license: "MIT", source: "https://www.npmjs.com/package/pele", text: pele },
  { name: "Remark", license: "MIT", source: "https://github.com/remarkjs/remark", text: remark },
  {
    name: "SchemaStore",
    license: "Apache-2.0",
    source: "https://github.com/SchemaStore/schemastore",
    text: schemastore,
  },
  {
    name: "scrcpy",
    license: "Apache-2.0",
    source: "https://github.com/Genymobile/scrcpy",
    text: scrcpy,
  },
  { name: "T3 Code", license: "MIT", source: "https://github.com/pingdotgg/t3code", text: t3code },
  { name: "uqr", license: "MIT", source: "https://github.com/unjs/uqr", text: uqr },
  { name: "xterm.js", license: "MIT", source: "https://github.com/xtermjs/xterm.js", text: xterm },
  {
    name: "xterm.js fit addon",
    license: "MIT",
    source: "https://github.com/xtermjs/xterm.js",
    text: xtermFit,
  },
  {
    name: "xterm.js serialize addon",
    license: "MIT",
    source: "https://github.com/xtermjs/xterm.js",
    text: xtermSerialize,
  },
];

export function Licenses() {
  const [query, search] = useState("");
  const [open, show] = useState(false);
  const term = query.trim().toLowerCase();
  const found = notices.filter(({ name, license, source }) =>
    [name, license, source].join(" ").toLowerCase().includes(term),
  );
  const label = t("Search open-source licenses");
  return (
    <Group
      title={t("Open source licenses")}
      action={
        <>
          <p>
            {found.length === notices.length
              ? t("{count} notices", { count: notices.length })
              : t("{count} of {total}", { count: found.length, total: notices.length })}
          </p>
          {open ? (
            <SearchField
              size="sm"
              autoFocus
              aria-label={label}
              placeholder={t("Search licenses")}
              value={query}
              onChange={(e) => search(e.target.value)}
              onBlur={() => !query && show(false)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                search("");
                show(false);
              }}
            />
          ) : (
            <button data-tip={t("Search licenses")} aria-label={label} onClick={() => show(true)}>
              <Search />
            </button>
          )}
        </>
      }
    >
      {found.map(({ name, license, source, text }) => (
        <article className="pref-licenses" key={name}>
          <details>
            <summary>
              <ChevronRight />
              <span className="clip">{name}</span>
              <small>{license}</small>
            </summary>
            <pre>{text}</pre>
          </details>
          <a
            aria-label={t("View project source for {name}", { name })}
            data-tip={t("Project source")}
            href={source}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink />
          </a>
        </article>
      ))}
      {!found.length && <p className="pref-empty">{t("No matching licenses.")}</p>}
    </Group>
  );
}
