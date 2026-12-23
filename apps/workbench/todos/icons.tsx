import {
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CircleHelp,
  CirclePause,
  CircleStop,
  Eye,
  LoaderCircle,
  ShieldAlert,
} from "lucide-react";

export const statusIcons = {
  doing: CircleDot,
  open: Circle,
  blocked: CirclePause,
  review: Eye,
  done: CircleCheck,
};
export const agentIcons = {
  approval: ShieldAlert,
  input: CircleHelp,
  working: LoaderCircle,
  finished: CircleCheck,
  failed: CircleAlert,
  idle: CircleStop,
};
