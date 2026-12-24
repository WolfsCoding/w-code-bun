import { Updater } from "electrobun/main/updater";
import { readPolicy } from "../../packages/policy/read";

/** The policy of this computer. Only a development build takes another file, to try one out. */
export async function desktopPolicy() {
  const file = process.env.WCB_DEV_POLICY;
  if (!file) return readPolicy();
  const { channel } = await Updater.getLocalInfo();
  return channel === "dev" ? readPolicy({ file }) : readPolicy();
}
