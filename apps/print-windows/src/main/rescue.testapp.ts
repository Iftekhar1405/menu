import { startRescue } from "./rescue";

/** An app that closes to be updated. */
const [exe, args] = process.argv.slice(2);
void startRescue(exe!, args!, 1).then(() => process.exit());
