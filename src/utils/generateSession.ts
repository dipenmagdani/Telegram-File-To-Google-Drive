import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";
import dotenv from "dotenv";
import readline from "node:readline/promises";

dotenv.config();

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

async function generateSession() {
  console.log("🔑 Starting Telegram session generation...");

  // Get credentials
  const apiId = parseInt(
    process.env.API_ID || (await rl.question("Enter your API ID: "))
  );
  const apiHash =
    process.env.API_HASH || (await rl.question("Enter your API Hash: "));
  const phoneNumber =
    process.env.PHONE ||
    (await rl.question("Enter your phone number (with country code): "));

  // Initialize client
  const client = new TelegramClient(
    new StringSession(""), // Empty session
    apiId,
    apiHash,
    { connectionRetries: 5 }
  );

  await client.start({
    phoneNumber,
    password: async () => await rl.question("Enter 2FA password (if any): "),
    phoneCode: async () => await rl.question("Enter the code you received: "),
    onError: (err) => console.error("❌ Error:", err),
  });

  // Save session string
  const sessionString = client.session.save();
  console.log("\n✅ Session generated successfully!\n");
  console.log("SESSION_STRING=" + sessionString);

  await client.disconnect();
  rl.close();
}

generateSession().catch(console.error);
