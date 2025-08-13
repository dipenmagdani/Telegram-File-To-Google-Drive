import { google } from "googleapis";

// OAuth Setup Script - Run this once to get your refresh token
const oauth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID, // You'll need to create OAuth credentials
  process.env.GOOGLE_CLIENT_SECRET,
  "urn:ietf:wg:oauth:2.0:oob" // For CLI applications
);

const scopes = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive",
];

const url = oauth2Client.generateAuthUrl({
  access_type: "offline",
  scope: scopes,
});

console.log("Visit this URL to authorize the application:", url);
console.log(
  "After authorization, you will get a code. Set it as GOOGLE_AUTH_CODE in your .env and run this script again."
);

if (process.env.GOOGLE_AUTH_CODE) {
  oauth2Client.getToken(process.env.GOOGLE_AUTH_CODE, (err, token) => {
    if (err) {
      console.error("Error retrieving access token", err);
      return;
    }
    console.log("Add this to your .env file:");
    console.log(`GOOGLE_REFRESH_TOKEN=${token?.refresh_token}`);
    console.log(`GOOGLE_ACCESS_TOKEN=${token?.access_token}`);
  });
}
