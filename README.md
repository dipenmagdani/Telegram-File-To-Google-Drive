# Telegram File to Google Drive Bot

A Telegram bot that allows users to send files (documents, photos, videos, audio) and receive a Google Drive link for easy sharing and storage.

## Features

- Upload files sent to the bot directly to Google Drive
- Supports documents, photos, videos, and audio files
- Returns a shareable Google Drive link to the user
- Handles Telegram file size limits (max 50 MB)
- Error handling for unsupported or oversized files

## Usage

1. **Start the bot**: Send `/start` to the bot in Telegram.
2. **Send a file**: Upload a document, photo, video, or audio file.
3. **Receive a link**: The bot uploads the file to Google Drive and replies with a download link.

## Setup

1. **Clone the repository**
   ```bash
   git clone <repo-url>
   cd telegram-file-to-link
   ```
2. **Install dependencies**
   ```bash
   bun install
   ```
3. **Configure environment variables**
   - Create a `.env` file with your Telegram Bot Token and Google Drive credentials:
     ```env
     BOT_TOKEN=your-telegram-bot-token
     GOOGLE_DRIVE_CLIENT_ID=your-client-id
     GOOGLE_DRIVE_CLIENT_SECRET=your-client-secret
     GOOGLE_DRIVE_REFRESH_TOKEN=your-refresh-token
     ```
4. **Run the bot**
   ```bash
   bun run index.ts
   ```

## File Structure

```
bun.lock
index.ts
package.json
README.md
tsconfig.json
src/
	index.ts
	bot/
		handler.ts
	drive/
		uploader.ts
	mtproto/
		client.ts
```

## Notes

- Telegram bots cannot process files larger than 50 MB.
- Make sure your Google Drive API credentials are valid and have the necessary permissions.

## License

MIT
