import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";

export class MTProtoClient {
  private client: TelegramClient;

  constructor(apiId: number, apiHash: string, sessionString: string) {
    this.client = new TelegramClient(
      new StringSession(sessionString),
      apiId,
      apiHash,
      {
        connectionRetries: 5,
        requestRetries: 3,
        retryDelay: 1000,
      }
    );
  }

  async *downloadFileStream(
    messageId: number,
    chatId: number,
    options?: {
      progressCallback?: (downloadedBytes: number, totalBytes: number) => void;
      shouldCancel?: () => boolean;
    }
  ): AsyncGenerator<Buffer> {
    await this.client.connect();

    // Check for cancellation before starting
    if (options?.shouldCancel?.()) {
      throw new Error("Download cancelled by user");
    }

    const message = await this.client.getMessages(chatId, { ids: messageId });

    if (!message || !message[0]) {
      console.error(
        `Message not found. chatId: ${chatId}, messageId: ${messageId}, result:`,
        message
      );
      throw new Error(
        `Message not found for chatId: ${chatId}, messageId: ${messageId}`
      );
    }

    // Check for cancellation after getting message
    if (options?.shouldCancel?.()) {
      throw new Error("Download cancelled by user");
    }

    let totalBytes = 0;
    const media = message[0].media;
    // Check if media has a 'document' property
    if (
      media &&
      "document" in media &&
      media.document &&
      "size" in media.document
    ) {
      totalBytes = Number(
        (media.document as unknown as { size?: number | bigint }).size || 0
      );
    }

    // Use iterDownload for true streaming instead of downloadMedia
    let downloadedBytes = 0;
    const chunkSize = 128 * 1024; // 128KB chunks

    try {
      for await (const chunk of this.client.iterDownload({
        file: message[0].media,
        requestSize: chunkSize,
      })) {
        // Check cancellation before each chunk
        if (options?.shouldCancel?.()) {
          throw new Error("Download cancelled by user");
        }

        downloadedBytes += chunk.length;

        // Call progress callback
        if (options?.progressCallback) {
          options.progressCallback(downloadedBytes, totalBytes);
        }

        // Check cancellation after progress update
        if (options?.shouldCancel?.()) {
          throw new Error("Download cancelled by user");
        }

        yield chunk;
      }
    } catch (error: any) {
      if (error.message?.includes("cancelled")) {
        throw error;
      }
      // Fallback to the original method for compatibility
      console.log("Falling back to downloadMedia...");

      let lastCancelCheck = Date.now();
      const checkCancellation = () => {
        const now = Date.now();
        if (now - lastCancelCheck > 100) {
          lastCancelCheck = now;
          if (options?.shouldCancel?.()) {
            throw new Error("Download cancelled by user");
          }
        }
      };

      const buffer = await this.client.downloadMedia(message[0], {
        progressCallback: (downloaded: any, total: any) => {
          checkCancellation();

          const d =
            typeof downloaded === "bigint" ? Number(downloaded) : downloaded;
          const t = typeof total === "bigint" ? Number(total) : total;
          if (options?.progressCallback) {
            options.progressCallback(d, t);
          }

          checkCancellation();
        },
      });

      if (options?.shouldCancel?.()) {
        throw new Error("Download cancelled by user");
      }

      yield buffer as Buffer;
    }
  }
}
