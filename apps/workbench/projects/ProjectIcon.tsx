import { createElement, useCallback, useSyncExternalStore } from "react";
import type { Project } from "../../../packages/protocol";
import { call } from "../app/api";
import { glyph } from "./glyphs";
import { tileText } from "./model";
import "./projects.css";

// Images the host has read, by project and path. Null is a project or path without one.
const images = new Map<string, string | null>();
const loading = new Set<string>();
const listeners = new Set<() => void>();
const imageKey = (id: string, path?: string) => JSON.stringify([id, path ?? null]);
function load(id: string, path?: string) {
  const key = imageKey(id, path);
  if (images.has(key) || loading.has(key)) return;
  loading.add(key);
  // An undefined argument would arrive as null.
  (path === undefined ? call("projectImage", id) : call("projectImage", id, path))
    .catch(() => null)
    .then((url) => {
      loading.delete(key);
      images.set(key, url);
      for (const notify of listeners) notify();
    });
}

/**
 * An image in a project folder as a data URL: the file at `path`, or without one the favicon
 * the host finds. Null until it has loaded, and when there is none.
 */
export function useProjectImage(id: string, path?: string, wanted = true) {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (wanted) load(id, path);
      listeners.add(notify);
      return () => void listeners.delete(notify);
    },
    [id, path, wanted],
  );
  return useSyncExternalStore(subscribe, () => (wanted ? images.get(imageKey(id, path)) : null) ?? null);
}

type Shown = Pick<Project, "id" | "name" | "icon">;
/** A project's icon: the one picked for it, the favicon in its folder, or its letters. */
export function ProjectIcon({ project, className = "" }: { project: Shown; className?: string }) {
  const { icon } = project;
  const picked = icon && icon.kind !== "file" ? icon : undefined;
  const image = useProjectImage(project.id, icon?.kind === "file" ? icon.path : undefined, !picked);
  const kind = picked?.kind ?? (image ? "image" : undefined);
  return (
    <span
      aria-hidden
      className={"tb-tile pj-icon " + className}
      data-kind={kind}
      data-color={picked && "color" in picked ? picked.color : undefined}
    >
      {picked?.kind === "glyph" ? (
        createElement(glyph(picked.name))
      ) : picked?.kind === "emoji" ? (
        picked.emoji
      ) : picked?.kind === "monogram" ? (
        picked.text
      ) : image ? (
        <img
          alt=""
          draggable={false}
          src={image}
          onError={() => {
            images.set(imageKey(project.id, icon?.kind === "file" ? icon.path : undefined), null);
            for (const notify of listeners) notify();
          }}
        />
      ) : (
        tileText(project.name)
      )}
    </span>
  );
}
