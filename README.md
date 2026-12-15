# Booger & Todo

A tiny two-player 3D world for two phones. Walk around a room, chat, then wander into a museum with five questionable paintings. No install, no accounts, no build step.

## Play

1. One of you opens the page and taps **Create a room**. A four letter code appears in the top left, e.g. `6ZU8`.
2. Tap **copy link** and send it. The code is already in the link, so the other person does not have to type it.
3. The other person opens the link, types a name, and taps **Join**. Without the link they can type the code into the box instead.
4. You are in. The dot next to the room code turns green when you are both there.

## Controls

- **Phone:** your left thumb anywhere on the lower left half walks. Drag anywhere else to look around.
- **Laptop:** WASD or the arrow keys walk, drag the mouse to look.
- **Chat:** type in the box at the bottom right, press send. Messages appear above your character for a few seconds and stack up in the chat log.
- **Museum:** walk through the doorway under the MUSEUM sign. Stand near a painting and a caption panel slides up.

## How the room code works

Each room is one PeerJS peer id, `boogertodo-v1-<CODE>`, on the free public broker at `0.peerjs.com`. The first player registers that id. The second connects to it, and the broker steps out of the way: position, facing and chat travel over a direct WebRTC data channel between the two browsers.

- No backend of ours, no database, no keys.
- If two people happen to pick the same code, PeerJS refuses the second registration and the app quietly rolls a new code and tries again.
- The broker only introduces the two browsers. Once the channel is open, play continues without it.
- Chat and movement are sent as small JSON messages, roughly 14 times a second for position.

## Deploy to GitHub Pages

1. Make a repo and add these files at the top level: `index.html`, `game.js`, `README.md`, `.nojekyll`.
2. Settings, then Pages, then Source: **Deploy from a branch**, branch `main`, folder `/ (root)`, then Save.
3. Wait about a minute and open `https://<your-user>.github.io/<repo>/`.

Nothing to build. three.js (0.160.0) and PeerJS (1.5.5) load from unpkg. Every character, texture, painting and animation is generated in code, so there are no asset files to lose.

`booger-todo-standalone.html` is the same game with `game.js` inlined, in case you want one single file to drop somewhere or open straight off a disk.

## What is stubbed or limited

- **Two players.** A third person opening the same room is turned away.
- **No accounts and no saving.** Names live for the session. Nothing is stored anywhere, so a reload starts fresh.
- **No moderation or history.** Chat is ephemeral and unfiltered. This is for two people who know each other.
- **The broker is free and best effort.** If `0.peerjs.com` is down, no rooms can form. Any other PeerJS server can be dropped in with one option in `game.js`.
- **Old browsers.** No WebGL2 or no WebRTC means a message instead of the world.
- **One extra room.** The hub and the museum. The museum has five paintings and a sock on a pedestal.

## What I would fix first, with more time

1. **Camera in tight spots.** It pulls in when a wall is behind you, and it can get very close in the corridor. The character should fade out when it blocks the view.
2. **Reconnect.** If the host reloads or loses signal, the room dies and the guest is stranded. A short grace period with a rejoin would fix it.
3. **More than two.** Three or four players, and a second doorway so a group can split up.
4. **Mobile keyboard.** On iOS the chat box can sit under the keyboard. The layout needs the visual viewport height, not just `100dvh`.
5. **More to do.** Emotes, a couple of things you can poke (the sock should wiggle), and a photo mode.

## Files

- `index.html`: markup, styles, the join screen.
- `game.js`: three.js scene, the two characters, controls, camera, PeerJS wiring, chat, paintings.
- `window.__BT` in `game.js` is a small test hook (`state`, `put`, `setCam`, `chat`) used by the automated two-browser test. It is harmless but easy to strip.
