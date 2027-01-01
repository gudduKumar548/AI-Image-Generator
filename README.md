# Pixora

An AI image generator. Describe a picture, pick a style and a shape, and get it in seconds. Keep your
pictures in a private library, or publish them to a shared gallery.

Live: https://ai-image-generator-two-tau.vercel.app/

## Demo

[![Pixora in use: typing a description, making a picture, publishing it and searching the gallery](docs/pixora-demo.gif)](docs/pixora-demo.mp4)

**[Watch the full video with sound](docs/pixora-demo.mp4)** (43 seconds)

The video and the screenshots show the real app running with demo accounts and pictures made earlier. The wait for a picture is shortened in the video.

## Step by step

### 1. Create an account

Sign up with a name, email and password. A 6-digit code sent by email confirms the address and raises the daily limit. Guests can skip this step.

<img src="docs/step-1-account.jpg" width="760" alt="Sign-up page with name, email and password">

### 2. Describe the picture

Write what you want to see, then pick a style, a shape and how many pictures to make.

<img src="docs/step-2-describe.jpg" width="760" alt="Studio with a description, the Photograph style and the Portrait shape chosen">

### 3. Get it, keep it or publish it

The picture is saved in your private library. Download it, use its description again, or publish it.

<img src="docs/step-3-picture.jpg" width="760" alt="A finished picture of a fox with its style, shape, seed and the Publish button">

### 4. Explore what others made

Published pictures appear in the gallery, with search, style filters and likes.

<img src="docs/step-4-explore.jpg" width="760" alt="Public gallery with search, style filter and likes">

## How a picture is made

```mermaid
flowchart LR
  A[Browser] -->|description, style, shape| B[Express server]
  B --> C{Daily limit left?}
  C -->|no| D[Ask to come back later]
  C -->|yes| E[Pollinations image API]
  E --> F{Logged in?}
  F -->|yes| G[(Saved in Turso)]
  F -->|no| H[Shown once, not stored]
```

## What it does

- **Studio**: ten styles, five shapes, up to four pictures at once, and a seed to get the same picture again. Pictures keep developing while you visit other pages.
- **Accounts**: sign up, confirm the email with a code for the full daily limit, log in, reset a forgotten password, change your name or password, delete your account and everything in it.
- **Library**: every picture you make is saved and private. Search it, filter it, download, delete.
- **Explore**: pictures people chose to publish, newest or most liked, with search, likes, reports and link previews.
- **Guests** can make a few pictures a day without an account. Nothing of theirs is stored.
- Light and dark theme, phone to desktop.

## Run it

Needs Node.js 20 or newer.

```bash
git clone https://github.com/gudduKumar548/AI-Image-Generator.git
cd AI-Image-Generator/Backend
npm install
npm start
```

Open http://localhost:3000. The database is a file in `Backend/data`, created on first start.

`npm run dev` restarts on changes. `npm test` runs the API tests, which need no network.

## Settings

All optional. Copy `Backend/.env.example` to `Backend/.env` to change them.

| Variable | What it is for |
|---|---|
| `POLLINATIONS_API_KEY` | Secret key (`sk_...`) from https://enter.pollinations.ai/keys. **Recommended.** Without it, Pollinations allows one picture every 45 seconds per network and adds its watermark. If the key runs out of balance, the site switches to the keyless service by itself. |
| `IMAGE_MODEL` | Pollinations model, `flux` by default |
| `IMAGE_SAFE` | Safety checks sent with a key, `sexual` by default |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Online database, needed for accounts on Vercel |
| `GOOGLE_CLIENT_ID` | Turns on "Continue with Google". Web client ID from [Google Cloud](https://console.cloud.google.com/apis/credentials), with the site's address under Authorized JavaScript origins. |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Sends the codes for new accounts and forgotten passwords. Get the [app password](https://myaccount.google.com/apppasswords) from Google. Until an account is confirmed it has the limits of a guest. Without these, every account has the full limits. |
| `MEMBER_DAILY_LIMIT`, `GUEST_DAILY_LIMIT` | Pictures a day, 40 and 4 by default |
| `TRUST_PROXY` | Number of proxies in front of the app. Not needed on Vercel. |

## Put it on Vercel

1. Set the project's root directory to `Backend`.
2. Create a free database at https://turso.tech and add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` to the project's environment variables. Vercel's own disk is wiped regularly, so without these the site runs for guests only and hides accounts.
3. Add `POLLINATIONS_API_KEY`. Vercel projects share network addresses, so the keyless limit is often already used up by someone else.
4. Add `GMAIL_USER` and `GMAIL_APP_PASSWORD`.
5. Deploy.

## How it is built

```
Backend/
├── server.js          starts the app
├── src/
│   ├── app.js         pages, security headers, link previews, errors
│   ├── auth.js        accounts and sessions
│   ├── images.js      making, listing, sharing, liking and reporting pictures
│   ├── provider.js    the image service
│   ├── counters.js    daily limits and login throttling
│   ├── catalog.js     styles and shapes
│   └── db.js          tables (SQLite locally, Turso online)
├── public/            the website: plain JavaScript modules, no build step
└── test/              API tests
```

Passwords are hashed with scrypt. Sessions are random tokens in an HttpOnly cookie, and only their hash is stored.

## Credits and license

Images by [Pollinations](https://pollinations.ai). Typeface: Archivo.

[MIT](Backend/LICENSE), © 2026 Guddu Kumar
