import { Context, Markup } from "telegraf";
import { DriveUploader } from "../drive/uploader";
import { MTProtoClient } from "../mtproto/client";
import {
  createTask,
  cancelTask,
  isTaskCancelled,
  registerAbortController,
  clearTask,
} from "./tasks";

// Helper to check if message is a document
function isDocumentMessage(msg: any): msg is {
  document: { file_id: string; file_name: string; file_size: number };
} {
  return msg && typeof msg === "object" && "document" in msg;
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
      // Get largest photo size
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

function getForwardInfo(msg: any) {
  if (msg?.forward_from_chat && msg?.forward_from_message_id) {
    return {
      chatId: msg.forward_from_chat.id,
      messageId: msg.forward_from_message_id,
    };
  }
  if (msg?.chat && msg?.message_id) {
    return {
      chatId: msg.chat.id,
      messageId: msg.message_id,
    };
  }
  return null;
}

// Helper functions
function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec < 1024) return `${bytesPerSec.toFixed(0)} B/s`;
  if (bytesPerSec < 1024 * 1024)
    return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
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

export async function handleFile(
  ctx: Context,
  uploader: DriveUploader,
  mtproto: MTProtoClient
) {
  const msg = ctx.message;
  console.log("🚀 ~ handleFile ~ msg:", msg);
  const type = getFileType(msg);
  if (!type) {
    await ctx.reply("❌ No supported file found in the message.");
    return;
  }
  const info = getFileInfo(msg, type);
  if (!info) {
    await ctx.reply("❌ Could not extract file info.");
    return;
  }
  const MAX_BOT_SIZE = 2 * 1024 * 1024 * 1024; // 2GB
  if (info.file_size > MAX_BOT_SIZE) {
    await ctx.reply(
      "⚠️ File is too large for direct upload. Trying MTProto download..."
    );
    try {
      const task = createTask(ctx.chat!.id);
      const controlKeyboard = Markup.inlineKeyboard([
        [Markup.button.callback("✖️ Cancel", `cancel:${task.id}`)],
      ]);
      await ctx.reply("⏳ Downloading file using MTProto...", controlKeyboard);
      const forwardInfo = getForwardInfo(msg);
      if (!forwardInfo) {
        await ctx.reply(
          "❌ Could not determine chat/message for MTProto download."
        );
        return;
      }
      let lastProgressMsgId: number | undefined;
      let lastUpdateTime = Date.now();
      let lastDownloadedBytes = 0;
      let nextEditAllowedAt = 0;

      // Optimize connection for maximum speed
      await mtproto.optimizeConnection();

      let emaSpeed = 0; // exponential moving average for speed
      const alpha = 0.2; // smoothing factor
      const fileBuffer = await mtproto.downloadFile(
        forwardInfo.messageId,
        forwardInfo.chatId,
        {
          shouldCancel: () => isTaskCancelled(task.id),
          progressCallback: async (
            downloadedBytes: number,
            totalBytes: number
          ) => {
            const now = Date.now();
            const timeDeltaSec = (now - lastUpdateTime) / 1000;

            // Only update progress every 2 seconds or 5% progress to reduce overhead
            const progress = downloadedBytes / totalBytes;
            const shouldUpdate =
              timeDeltaSec >= 2 ||
              progress - lastDownloadedBytes / totalBytes >= 0.05 ||
              downloadedBytes === totalBytes; // Always update on completion

            if (!shouldUpdate) return;
            if (now < nextEditAllowedAt) return;

            // Only calculate speed after initial call
            let speedText = "Calculating...";
            let etaText = "Calculating...";

            if (lastDownloadedBytes > 0 && timeDeltaSec > 0) {
              const instSpeed =
                (downloadedBytes - lastDownloadedBytes) / timeDeltaSec;
              emaSpeed =
                emaSpeed === 0
                  ? instSpeed
                  : alpha * instSpeed + (1 - alpha) * emaSpeed;
              const speed = Math.max(1, emaSpeed); // avoid 0 to prevent Infinity ETA
              speedText = formatSpeed(speed);

              if (speed > 0) {
                const remainingBytes = totalBytes - downloadedBytes;
                etaText = formatTime(remainingBytes / speed);
              }
            }

            const percent = Math.floor(progress * 100);

            // Simplified animation frames for better performance
            const animationFrames = ["🚀", "⚡", "💨", "🔥"];
            const frameIndex =
              Math.floor(progress * animationFrames.length) %
              animationFrames.length;

            // Progress bar with better resolution
            const progressBarLength = 20;
            const filledBlocks = Math.min(
              progressBarLength,
              Math.floor(progress * progressBarLength)
            );
            const progressBar = `[${"█".repeat(filledBlocks)}${"░".repeat(
              progressBarLength - filledBlocks
            )}]`;

            const messageText = `
${animationFrames[frameIndex]} *Download Progress* (${formatSize(
              downloadedBytes
            )}/${formatSize(totalBytes)})
${progressBar} ${percent}%

⚡ *Speed*: ${speedText}
⏱ *Remaining*: ${etaText}
🔥 *Turbo Mode Enabled*
      `;

            try {
              if (lastProgressMsgId) {
                await ctx.telegram.editMessageText(
                  ctx.chat?.id!,
                  lastProgressMsgId,
                  undefined,
                  messageText,
                  { parse_mode: "Markdown" }
                );
              } else {
                const sent = await ctx.reply(messageText, {
                  parse_mode: "Markdown",
                });
                lastProgressMsgId = sent.message_id;
              }
            } catch (error) {
              const desc = (error as any)?.description || String(error || "");
              if (/Too Many Requests/i.test(desc)) {
                const retryAfter =
                  (error as any)?.parameters?.retry_after ??
                  (parseInt((desc.match(/retry after (\d+)/i) || [])[1]) || 3);
                nextEditAllowedAt = Date.now() + (retryAfter + 1) * 1000;
              } else {
                console.error("Progress update error:", error);
              }
            }

            // Update tracking variables
            lastUpdateTime = now;
            lastDownloadedBytes = downloadedBytes;
          },
        }
      );

      if (!fileBuffer) {
        await ctx.reply("❌ MTProto download failed.");
        return;
      }
      await ctx.reply("⏳ Uploading file to Google Drive...");
      const uploadAbort = new AbortController();
      registerAbortController(task.id, uploadAbort);

      let uploadProgressMsgId: number | undefined;
      let uploadNextEditAllowedAt = 0;
      let lastUploadBytes = 0;
      let lastUploadUpdate = Date.now();
      const driveLink = await uploader.uploadFile(
        fileBuffer,
        info.file_name,
        async (uploadedBytes: number, totalBytes?: number) => {
          if (!totalBytes) return;

          const progress = uploadedBytes / totalBytes;
          const percent = Math.floor(progress * 100);
          const now = Date.now();
          const timeDeltaSec = (now - lastUploadUpdate) / 1000;
          const shouldUpdate =
            timeDeltaSec >= 2 ||
            progress - lastUploadBytes / totalBytes >= 0.05 ||
            uploadedBytes === totalBytes;
          if (!shouldUpdate || now < uploadNextEditAllowedAt) return;

          const progressBar = `[${"█".repeat(
            Math.floor(progress * 20)
          )}${"░".repeat(20 - Math.floor(progress * 20))}]`;

          const messageText = `
🚀 *Upload Progress* (${formatSize(uploadedBytes)}/${formatSize(totalBytes)})
${progressBar} ${percent}%

⚡ *Turbo Upload Active*
          `;

          try {
            if (uploadProgressMsgId) {
              await ctx.telegram.editMessageText(
                ctx.chat?.id!,
                uploadProgressMsgId,
                undefined,
                messageText,
                { parse_mode: "Markdown" }
              );
            } else {
              const sent = await ctx.reply(messageText, {
                parse_mode: "Markdown",
              });
              uploadProgressMsgId = sent.message_id;
            }
            lastUploadUpdate = now;
            lastUploadBytes = uploadedBytes;
          } catch (error) {
            const desc = (error as any)?.description || String(error || "");
            if (/Too Many Requests/i.test(desc)) {
              const retryAfter =
                (error as any)?.parameters?.retry_after ??
                (parseInt((desc.match(/retry after (\d+)/i) || [])[1]) || 3);
              uploadNextEditAllowedAt = Date.now() + (retryAfter + 1) * 1000;
            } else {
              console.error("Upload progress update error:", error);
            }
          }
        },
        { abortSignal: uploadAbort.signal }
      );

      await ctx.reply(
        `✅ Large file uploaded via MTProto!\n📁 *Direct Download Link*: ${driveLink}`,
        { parse_mode: "Markdown" }
      );
      clearTask(task.id);
    } catch (err: any) {
      if (String(err?.message || err) === "ABORTED_BY_USER") {
        await ctx.reply("❌ Transfer cancelled by user.");
      } else {
        await ctx.reply(`❌ MTProto error: ${err?.message || err}`);
      }
    }
    return;
  }
  await ctx.reply(`⏳ Getting ${type} file link from Telegram...`);
  let fileUrl;
  try {
    fileUrl = await ctx.telegram.getFileLink(info.file_id);
  } catch (error: any) {
    if (error?.description?.includes("file is too big")) {
      await ctx.reply(
        "❌ Error: File is too big for Telegram bot API. Trying MTProto download..."
      );
      // Try MTProto fallback
      try {
        const forwardInfo = getForwardInfo(msg);
        if (!forwardInfo) {
          await ctx.reply(
            "❌ Could not determine chat/message for MTProto download."
          );
          return;
        }
        let lastProgressMsgId: number | undefined;
        const fileBuffer = await mtproto.downloadFile(
          forwardInfo.messageId,
          forwardInfo.chatId,
          {
            progressCallback: async (
              downloadedBytes: number,
              totalBytes: number
            ) => {
              // Persistent tracking variables outside callback
              if (typeof (ctx as any)._fallbackDl === "undefined") {
                (ctx as any)._fallbackDl = {
                  lastUpdateTime: Date.now(),
                  lastDownloadedBytes: 0,
                  emaSpeed: 0,
                  nextEditAllowedAt: 0,
                };
              }
              const state = (ctx as any)._fallbackDl as {
                lastUpdateTime: number;
                lastDownloadedBytes: number;
                emaSpeed: number;
                nextEditAllowedAt: number;
              };

              const now = Date.now();
              const timeDeltaSec = (now - state.lastUpdateTime) / 1000;
              const progress = downloadedBytes / totalBytes;
              const percent = Math.floor(progress * 100);
              const shouldUpdate =
                timeDeltaSec >= 2 ||
                progress - state.lastDownloadedBytes / totalBytes >= 0.05 ||
                downloadedBytes === totalBytes;
              if (!shouldUpdate || now < state.nextEditAllowedAt) return;

              // Speed calculations with EMA
              let speedText = "Calculating...";
              let etaText = "Calculating...";
              let speed = state.emaSpeed;
              if (state.lastDownloadedBytes > 0 && timeDeltaSec > 0) {
                const instSpeed =
                  (downloadedBytes - state.lastDownloadedBytes) / timeDeltaSec;
                speed =
                  state.emaSpeed === 0
                    ? instSpeed
                    : 0.2 * instSpeed + 0.8 * state.emaSpeed;
                speed = Math.max(1, speed);
                speedText = formatSpeed(speed);
                const remainingBytes = totalBytes - downloadedBytes;
                if (speed > 0) {
                  etaText = formatTime(remainingBytes / speed);
                }
              }

              // Advanced spinner + progress bar
              const spinner = [
                "⠋",
                "⠙",
                "⠚",
                "⠞",
                "⠖",
                "⠦",
                "⠴",
                "⠲",
                "⠳",
                "⠓",
              ];
              const frameIndex =
                Math.floor(progress * spinner.length) % spinner.length;
              const barLen = 20;
              const filled = Math.min(barLen, Math.floor(progress * barLen));
              const progressBar = `[${"█".repeat(filled)}${"░".repeat(
                barLen - filled
              )}]`;

              const messageText = `
${spinner[frameIndex]} *Download Progress* (${formatSize(
                downloadedBytes
              )}/${formatSize(totalBytes)})
${progressBar} ${percent}%

⚡ *Speed*: ${speedText}
⏱ *Remaining*: ${etaText}
              `;

              try {
                if (lastProgressMsgId) {
                  await ctx.telegram.editMessageText(
                    ctx.chat?.id!,
                    lastProgressMsgId,
                    undefined,
                    messageText,
                    { parse_mode: "Markdown" }
                  );
                } else {
                  const sent = await ctx.reply(messageText, {
                    parse_mode: "Markdown",
                  });
                  lastProgressMsgId = sent.message_id;
                }
                // Update state only after successful UI update
                state.lastUpdateTime = now;
                state.lastDownloadedBytes = downloadedBytes;
                state.emaSpeed = speed;
              } catch (error) {
                const desc = (error as any)?.description || String(error || "");
                if (/Too Many Requests/i.test(desc)) {
                  const retryAfter =
                    (error as any)?.parameters?.retry_after ??
                    (parseInt((desc.match(/retry after (\d+)/i) || [])[1]) ||
                      3);
                  state.nextEditAllowedAt =
                    Date.now() + (retryAfter + 1) * 1000;
                } else {
                  console.error("Failed to update progress:", error);
                }
              }
            },
          }
        );

        if (!fileBuffer) {
          await ctx.reply("❌ MTProto download failed.");
          return;
        }
        await ctx.reply("⏳ Uploading file to Google Drive...");

        let uploadProgressMsgId2: number | undefined;
        let upload2NextEditAllowedAt = 0;
        let upload2LastBytes = 0;
        let upload2LastUpdate = Date.now();
        const driveLink = await uploader.uploadFile(
          fileBuffer,
          info.file_name,
          async (uploadedBytes: number, totalBytes?: number) => {
            if (!totalBytes) return;

            const progress = uploadedBytes / totalBytes;
            const percent = Math.floor(progress * 100);
            const now = Date.now();
            const timeDeltaSec = (now - upload2LastUpdate) / 1000;
            const shouldUpdate =
              timeDeltaSec >= 2 ||
              progress - upload2LastBytes / totalBytes >= 0.05 ||
              uploadedBytes === totalBytes;
            if (!shouldUpdate || now < upload2NextEditAllowedAt) return;

            const progressBar = `[${"█".repeat(
              Math.floor(progress * 20)
            )}${"░".repeat(20 - Math.floor(progress * 20))}]`;

            const messageText = `
🚀 *Upload Progress* (${formatSize(uploadedBytes)}/${formatSize(totalBytes)})
${progressBar} ${percent}%

⚡ *Turbo Upload Active*
            `;

            try {
              if (uploadProgressMsgId2) {
                await ctx.telegram.editMessageText(
                  ctx.chat?.id!,
                  uploadProgressMsgId2,
                  undefined,
                  messageText,
                  { parse_mode: "Markdown" }
                );
              } else {
                const sent = await ctx.reply(messageText, {
                  parse_mode: "Markdown",
                });
                uploadProgressMsgId2 = sent.message_id;
              }
              upload2LastUpdate = now;
              upload2LastBytes = uploadedBytes;
            } catch (error) {
              const desc = (error as any)?.description || String(error || "");
              if (/Too Many Requests/i.test(desc)) {
                const retryAfter =
                  (error as any)?.parameters?.retry_after ??
                  (parseInt((desc.match(/retry after (\d+)/i) || [])[1]) || 3);
                upload2NextEditAllowedAt = Date.now() + (retryAfter + 1) * 1000;
              } else {
                console.error("Upload progress update error:", error);
              }
            }
          }
        );

        await ctx.reply(
          `✅ Large file uploaded via MTProto!\n📁 *Direct Download Link*: ${driveLink}`,
          { parse_mode: "Markdown" }
        );
      } catch (err: any) {
        await ctx.reply(`❌ MTProto error: ${err?.message || err}`);
      }
      return;
    } else {
      await ctx.reply(
        `❌ Error getting file link: ${
          error?.description || error?.message || error
        }`
      );
    }
    return;
  }
  const task = createTask(ctx.chat!.id);
  const controlKeyboard = Markup.inlineKeyboard([
    [Markup.button.callback("✖️ Cancel", `cancel:${task.id}`)],
  ]);
  await ctx.reply(`⏳ Downloading ${type} from Telegram...`, controlKeyboard);
  const response = await fetch(fileUrl.toString());
  const stream = response.body;
  if (!stream) {
    await ctx.reply("❌ Failed to fetch file stream.");
    return;
  }
  await ctx.reply(`⏳ Uploading ${type} to Google Drive...`);
  const uploadAbort = new AbortController();
  registerAbortController(task.id, uploadAbort);

  // Convert stream to buffer for progress tracking
  const chunks: Buffer[] = [];
  const reader = stream.getReader();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  const fileBuffer = Buffer.concat(chunks);

  let uploadProgressMsgId3: number | undefined;
  let upload3NextEditAllowedAt = 0;
  let upload3LastBytes = 0;
  let upload3LastUpdate = Date.now();
  const driveLink = await uploader.uploadFile(
    fileBuffer,
    info.file_name,
    async (uploadedBytes: number, totalBytes?: number) => {
      if (!totalBytes || totalBytes < 1024 * 1024) return; // Only show progress for files > 1MB

      const progress = uploadedBytes / totalBytes;
      const percent = Math.floor(progress * 100);
      const now = Date.now();
      const timeDeltaSec = (now - upload3LastUpdate) / 1000;
      const shouldUpdate =
        timeDeltaSec >= 2 ||
        progress - upload3LastBytes / totalBytes >= 0.05 ||
        uploadedBytes === totalBytes;
      if (!shouldUpdate || now < upload3NextEditAllowedAt) return;

      const progressBar = `[${"█".repeat(
        Math.floor(progress * 15)
      )}${"░".repeat(15 - Math.floor(progress * 15))}]`;

      const messageText = `
🚀 *Upload Progress* ${progressBar} ${percent}%
⚡ *Turbo Upload Active*
      `;

      try {
        if (uploadProgressMsgId3) {
          await ctx.telegram.editMessageText(
            ctx.chat?.id!,
            uploadProgressMsgId3,
            undefined,
            messageText,
            { parse_mode: "Markdown" }
          );
        } else {
          const sent = await ctx.reply(messageText, {
            parse_mode: "Markdown",
          });
          uploadProgressMsgId3 = sent.message_id;
        }
        upload3LastUpdate = now;
        upload3LastBytes = uploadedBytes;
      } catch (error) {
        const desc = (error as any)?.description || String(error || "");
        if (/Too Many Requests/i.test(desc)) {
          const retryAfter =
            (error as any)?.parameters?.retry_after ??
            (parseInt((desc.match(/retry after (\d+)/i) || [])[1]) || 3);
          upload3NextEditAllowedAt = Date.now() + (retryAfter + 1) * 1000;
        } else {
          console.error("Upload progress update error:", error);
        }
      }
    },
    { abortSignal: uploadAbort.signal }
  );

  await ctx.reply(
    `✅ ${
      type.charAt(0).toUpperCase() + type.slice(1)
    } uploaded!\n📁 *Direct Download Link*: ${driveLink}`,
    { parse_mode: "Markdown" }
  );
  clearTask(task.id);
}
