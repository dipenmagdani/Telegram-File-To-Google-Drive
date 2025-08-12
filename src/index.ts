import { Telegraf } from "telegraf";
import { cancelTask } from "./bot/tasks";
import { DriveUploader } from "./drive/uploader";
import { MTProtoClient } from "./mtproto/client";
import { handleFile } from "./bot/handler";

// Load env
import dotenv from "dotenv";
dotenv.config();

// Initialize services
const drive = new DriveUploader(JSON.parse(process.env.GOOGLE_CREDENTIALS!));
const mtproto = new MTProtoClient(
  Number(process.env.API_ID),
  process.env.API_HASH!,
  process.env.SESSION_STRING!
);
console.log("🚀 ~ process.env.API_HASH:", process.env.API_HASH);
console.log("🚀 ~ process.env.BOT_TOKEN:", process.env.BOT_TOKEN);

// Start bot
const bot = new Telegraf(process.env.BOT_TOKEN!);
bot.on(["document", "photo", "video", "audio"], (ctx) =>
  handleFile(ctx, drive, mtproto)
);

// Cancel handler
bot.action(/^cancel:(.+)$/i, async (ctx) => {
  const taskId = ctx.match[1];
  const ok = cancelTask(taskId);
  await ctx.answerCbQuery(ok ? "Cancelled" : "Nothing to cancel");
});
bot.launch();

console.log("🚀 Bot running!");
