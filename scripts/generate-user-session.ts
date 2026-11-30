import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";

const apiId = Number(process.env.TELEGRAM_USER_API_ID || "");
const apiHash = process.env.TELEGRAM_USER_API_HASH || "";
if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash) {
  throw new Error("Set TELEGRAM_USER_API_ID and TELEGRAM_USER_API_HASH before running this script.");
}

const rl = createInterface({ input, output });
const ask = async (label: string) => (await rl.question(label)).trim();
const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 5 });

try {
  await client.start({
    phoneNumber: () => ask("Uploader account phone number (international format): "),
    phoneCode: () => ask("Telegram login code: "),
    password: () => ask("Two-step verification password (if enabled): "),
    onError: error => console.error("Telegram login error:", error instanceof Error ? error.message : String(error)),
  });
  const me = await client.getMe();
  const session = client.session.save();
  console.log("\nAuthorized uploader account:", (me as any)?.username ? "@" + (me as any).username : String((me as any)?.id || "verified"));
  console.log("\nCOPY THIS SESSION DIRECTLY INTO HEROKU CONFIG VAR TELEGRAM_USER_SESSION. DO NOT SHARE IT OR COMMIT IT.\n");
  console.log(session);
} finally {
  await client.disconnect().catch(() => undefined);
  rl.close();
}
