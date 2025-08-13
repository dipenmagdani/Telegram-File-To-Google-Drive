import { drive_v3, google } from "googleapis";
import { PassThrough, Readable } from "stream";

export class DriveUploader {
  private drive: drive_v3.Drive;
  private targetFolderId: string;

  constructor(auth: any, targetFolderId?: string) {
    this.drive = google.drive({
      version: "v3",
      auth,
    });
    // Extract folder ID from the shared link
    this.targetFolderId = targetFolderId || "1zOV3M9ocRkpjzxguUkF8akgxMYOd-Dj-";
  }

  async uploadStream(
    stream: Readable,
    filename: string,
    totalSize?: number,
    progressCallback?: (uploadedBytes: number, totalBytes?: number) => void,
    options?: { abortSignal?: AbortSignal }
  ): Promise<string> {
    const progressStream = new PassThrough();
    let uploadedBytes = 0;

    if (progressCallback) {
      progressStream.on("data", (chunk) => {
        uploadedBytes += chunk.length;
        try {
          progressCallback(uploadedBytes, totalSize);
        } catch (error: any) {
          if (error.message?.includes("cancelled")) {
            progressStream.destroy();
            stream.destroy();
            throw error;
          }
        }
      });
    }

    stream.pipe(progressStream);

    // Check for cancellation before starting upload
    if (options?.abortSignal?.aborted) {
      throw new Error("Upload cancelled by user");
    }

    try {
      // First, try uploading to the specified folder
      const response = await this.drive.files.create({
        requestBody: {
          name: filename,
          mimeType: "application/octet-stream",
          parents: [this.targetFolderId], // Upload to specific folder
        },
        media: {
          body: progressStream,
        },
        fields: "id",
        supportsAllDrives: true, // Support shared drives
      });

      if (response.data?.id) {
        await this.makeFilePublic(response.data.id);
        return `https://drive.google.com/uc?export=download&id=${response.data.id}`;
      }

      throw new Error("Upload failed");
    } catch (error: any) {
      // If folder access fails, try uploading to root and then moving
      if (
        error.message?.includes("parents") ||
        error.message?.includes("insufficient") ||
        error.message?.includes("access")
      ) {
        console.log(
          "Folder access denied, trying alternative upload method..."
        );

        // Recreate the progress stream since the previous one might be consumed
        const retryStream = new PassThrough();
        let retryUploadedBytes = 0;

        if (progressCallback) {
          retryStream.on("data", (chunk) => {
            retryUploadedBytes += chunk.length;
            try {
              progressCallback(retryUploadedBytes, totalSize);
            } catch (error: any) {
              if (error.message?.includes("cancelled")) {
                retryStream.destroy();
                throw error;
              }
            }
          });
        }

        stream.pipe(retryStream);

        // Upload to root folder (no parents specified)
        const rootResponse = await this.drive.files.create({
          requestBody: {
            name: `[TelegramBot] ${filename}`,
            mimeType: "application/octet-stream",
            description: `Uploaded by Telegram Bot. Original target folder: ${this.targetFolderId}`,
          },
          media: {
            body: retryStream,
          },
          fields: "id",
        });

        if (rootResponse.data?.id) {
          await this.makeFilePublic(rootResponse.data.id);
          return `https://drive.google.com/uc?export=download&id=${rootResponse.data.id}`;
        }
      }
      // Handle service account quota error
      if (
        error.message?.includes("storage quota") ||
        error.message?.includes("Service Accounts")
      ) {
        throw new Error(
          `❌ Google Drive Service Account needs folder access. Please share this folder with the service account:\n\n` +
            `📧 Service Account Email: telegram-drive-bot@telegram-drive-bot-468817.iam.gserviceaccount.com\n` +
            `📁 Target Folder: https://drive.google.com/drive/folders/${this.targetFolderId}\n\n` +
            `Steps:\n` +
            `1. Open the folder link above\n` +
            `2. Click 'Share' button\n` +
            `3. Add the service account email as Editor\n` +
            `4. Try uploading again`
        );
      }

      throw error;
    }
  }

  private async makeFilePublic(fileId: string): Promise<void> {
    try {
      await this.drive.permissions.create({
        fileId,
        requestBody: { role: "reader", type: "anyone" },
      });
    } catch (error) {
      console.warn("Could not make file public:", error);
    }
  }
}
