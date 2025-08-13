import { Telegraf } from "telegraf";
import { cancelTask } from "./bot/tasks";
import { DriveUploader } from "./drive/uploader";
import { google } from "googleapis";
import { MTProtoClient } from "./mtproto/client";
import { handleFile } from "./bot/handler";

// Load env
import dotenv from "dotenv";
dotenv.config();

// Configure timeouts for Google API requests
process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; // For debugging HTTPS issues
process.env.GAXIOS_TIMEOUT = "900000"; // 15 minutes for Google API requests

// Try to configure gaxios directly
try {
  const { request } = require("gaxios");
  if (request && request.defaults) {
    request.defaults.timeout = 900000;
  }
} catch (e) {
  console.log("Could not configure gaxios timeout");
}

// Initialize services

const mtproto = new MTProtoClient(
  Number(process.env.API_ID),
  process.env.API_HASH!,
  process.env.SESSION_STRING!
);

(async () => {
  const credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS!);

  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: [
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/drive",
    ],
  });

  const authClient = await auth.getClient();

  // Configure the auth client with longer timeout
  if ((authClient as any).request && (authClient as any).request.defaults) {
    (authClient as any).request.defaults.timeout = 900000; // 15 minutes
  }

  // Also try to configure the global Google API defaults
  google.options({
    timeout: 900000, // 15 minutes
    retry: true,
  } as any);

  const drive = new DriveUploader(authClient);

  const bot = new Telegraf(process.env.BOT_TOKEN!, {
    handlerTimeout: 900000, // 15 minutes timeout for file operations
  });
  bot.on(["document", "photo", "video", "audio"], (ctx) =>
    handleFile(ctx, drive, mtproto)
  );

  // Cancel handler
  bot.action(/^cancel:(.+)$/i, async (ctx) => {
    try {
      const taskId = ctx.match[1];
      console.log(`Attempting to cancel task: ${taskId}`);

      // Try to answer callback query first, but don't fail if it times out
      try {
        await ctx.answerCbQuery("✅ Cancelling...", { show_alert: false });
      } catch (cbError: any) {
        console.log("Callback query timeout (expected):", cbError.message);
      }

      const ok = cancelTask(taskId);
      console.log(`Cancel task result: ${ok}`);

      if (ok) {
        // Update the message to show cancellation
        try {
          await ctx.editMessageText("❌ Operation cancelled by user", {
            reply_markup: { inline_keyboard: [] },
          });
        } catch (editError: any) {
          console.log("Could not edit message:", editError.message);
          // Send a new message if editing fails
          try {
            await ctx.reply("❌ Operation cancelled by user");
          } catch (replyError: any) {
            console.log("Could not send reply:", replyError.message);
          }
        }
      }
    } catch (error: any) {
      console.error("Cancel handler error:", error.message);
    }
  });

  // Error handling
  bot.catch((err, ctx) => {
    console.error("Bot error:", err);
  });

  bot.launch();

  console.log("🚀 Bot running!");
})();
