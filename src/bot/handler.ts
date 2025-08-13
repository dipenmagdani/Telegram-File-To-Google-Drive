import { Context, Markup } from "telegraf";
import { DriveUploader } from "../drive/uploader";
import { MTProtoClient } from "../mtproto/client";
import {
  createTask,
  isTaskCancelled,
  registerAbortController,
  clearTask,
} from "./tasks";
import fetch from "node-fetch";
import { Readable } from "stream";

// Helpers
function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec < 1024) return `${bytesPerSec.toFixed(0)} B/s`;
  if (bytesPerSec < 1024 * 1024)
    return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  if (bytesPerSec < 1024 * 1024 * 1024)
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${(bytesPerSec / (1024 * 1024 * 1024)).toFixed(1)} GB/s`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function formatTime(seconds: number): string {
  if (seconds < 60) return `${Math.ceil(seconds)} sec`;
  if (seconds < 3600)
    return `${Math.floor(seconds / 60)} min ${Math.ceil(seconds % 60)} sec`;
  return `${Math.floor(seconds / 3600)} hr ${Math.floor(
    (seconds % 3600) / 60
  )} min`;
}

function createProgressBar(percent: number, length: number = 24): string {
  const filled = Math.floor((percent / 100) * length);
  const empty = length - filled;

  // Animated progress with different characters for visual appeal
  const progressChars = ["▓", "▓", "▓"];
  const emptyChar = "░";
  const filledPart = progressChars[0].repeat(filled);
  const emptyPart = emptyChar.repeat(empty);

  return `${filledPart}${emptyPart}`;
}

function getSpeedEmoji(bytesPerSec: number): string {
  if (bytesPerSec > 50 * 1024 * 1024) return "🚀"; // > 50 MB/s
  if (bytesPerSec > 10 * 1024 * 1024) return "⚡"; // > 10 MB/s
  if (bytesPerSec > 1024 * 1024) return "🏃"; // > 1 MB/s
  return "🐌"; // < 1 MB/s
}

function getFileType(msg: any) {
  if (msg?.document) return "document";
  if (msg?.photo) return "photo";
  if (msg?.video) return "video";
  if (msg?.audio) return "audio";
  return null;
}

function getFileInfo(msg: any, type: string) {
  switch (type) {
    case "document":
      return {
        file_id: msg.document.file_id,
        file_name: msg.document.file_name,
        file_size: msg.document.file_size,
      };
    case "photo":
      const photo = msg.photo[msg.photo.length - 1];
      return {
        file_id: photo.file_id,
        file_name: `photo_${photo.file_id}.jpg`,
        file_size: photo.file_size,
      };
    case "video":
      return {
        file_id: msg.video.file_id,
        file_name: msg.video.file_name || `video_${msg.video.file_id}.mp4`,
        file_size: msg.video.file_size,
      };
    case "audio":
      return {
        file_id: msg.audio.file_id,
        file_name: msg.audio.file_name || `audio_${msg.audio.file_id}.mp3`,
        file_size: msg.audio.file_size,
      };
    default:
      return null;
  }
}

export async function handleFile(
  ctx: Context,
  uploader: DriveUploader,
  mtproto: MTProtoClient
) {
  const msg = ctx.message;
  const type = getFileType(msg);
  if (!type) {
    await ctx.reply("❌ No supported file found.");
    return;
  }

  const info = getFileInfo(msg, type);
  if (!info) {
    await ctx.reply("❌ Could not extract file info.");
    return;
  }

  const MAX_BOT_SIZE = 2 * 1024 * 1024 * 1024; // 2GB
  const task = createTask(ctx.chat!.id);
  const controlKeyboard = Markup.inlineKeyboard([
    [Markup.button.callback("✖️ Cancel", `cancel:${task.id}`)],
  ]);

  // Create AbortController for cancellation support
  const abortController = new AbortController();

  // Set up periodic cancellation check for more responsive cancellation
  const cancelCheckInterval = setInterval(() => {
    if (isTaskCancelled(task.id)) {
      console.log(`Task ${task.id} cancelled via periodic check`);
      abortController.abort();
      clearInterval(cancelCheckInterval);
    }
  }, 200); // Check every 200ms for fast response

  // Cleanup function
  const cleanup = () => {
    clearInterval(cancelCheckInterval);
    clearTask(task.id);
  };
  registerAbortController(task.id, abortController);

  let lastProgressMsgId: number | undefined;
  let lastUpdateTime = Date.now();
  let lastBytes = 0;
  let emaSpeed = 0;
  let isUpdatingProgress = false; // Add flag to prevent concurrent updates
  const alpha = 0.2;

  const updateProgress = async (
    stage: "Download" | "Upload",
    transferred: number,
    total: number,
    filename?: string
  ) => {
    // Check for cancellation first
    if (isTaskCancelled(task.id) || abortController.signal.aborted) {
      console.log("Task cancelled, skipping progress update");
      throw new Error("Operation cancelled by user");
    }

    // Prevent concurrent progress updates
    if (isUpdatingProgress) return;

    const now = Date.now();
    const timeDeltaSec = (now - lastUpdateTime) / 1000;
    if (timeDeltaSec < 0.5 && transferred !== total) return; // Update more frequently

    isUpdatingProgress = true; // Set flag to prevent concurrent updates

    // Double-check cancellation before proceeding with UI update
    if (isTaskCancelled(task.id) || abortController.signal.aborted) {
      isUpdatingProgress = false;
      throw new Error("Operation cancelled by user");
    }

    let speedText = "Calculating...";
    let etaText = "Calculating...";
    let speedEmoji = "🔄";

    if (lastBytes > 0 && timeDeltaSec > 0) {
      const instSpeed = (transferred - lastBytes) / timeDeltaSec;
      // Use a more responsive smoothing factor
      emaSpeed = emaSpeed === 0 ? instSpeed : 0.3 * instSpeed + 0.7 * emaSpeed;
      speedText = formatSpeed(emaSpeed);
      speedEmoji = getSpeedEmoji(emaSpeed);

      if (emaSpeed > 0) {
        const remainingBytes = total - transferred;
        etaText = formatTime(remainingBytes / emaSpeed);
      }
    }

    const percent = Math.floor((transferred / total) * 100);
    const progressBar = createProgressBar(percent);

    // Stage-specific emojis and colors
    const stageEmoji = stage === "Download" ? "⬇️" : "⬆️";
    const stageText = stage === "Download" ? "Downloading" : "Uploading";

    // Create cancel button
    const cancelButton = {
      reply_markup: {
        inline_keyboard: [
          [{ text: "❌ Cancel", callback_data: `cancel:${task.id}` }],
        ],
      },
    };

    const messageText = `${stageEmoji} *${stageText}${
      filename ? ` • ${filename}` : ""
    }*

▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓
${progressBar}
▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓

📊 *Progress:* ${percent}% • ${formatSize(transferred)} / ${formatSize(total)}
${speedEmoji} *Speed:* ${speedText}
⏱️ *ETA:* ${etaText}`;

    try {
      if (lastProgressMsgId) {
        await ctx.telegram.editMessageText(
          ctx.chat!.id,
          lastProgressMsgId,
          undefined,
          messageText,
          { parse_mode: "Markdown", ...cancelButton }
        );
      } else {
        const sent = await ctx.reply(messageText, {
          parse_mode: "Markdown",
          ...cancelButton,
        });
        lastProgressMsgId = sent.message_id;
      }
    } catch (err) {
      console.error("Progress update error:", err);
      // If editing fails, try sending a new message
      try {
        const sent = await ctx.reply(messageText, {
          parse_mode: "Markdown",
          ...cancelButton,
        });
        lastProgressMsgId = sent.message_id;
      } catch (retryErr) {
        console.error("Failed to send progress message:", retryErr);
      }
    }

    lastUpdateTime = now;
    lastBytes = transferred;
    isUpdatingProgress = false; // Reset flag
  };

  if (info.file_size > MAX_BOT_SIZE) {
    await ctx.reply("⚡ Using MTProto for large file...", controlKeyboard);

    try {
      // Extract original chat and message ID from forward info
      let chatId: number | undefined;
      let messageId: number | undefined;

      // Check if message was forwarded from a chat/channel
      const forwardOrigin = (msg as any)?.forward_origin;
      if (
        forwardOrigin?.type === "channel" &&
        forwardOrigin?.chat?.id &&
        forwardOrigin?.message_id
      ) {
        chatId = Number(forwardOrigin.chat.id);
        messageId = forwardOrigin.message_id;
      } else if (
        (msg as any)?.forward_from_chat?.id &&
        (msg as any)?.forward_from_message_id
      ) {
        // Legacy forward info
        chatId = Number((msg as any).forward_from_chat.id);
        messageId = (msg as any).forward_from_message_id;
      } else {
        // Not a forwarded message or couldn't extract forward info, use current chat
        chatId = msg?.chat?.id;
        messageId = msg?.message_id;
      }

      if (typeof chatId !== "number" || typeof messageId !== "number") {
        await ctx.reply(
          "❌ Could not extract chat or message ID for MTProto download. Make sure to forward the file from the original chat."
        );
        cleanup();
        return;
      }

      // Debug: Log recent message IDs in this chat
      console.log(
        `Attempting to download messageId: ${messageId} from chatId: ${chatId}`
      );
      console.log(`Forward info:`, {
        forwardOrigin,
        isForwarded: !!forwardOrigin,
      });

      const stream = Readable.from(
        mtproto.downloadFileStream(messageId, chatId, {
          shouldCancel: () => isTaskCancelled(task.id),
          progressCallback: (d, t) => {
            if (isTaskCancelled(task.id)) {
              throw new Error("Download cancelled by user");
            }
            updateProgress("Download", d, t, info.file_name);
          },
        })
      );

      const link = await uploader.uploadStream(
        stream,
        info.file_name,
        info.file_size,
        (uploaded, total) => {
          if (isTaskCancelled(task.id)) {
            throw new Error("Upload cancelled by user");
          }
          updateProgress("Upload", uploaded, total as number, info.file_name);
        },
        { abortSignal: abortController.signal }
      );

      await ctx.reply(`✅ Uploaded: ${link}`);
      cleanup();
    } catch (error: any) {
      if (
        error.message?.includes("cancelled") ||
        abortController.signal.aborted
      ) {
        await ctx.reply("❌ Download/Upload cancelled by user");
      } else {
        console.error("MTProto download error:", error);
        await ctx.reply(`❌ Error: ${error.message}`);
      }
      cleanup();
      return;
    }
  } else {
    await ctx.reply("⏳ Streaming file to Google Drive...", controlKeyboard);

    try {
      const fileUrl = await ctx.telegram.getFileLink(info.file_id);
      const response = await fetch(fileUrl.toString());

      const link = await uploader.uploadStream(
        response.body as any,
        info.file_name,
        info.file_size,
        (uploaded, total) => {
          if (isTaskCancelled(task.id)) {
            throw new Error("Upload cancelled by user");
          }
          return updateProgress(
            "Upload",
            uploaded,
            total as number,
            info.file_name
          );
        },
        { abortSignal: abortController.signal }
      );

      await ctx.reply(`✅ Uploaded: ${link}`);
    } catch (error: any) {
      if (
        error.message?.includes("cancelled") ||
        abortController.signal.aborted
      ) {
        await ctx.reply("❌ Upload cancelled by user");
        cleanup();
        return;
      } else if (error.description?.includes("file is too big")) {
        await ctx.reply(
          "⚠️ Bot API can't fetch this file. Switching to MTProto..."
        );

        // Extract original chat and message ID from forward info
        let chatId: number | undefined;
        let messageId: number | undefined;

        // Check if message was forwarded from a chat/channel
        const forwardOrigin = (msg as any)?.forward_origin;
        if (
          forwardOrigin?.type === "channel" &&
          forwardOrigin?.chat?.id &&
          forwardOrigin?.message_id
        ) {
          chatId = Number(forwardOrigin.chat.id);
          messageId = forwardOrigin.message_id;
        } else if (
          (msg as any)?.forward_from_chat?.id &&
          (msg as any)?.forward_from_message_id
        ) {
          // Legacy forward info
          chatId = Number((msg as any).forward_from_chat.id);
          messageId = (msg as any).forward_from_message_id;
        } else {
          // Not a forwarded message or couldn't extract forward info, use current chat
          chatId = msg?.chat?.id;
          messageId = msg?.message_id;
        }

        if (typeof chatId !== "number" || typeof messageId !== "number") {
          await ctx.reply(
            "❌ Could not extract chat or message ID for MTProto download. Make sure to forward the file from the original chat."
          );
          cleanup();
          return;
        }

        // Debug: Log recent message IDs in this chat
        console.log(
          `Attempting to download messageId: ${messageId} from chatId: ${chatId}`
        );
        console.log(`Forward info:`, {
          forwardOrigin,
          isForwarded: !!forwardOrigin,
        });

        const stream = Readable.from(
          mtproto.downloadFileStream(messageId, chatId, {
            shouldCancel: () => isTaskCancelled(task.id),
            progressCallback: (d, t) =>
              updateProgress("Download", d, t, info.file_name),
          })
        );

        // Check for cancellation before starting upload
        if (isTaskCancelled(task.id) || abortController.signal.aborted) {
          throw new Error("Operation cancelled by user");
        }

        const link = await uploader.uploadStream(
          stream,
          info.file_name,
          info.file_size,
          (uploaded, total) => {
            if (isTaskCancelled(task.id)) {
              throw new Error("Upload cancelled by user");
            }
            return updateProgress(
              "Upload",
              uploaded,
              total as number,
              info.file_name
            );
          },
          { abortSignal: abortController.signal }
        );

        await ctx.reply(`✅ Uploaded: ${link}`);
        cleanup();
      } else {
        if (
          error.message?.includes("cancelled") ||
          abortController.signal.aborted
        ) {
          await ctx.reply("❌ Operation cancelled by user");
        } else {
          console.error("Bot API upload error:", error);
          await ctx.reply(`❌ Error: ${error.message}`);
        }
        cleanup();
        return;
      }
    }
    cleanup();
  }
}
