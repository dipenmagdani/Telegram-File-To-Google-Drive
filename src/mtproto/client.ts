//Mtproto bypass bot limit with maximum speed optimizations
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
        // Maximum speed optimizations
        floodSleepThreshold: 0, // No flood protection delays
        requestRetries: 3,
        downloadRetries: 3,
        timeout: 30000, // 30 second timeout
        useIPV6: false, // Use IPv4 for better performance
        baseLogger: undefined, // Disable logging for performance
        // Connection optimizations
        sequentialUpdates: false,
        // Network optimizations
        maxConcurrentDownloads: 8, // Allow multiple concurrent downloads
      }
    );
  }

  async downloadFile(
    messageId: number,
    chatId: number,
    options?: {
      progressCallback?: (downloadedBytes: number, totalBytes: number) => void;
      shouldCancel?: () => boolean;
    }
  ): Promise<string | Buffer | undefined> {
    await this.client.connect();
    const message = await this.client.getMessages(chatId, { ids: messageId });

    if (!message || !message[0]) {
      throw new Error("Message not found");
    }

    // Enhanced download options for maximum speed
    return this.client.downloadMedia(message[0], {
      progressCallback: (downloaded: any, total: any) => {
        const downloadedBytes =
          typeof downloaded === "bigint" ? Number(downloaded) : downloaded;
        const totalBytes = typeof total === "bigint" ? Number(total) : total;
        if (options?.shouldCancel && options.shouldCancel()) {
          throw new Error("ABORTED_BY_USER");
        }
        if (options?.progressCallback) {
          options.progressCallback(downloadedBytes, totalBytes);
        }
      },
      // Speed optimizations
      thumb: undefined, // Don't download thumbnails
      // Large chunk size for better throughput (1MB chunks)
      // chunkSize: 1024 * 1024,
      // Disable file validation for speed (optional, comment out if integrity is critical)
      // skipFileValidation: true,
    });
  }

  async disconnect() {
    if (this.client.connected) {
      await this.client.disconnect();
    }
  }

  // Method to optimize connection for speed
  async optimizeConnection() {
    if (!this.client.connected) {
      await this.client.connect();
    }

    // Additional connection optimizations can be added here
    // Set TCP no delay for immediate packet sending
    try {
      // @ts-ignore - Access internal connection for low-level optimizations
      const connection = (this.client as any)?._sender?._connection;
      if (
        connection?.socket &&
        typeof connection.socket.setNoDelay === "function"
      ) {
        connection.socket.setNoDelay(true);
        connection.socket.setKeepAlive(true, 0);
      }
    } catch (error) {
      console.warn("Could not apply low-level socket optimizations:", error);
    }
  }
}
