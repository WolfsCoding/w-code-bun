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
} from "@w-code/icons";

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
