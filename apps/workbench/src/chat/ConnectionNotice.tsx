import { WifiOff } from "@w-code/icons";
import { retryNow, useOutage } from "../app/connection";
import { Banner } from "./Banner";

/** Failed attempts after which the host counts as offline. The page has then waited 15 seconds. */
const GIVEN_UP = 4;

/** Says that the host does not answer. `name` is the computer, when it is another one. */
export function ConnectionNotice({ name = "W Code" }: { name?: string }) {
  const outage = useOutage();
  if (!outage) return null;
  const offline = outage.tries >= GIVEN_UP;
  return (
    <Banner
      tone={offline ? "error" : "warning"}
      className="chat-connection"
      icon={<WifiOff />}
      title={offline ? `${name} is offline` : `${name} is reconnecting`}
      detail={
        offline
          ? "It may be closed, or this device has no network."
          : "This page catches up once it is back."
      }
    >
      <button onClick={retryNow}>{offline ? "Reconnect" : "Retry now"}</button>
    </Banner>
  );
}
