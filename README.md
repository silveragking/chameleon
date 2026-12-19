# Blend In

A party word game for phones. Everyone joins the same party from their phone's browser. After a 3‑2‑1 countdown, every phone shows the topic and a **secret word**. One player secretly gets the **Mimic** screen instead. Go around the room and each say one word out loud that hints you know the secret. Then vote on your phones for who the Mimic is.

## How a round works

1. **Join:** One person taps **Start a new party** and shares the 4-letter code or the invite link. Everyone else enters the code. You need 3 to 12 players.
2. **Countdown:** The host taps **Start round**. All phones count down 3‑2‑1 together, then show the card. Phones vibrate, with a different pattern for the Mimic.
3. **Clues:** Real players see the topic, a grid of 16 words, and the secret word highlighted. The Mimic sees the same grid with nothing highlighted. Tap the card to hide it from people nearby. The app shows a random speaking order.
4. **Vote:** The host opens voting. Everyone taps the person they suspect, and the result is revealed once all votes are in.
5. **Last chance:** If the Mimic is caught, they tap the word they think was the secret.

**Scoring:** If the Mimic escapes (wrong person accused, or a tie), the Mimic gets +2. If the Mimic is caught but guesses the word, the Mimic gets +1. If the Mimic is caught and misses, everyone else gets +2.

**Topics:** there are 83 topics in 9 packs: Quirky, Media & Pop Culture, Modern Life, History, Famous Names, Places, Ideas & Feelings, 🌶️ Spicy, and Everyday. Spicy (30 topics) covers politics, hot-button issues, pundits, elections, scandals, tech billionaires, AI, culture war, conspiracies, modern panics, getting canceled, taboo subjects (money, death, religion, family dinner, gross body stuff), mild adult humor (After Dark, dating red flags, vices), red/blue state starter packs, patriotic America, and hot takes. It's in Random by default; the host can untick **Include Spicy topics** to leave it out, for example when kids are playing, since some topics are adult. The Mimic is re-picked randomly every round, and never goes twice in a row. With **Random** (the default), every round also gets a new topic, and no topic repeats until all of them have been played. The host can also pick **Random from one pack** or one fixed topic.

**Host options:** the host can choose whether the Mimic sees the topic; hiding it makes the game harder for the Mimic.

## Run it

Requires Node 18 or later.

```bash
npm install
```

```bash
npm start
```

The server prints addresses like `http://192.168.1.20:3000`. Phones on the same Wi‑Fi open that address. To get an app icon, use **Share → Add to Home Screen** (iOS) or **Install app** (Android). It then opens full-screen like a native app.

### Play online (Render)

**Live game:** https://blend-in-rufu.onrender.com

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/silveragking/chameleon)

`render.yaml` sets up a free Render web service. Click the button, sign in to Render, and click **Deploy Blueprint**. After about 2 minutes you'll get a URL like `https://blend-in.onrender.com` to send to everyone. New pushes redeploy automatically.

On Render's free plan, the server sleeps after 15 minutes with nobody connected. The first visit after that takes about 30–60 seconds to wake it. Games live in memory, so a redeploy or restart ends any party in progress.

Any other Node host with WebSocket support also works (Railway, Fly.io, etc.). Use `npm start` to start it. The server reads the port from `PORT`.

## Tests

```bash
npm test
```

The tests simulate several phones connecting to a real server. They play full rounds and check that only the Mimic misses the secret, that every scoring outcome is right, that a reconnecting player keeps their card, and that only the host can start.

## Project layout

- `server.js`: Express + Socket.IO server. It holds all game state and sends each phone only what that player is allowed to see.
- `words.js`: the topics and their 16 words. Edit this file to add your own.
- `public/`: the phone web app (vanilla JS, no build step) plus the PWA manifest and icons.
