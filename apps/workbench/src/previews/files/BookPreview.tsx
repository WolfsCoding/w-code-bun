import { ChevronLeft, ChevronRight } from "@w-code/icons";
import { useEffect, useRef, useState } from "react";
import { Select } from "../../ui/Select";
import { readChapter, type Book } from "./epub";
import { decoded, resolvePath, type Package } from "./package";

export function BookPreview({ file, book }: { file: Package; book: Book }) {
  const [chapter, go] = useState(0);
  const [error, fail] = useState("");
  const page = useRef<HTMLElement>(null);
  const { chapters } = book;
  const { path } = chapters[Math.min(chapter, chapters.length - 1)];
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    const address = (blob: Blob) => {
      const url = URL.createObjectURL(blob);
      made.push(url);
      return url;
    };
    readChapter(file, path, address).then(
      (content) => {
        if (!alive) return made.forEach(URL.revokeObjectURL);
        fail("");
        page.current!.replaceChildren(content);
        page.current!.parentElement!.scrollTop = 0;
      },
      (error) => alive && fail(error.message),
    );
    return () => {
      alive = false;
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [file, path]);
  function follow(e: React.MouseEvent) {
    const href = (e.target as Element).closest("a")?.getAttribute("href");
    if (!href || /^(https?|mailto):/i.test(href)) return;
    e.preventDefault();
    const [name] = href.split("#");
    const target = name ? resolvePath(path, decoded(name)) : path;
    const next = chapters.findIndex((item) => item.path === target);
    if (next >= 0) go(next);
  }
  return (
    <>
      <div className="preview-scroll" tabIndex={0} role="region" aria-label="Book preview">
        {error && <div className="welcome">{error}</div>}
        <article className="preview-markdown" ref={page} hidden={!!error} onClick={follow} />
      </div>
      <footer className="row preview-bar">
        <span className="fill clip">{book.title}</span>
        <button
          data-tip
          aria-label="Previous chapter"
          disabled={!chapter}
          onClick={() => go(chapter - 1)}
        >
          <ChevronLeft />
        </button>
        <Select
          label="Chapter"
          value={String(chapter)}
          options={chapters.map(({ title }, i) => [String(i), title] as const)}
          onChange={(value) => go(Number(value))}
        />
        <button
          data-tip
          aria-label="Next chapter"
          disabled={chapter >= chapters.length - 1}
          onClick={() => go(chapter + 1)}
        >
          <ChevronRight />
        </button>
      </footer>
    </>
  );
}
