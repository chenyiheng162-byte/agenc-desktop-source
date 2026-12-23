/** The start file of the program in tests: the command line as it is, with the local chain and the stand-in behind it. */
import { readFileSync } from "node:fs";
import { openService, type OpenWallet, type ServiceCommand } from "../background/wallet.js";
import { runCommand } from "../cli.js";
import { withStandIn } from "./stand-in.js";

const { command, standIn } = JSON.parse(readFileSync(process.env.AGENC_TEST_SETTING!, "utf8")) as { command: ServiceCommand; standIn: string };
const open: OpenWallet = start => withStandIn(openService(command), standIn)(start);
runCommand({ network: "sandbox", open, enroll: true, cards: true });
