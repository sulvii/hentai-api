import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";

let clientPromise: Promise<TelegramClient> | undefined;

function getConfig() {
  const apiId = Number(process.env.TELEGRAM_USER_API_ID || process.env.API_ID || "");
  const apiHash = process.env.TELEGRAM_USER_API_HASH || process.env.API_HASH || "";
  const session = process.env.TELEGRAM_USER_SESSION || "";
  if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash || !session) {
    throw new Error("Large-file user-session upload is not configured. Set TELEGRAM_USER_API_ID, TELEGRAM_USER_API_HASH and TELEGRAM_USER_SESSION in Heroku Config Vars.");
  }
  return { apiId, apiHash, session };
}

/** Reuse one authorized MTProto connection for all large uploads in this dyno. */
export async function getUserUploader(): Promise<TelegramClient> {
  if (!clientPromise) {
    clientPromise = (async () => {
      const { apiId, apiHash, session } = getConfig();
      const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
        connectionRetries: 5,
        autoReconnect: true,
      });
      await client.connect();
      if (!(await client.checkAuthorization())) {
        await client.disconnect().catch(() => undefined);
        throw new Error("The Telegram user session is not authorized. Generate a fresh session for the separate upload account.");
      }
      const me = await client.getMe();
      console.log("[mtproto] user-session uploader connected", { id: String((me as any)?.id || ""), username: (me as any)?.username || "no-username" });
      return client;
    })().catch(error => {
      clientPromise = undefined;
      throw error;
    });
  }
  return clientPromise;
}

export async function sendLargeVideoWithUserSession(args: {
  chatId: string;
  file: string;
  caption: string;
  thumbnail?: string;
  onProgress: (current: number, total: number) => void;
}) {
  const client = await getUserUploader();
  return client.sendFile(args.chatId, {
    file: args.file,
    caption: args.caption,
    parseMode: "html",
    supportsStreaming: true,
    workers: 1,
    ...(args.thumbnail ? { thumb: args.thumbnail } : {}),
    progressCallback: (sent: number, total: number) => args.onProgress(Number(sent) || 0, Number(total) || 0),
  });
}
