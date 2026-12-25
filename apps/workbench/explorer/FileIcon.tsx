import { fileIcon, iconFilter, iconUrl } from "./icons";

export function FileIcon({ path }: { path: string }) {
  const icon = fileIcon(path);
  return (
    <img
      src={iconUrl(icon)}
      alt=""
      width="16"
      height="16"
      style={{ flexShrink: 0, filter: iconFilter(icon) }}
    />
  );
}
