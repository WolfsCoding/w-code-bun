import { presets, searchEngines, sizeKey } from "../../../packages/browser/types";
import type { Section } from "../settings/catalog";

export const browserSettings: Section = {
  title: "Built-in browser",
  fields: [
    {
      kind: "choice",
      id: "browserSearch",
      title: "Search engine",
      description: "Used for words in the address bar that are not an address.",
      terms: "web url",
      options: {
        ...Object.fromEntries(Object.entries(searchEngines).map(([id, { name }]) => [id, name])),
        custom: "Custom",
      },
    },
    {
      kind: "text",
      id: "browserSearchUrl",
      title: "Search address",
      description: "The address of a search page, with %s where the words go.",
      placeholder: "https://example.com/?q=%s",
      when: ({ preferences }) => preferences.browserSearch === "custom",
    },
    {
      kind: "choice",
      id: "browserSize",
      title: "Page size",
      description: "The size of pages in new tabs.",
      terms: "viewport phone tablet",
      options: {
        fill: "Fit the panel",
        ...Object.fromEntries(Object.entries(presets).map(([name, size]) => [sizeKey(size), name])),
      },
    },
    {
      kind: "slider",
      id: "browserZoom",
      title: "Page zoom",
      description: "The zoom of new tabs.",
      step: 10,
      unit: "%",
    },
    {
      kind: "choice",
      id: "browserScheme",
      title: "Page appearance",
      description: "Whether pages in new tabs are told to be light or dark.",
      terms: "color scheme theme",
      options: { system: "System", light: "Light", dark: "Dark" },
    },
  ],
};
