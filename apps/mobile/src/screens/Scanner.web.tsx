import { Label } from "../ui/kit";

export const Scanner = (_: { onCode: (text: string) => void }) => (
  <Label>Only a phone scans codes. Type it instead.</Label>
);
