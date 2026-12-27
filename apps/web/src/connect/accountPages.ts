import { Server, Smartphone, type Icon } from "@w-code/icons";
import type { ProfilePage } from "@w-code/connect/types";

// Shared by links in the W Connect panel and Clerk's isolated profile navigation.
export const accountPages = [
  { label: "Mobile clients", url: "mobile-clients", Icon: Smartphone },
  { label: "W Connect", url: "w-connect", Icon: Server },
] as const satisfies readonly { label: string; url: ProfilePage; Icon: Icon }[];
export type AccountPage = ProfilePage;
