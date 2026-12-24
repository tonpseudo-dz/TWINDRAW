# TwinDraw

TwinDraw is a multiplayer drawing-and-guessing game. Players take turns drawing a phrase and guessing another player's drawing. Public matchmaking groups players by language and can fill empty seats with bots; private rooms use invite codes and never add bots.

## Deploy on Render

This project needs a **Node Web Service**, not a Static Site: accounts, matchmaking, friends, and live game updates are handled by `server.js`.

1. In Render, choose **New → Blueprint**, connect this repository, and deploy the `render.yaml` blueprint.
2. The blueprint creates the `twindraw` web service and a 1 GB persistent disk mounted at `/var/data`. The disk requires a paid Render instance; it keeps accounts and game data when the service restarts.
3. Open the URL of the new Web Service. If an older Static Site is still deployed, it does not run the game server; use the new Web Service URL instead.

Render supplies `PORT`. The blueprint sets `DATA_DIR=/var/data` and Node 22.15.0. No API keys or external database are required.

## Run locally

Use Node.js 22 or later:

```sh
npm start
```

Open `http://localhost:3000`. Local accounts and games are stored in `./data/twindraw.sqlite`.
