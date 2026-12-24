const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { DatabaseSync } = require("node:sqlite");

const pbkdf2 = promisify(crypto.pbkdf2);
const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const PUBLIC_DIR = __dirname;
const staticAssets = new Map([
  ["/public/app.js", "public/app.js"],
  ["/public/style.css", "public/style.css"],
  ["/public/favicon.svg", "public/favicon.svg"]
]);
const languages = new Set(["fr", "en", "es", "it", "ar", "de"]);
const clients = new Map();
const botTimers = new Map();
const botNames = ["MiloBot", "DoodleBot", "PicoBot", "LunaBot"];
const prompts = {
  fr: ["Un chat qui fait du vélo", "Un dragon dans une bibliothèque", "Une pizza sur la lune", "Un pingouin avec un parapluie", "Un robot qui jardine"],
  en: ["A cat riding a bicycle", "A dragon in a library", "Pizza on the moon", "A penguin with an umbrella", "A robot gardening"],
  es: ["Un gato en bicicleta", "Un dragón en una biblioteca", "Pizza en la luna", "Un pingüino con paraguas", "Un robot en el jardín"],
  it: ["Un gatto in bicicletta", "Un drago in biblioteca", "Una pizza sulla luna", "Un pinguino con un ombrello", "Un robot in giardino"],
  ar: ["قطة تركب دراجة", "تنين في مكتبة", "بيتزا على القمر", "بطريق مع مظلة", "روبوت يعتني بالحديقة"],
  de: ["Eine Katze auf dem Fahrrad", "Ein Drache in einer Bibliothek", "Pizza auf dem Mond", "Ein Pinguin mit Regenschirm", "Ein Roboter im Garten"]
};

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, "twindraw.sqlite"));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'fr',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS friendships (
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('pending', 'accepted')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY(requester_id, recipient_id)
  );
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    host_id INTEGER NOT NULL REFERENCES users(id),
    language TEXT NOT NULL,
    is_private INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting',
    max_players INTEGER NOT NULL,
    mode TEXT,
    prompt TEXT,
    image TEXT,
    turn_index INTEGER NOT NULL DEFAULT 0,
    steps INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS room_players (
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    bot_name TEXT,
    is_bot INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(room_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS submissions (
    id INTEGER PRIMARY KEY,
    room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    player_name TEXT NOT NULL,
    mode TEXT NOT NULL,
    text TEXT,
    image TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS room_status_language ON rooms(status, language, is_private);
  CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
`);

function json(res, status, value, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(value));
}

function fail(res, status, message) {
  json(res, status, { error: message });
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const splitAt = part.indexOf("=");
    return splitAt < 0 ? ["", ""] : [part.slice(0, splitAt).trim(), decodeURIComponent(part.slice(splitAt + 1).trim())];
  }));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 3_000_000) {
        reject(Object.assign(new Error("La requête est trop volumineuse."), { status: 413 }));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(Object.assign(new Error("Corps JSON invalide."), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function userFromRequest(req) {
  const token = parseCookies(req.headers.cookie).twindraw_session;
  if (!token) return null;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const session = db.prepare(`
    SELECT users.id, users.username, users.language
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(tokenHash, Date.now());
  return session || null;
}

function requireUser(user, res) {
  if (user) return true;
  fail(res, 401, "Connecte-toi pour continuer.");
  return false;
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `twindraw_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
}

async function createAccount(body, res) {
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  const language = String(body.language || "fr");
  if (!/^[\p{L}\p{N}_-]{3,20}$/u.test(username)) return fail(res, 400, "Le pseudo doit contenir 3 à 20 lettres, chiffres, _ ou -.");
  if (password.length < 8 || password.length > 128) return fail(res, 400, "Le mot de passe doit contenir au moins 8 caractères.");
  if (!languages.has(language)) return fail(res, 400, "Langue non prise en charge.");

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = (await pbkdf2(password, salt, 310_000, 32, "sha256")).toString("hex");
  let result;
  try {
    result = db.prepare("INSERT INTO users (username, password_hash, salt, language, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(username, passwordHash, salt, language, Date.now());
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") return fail(res, 409, "Ce pseudo est déjà utilisé.");
    throw error;
  }
  await issueSession(Number(result.lastInsertRowid), res);
}

async function login(body, res) {
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  const user = db.prepare("SELECT id, username, password_hash, salt, language FROM users WHERE username = ?").get(username);
  if (!user) return fail(res, 401, "Pseudo ou mot de passe incorrect.");
  const candidate = await pbkdf2(password, user.salt, 310_000, 32, "sha256");
  const stored = Buffer.from(user.password_hash, "hex");
  if (stored.length !== candidate.length || !crypto.timingSafeEqual(stored, candidate)) {
    return fail(res, 401, "Pseudo ou mot de passe incorrect.");
  }
  await issueSession(user.id, res);
}

async function issueSession(userId, res) {
  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(tokenHash, userId, Date.now() + 30 * 24 * 60 * 60 * 1000);
  setSessionCookie(res, token);
  const user = db.prepare("SELECT id, username, language FROM users WHERE id = ?").get(userId);
  json(res, 200, { user });
}

function roomByCode(code) {
  return db.prepare("SELECT * FROM rooms WHERE code = ?").get(code.toUpperCase());
}

function isRoomPlayer(roomId, userId) {
  return Boolean(db.prepare("SELECT 1 FROM room_players WHERE room_id = ? AND user_id = ?").get(roomId, userId));
}

function getRoomState(room, userId) {
  const players = db.prepare(`
    SELECT room_players.user_id AS id, COALESCE(room_players.bot_name, users.username) AS username,
      room_players.is_bot AS isBot
    FROM room_players LEFT JOIN users ON users.id = room_players.user_id
    WHERE room_players.room_id = ? ORDER BY room_players.rowid
  `).all(room.id);
  const submissions = db.prepare("SELECT id, player_name AS playerName, mode, text, image, created_at AS createdAt FROM submissions WHERE room_id = ? ORDER BY id")
    .all(room.id);
  const activePlayer = players[room.turn_index] || null;
  return {
    room: {
      code: room.code,
      language: room.language,
      isPrivate: Boolean(room.is_private),
      status: room.status,
      maxPlayers: room.max_players,
      mode: room.mode,
      prompt: room.prompt,
      image: room.image,
      canStart: room.host_id === userId && room.status === "waiting" && players.length >= 2,
      isHost: room.host_id === userId,
      isMyTurn: activePlayer?.id === userId && room.status === "playing",
      activePlayer: activePlayer?.username || null,
      playerCount: players.length,
      turnIndex: room.turn_index,
      steps: room.steps
    },
    players,
    submissions
  };
}

function broadcast(roomId) {
  const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId);
  if (!room) return;
  const peers = clients.get(roomId);
  if (!peers) return;
  for (const peer of peers) {
    const user = db.prepare("SELECT id FROM users WHERE id = ?").get(peer.userId);
    if (user) peer.res.write(`data: ${JSON.stringify(getRoomState(room, peer.userId))}\n\n`);
  }
}

function randomPrompt(language) {
  const list = prompts[language] || prompts.fr;
  return list[crypto.randomInt(list.length)];
}

function scheduleBots(roomId, delay = 900) {
  if (botTimers.has(roomId)) clearTimeout(botTimers.get(roomId));
  const timer = setTimeout(() => {
    botTimers.delete(roomId);
    runBotTurn(roomId);
  }, delay);
  botTimers.set(roomId, timer);
}

function addBots(room) {
  if (room.is_private) return;
  let players = db.prepare("SELECT COUNT(*) AS count FROM room_players WHERE room_id = ?").get(room.id).count;
  while (players < Math.min(3, room.max_players)) {
    const name = botNames[players % botNames.length];
    db.prepare("INSERT INTO room_players (room_id, bot_name, is_bot) VALUES (?, ?, 1)").run(room.id, name);
    players++;
  }
}

function beginRoom(roomId) {
  const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId);
  if (!room || room.status !== "waiting") return;
  const count = db.prepare("SELECT COUNT(*) AS count FROM room_players WHERE room_id = ?").get(roomId).count;
  if (count < 2) return;
  db.prepare("UPDATE rooms SET status = 'playing', mode = 'draw', prompt = ?, image = NULL, turn_index = 0, steps = 0 WHERE id = ?")
    .run(randomPrompt(room.language), roomId);
  broadcast(roomId);
  scheduleBots(roomId);
}

function runBotTurn(roomId) {
  const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId);
  if (!room || room.status !== "playing") return;
  const players = db.prepare(`
    SELECT room_players.user_id AS id, room_players.bot_name AS username, room_players.is_bot AS isBot
    FROM room_players WHERE room_players.room_id = ? ORDER BY room_players.rowid
  `).all(roomId);
  const player = players[room.turn_index];
  if (!player?.isBot) return;
  const name = player.username || "TwinBot";
  if (room.mode === "draw") {
    const image = "data:image/svg+xml;base64," + Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="100%" height="100%" fill="#fffdf8"/><circle cx="320" cy="190" r="95" fill="#f3c969"/><circle cx="285" cy="170" r="10"/><circle cx="355" cy="170" r="10"/><path d="M285 220 Q320 255 355 220" fill="none" stroke="#382f47" stroke-width="8" stroke-linecap="round"/><text x="320" y="350" text-anchor="middle" font-family="sans-serif" font-size="24" fill="#382f47">TwinDraw bot</text></svg>`
    ).toString("base64");
    db.prepare("INSERT INTO submissions (room_id, player_name, mode, image, created_at) VALUES (?, ?, 'draw', ?, ?)")
      .run(roomId, name, image, Date.now());
    db.prepare("UPDATE rooms SET mode = 'guess', prompt = NULL, image = ?, turn_index = (turn_index + 1) % ?, steps = steps + 1 WHERE id = ?")
      .run(image, players.length, roomId);
  } else {
    const guess = randomPrompt(room.language);
    db.prepare("INSERT INTO submissions (room_id, player_name, mode, text, created_at) VALUES (?, ?, 'guess', ?, ?)")
      .run(roomId, name, guess, Date.now());
    db.prepare("UPDATE rooms SET mode = 'draw', prompt = ?, image = NULL, turn_index = (turn_index + 1) % ?, steps = steps + 1 WHERE id = ?")
      .run(guess, players.length, roomId);
  }
  const fresh = db.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId);
  if (fresh.steps >= players.length * 2 && fresh.status === "playing") {
    db.prepare("UPDATE rooms SET status = 'finished', mode = NULL, prompt = NULL, image = NULL WHERE id = ?").run(roomId);
  }
  broadcast(roomId);
  scheduleBots(roomId);
}

function queueTimeout(roomId) {
  const room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(roomId);
  if (!room || room.status !== "waiting" || room.is_private) return;
  addBots(room);
  beginRoom(roomId);
}

function createRoom(user, isPrivate, maxPlayers) {
  let code;
  do {
    code = crypto.randomBytes(4).toString("hex").slice(0, 6).toUpperCase();
  } while (roomByCode(code));
  const result = db.prepare(`
    INSERT INTO rooms (code, host_id, language, is_private, max_players, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(code, user.id, user.language, isPrivate ? 1 : 0, maxPlayers, Date.now());
  const roomId = Number(result.lastInsertRowid);
  db.prepare("INSERT INTO room_players (room_id, user_id) VALUES (?, ?)").run(roomId, user.id);
  return roomByCode(code);
}

async function handleApi(req, res, url) {
  const user = userFromRequest(req);
  const method = req.method;
  const pathname = url.pathname;
  if (method === "GET" && pathname === "/api/me") {
    return json(res, 200, { user: user || null });
  }
  if (method === "POST" && pathname === "/api/auth/register") return createAccount(await readBody(req), res);
  if (method === "POST" && pathname === "/api/auth/login") return login(await readBody(req), res);
  if (method === "POST" && pathname === "/api/auth/logout") {
    const token = parseCookies(req.headers.cookie).twindraw_session;
    if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(crypto.createHash("sha256").update(token).digest("hex"));
    res.setHeader("Set-Cookie", "twindraw_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return json(res, 200, { ok: true });
  }

  if (method === "PATCH" && pathname === "/api/me") {
    if (!requireUser(user, res)) return;
    const { language } = await readBody(req);
    if (!languages.has(language)) return fail(res, 400, "Langue non prise en charge.");
    db.prepare("UPDATE users SET language = ? WHERE id = ?").run(language, user.id);
    return json(res, 200, { user: db.prepare("SELECT id, username, language FROM users WHERE id = ?").get(user.id) });
  }

  if (method === "GET" && pathname === "/api/friends") {
    if (!requireUser(user, res)) return;
    const friends = db.prepare(`
      SELECT users.id, users.username, friendships.status,
        CASE WHEN friendships.requester_id = ? THEN 'outgoing' ELSE 'incoming' END AS direction
      FROM friendships JOIN users ON users.id = CASE
        WHEN friendships.requester_id = ? THEN friendships.recipient_id ELSE friendships.requester_id END
      WHERE friendships.requester_id = ? OR friendships.recipient_id = ?
      ORDER BY friendships.status, users.username
    `).all(user.id, user.id, user.id, user.id);
    return json(res, 200, { friends });
  }

  if (method === "POST" && pathname === "/api/friends/request") {
    if (!requireUser(user, res)) return;
    const { username } = await readBody(req);
    const target = db.prepare("SELECT id FROM users WHERE username = ?").get(String(username || "").trim());
    if (!target) return fail(res, 404, "Joueur introuvable.");
    if (target.id === user.id) return fail(res, 400, "Tu ne peux pas t’ajouter toi-même.");
    const existing = db.prepare("SELECT * FROM friendships WHERE (requester_id = ? AND recipient_id = ?) OR (requester_id = ? AND recipient_id = ?)")
      .get(user.id, target.id, target.id, user.id);
    if (existing?.status === "accepted") return fail(res, 409, "Vous êtes déjà amis.");
    if (existing?.recipient_id === user.id) {
      db.prepare("UPDATE friendships SET status = 'accepted' WHERE requester_id = ? AND recipient_id = ?").run(target.id, user.id);
    } else if (!existing) {
      db.prepare("INSERT INTO friendships (requester_id, recipient_id, status, created_at) VALUES (?, ?, 'pending', ?)")
        .run(user.id, target.id, Date.now());
    }
    return json(res, 200, { ok: true });
  }

  const acceptMatch = pathname.match(/^\/api\/friends\/(\d+)\/accept$/);
  if (method === "POST" && acceptMatch) {
    if (!requireUser(user, res)) return;
    const result = db.prepare("UPDATE friendships SET status = 'accepted' WHERE requester_id = ? AND recipient_id = ? AND status = 'pending'")
      .run(Number(acceptMatch[1]), user.id);
    if (!result.changes) return fail(res, 404, "Demande d’ami introuvable.");
    return json(res, 200, { ok: true });
  }

  if (method === "POST" && pathname === "/api/matchmake") {
    if (!requireUser(user, res)) return;
    let room = db.prepare(`
      SELECT rooms.* FROM rooms JOIN room_players ON room_players.room_id = rooms.id
      WHERE rooms.status = 'waiting' AND rooms.is_private = 0 AND rooms.language = ?
        AND room_players.user_id != ? AND
        (SELECT COUNT(*) FROM room_players WHERE room_id = rooms.id) < rooms.max_players
      ORDER BY rooms.created_at LIMIT 1
    `).get(user.language, user.id);
    if (room) db.prepare("INSERT INTO room_players (room_id, user_id) VALUES (?, ?)").run(room.id, user.id);
    else room = createRoom(user, false, 4);
    const count = db.prepare("SELECT COUNT(*) AS count FROM room_players WHERE room_id = ?").get(room.id).count;
    if (count >= 3) beginRoom(room.id);
    else setTimeout(() => queueTimeout(room.id), 15_000);
    broadcast(room.id);
    return json(res, 200, { code: room.code });
  }

  if (method === "POST" && pathname === "/api/rooms") {
    if (!requireUser(user, res)) return;
    const body = await readBody(req);
    const maxPlayers = Math.max(2, Math.min(8, Number(body.maxPlayers) || 4));
    const room = createRoom(user, Boolean(body.isPrivate), maxPlayers);
    return json(res, 201, { code: room.code });
  }

  const eventsMatch = pathname.match(/^\/api\/rooms\/([A-Z0-9]+)\/events$/i);
  if (method === "GET" && eventsMatch) {
    if (!requireUser(user, res)) return;
    const room = roomByCode(eventsMatch[1]);
    if (!room || !isRoomPlayer(room.id, user.id)) return fail(res, 404, "Salon introuvable.");
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.write(`data: ${JSON.stringify(getRoomState(room, user.id))}\n\n`);
    const peers = clients.get(room.id) || new Set();
    const peer = { res, userId: user.id };
    peers.add(peer);
    clients.set(room.id, peers);
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 20_000);
    req.on("close", () => {
      clearInterval(heartbeat);
      peers.delete(peer);
      if (!peers.size) clients.delete(room.id);
    });
    return;
  }

  const roomMatch = pathname.match(/^\/api\/rooms\/([A-Z0-9]+)(?:\/(join|start|turn|leave))?$/i);
  if (roomMatch) {
    if (!requireUser(user, res)) return;
    const [, code, action] = roomMatch;
    let room = roomByCode(code);
    if (!room) return fail(res, 404, "Salon introuvable.");
    if (action === "join" && method === "POST") {
      if (room.status !== "waiting") return fail(res, 409, "Cette partie a déjà commencé.");
      const count = db.prepare("SELECT COUNT(*) AS count FROM room_players WHERE room_id = ?").get(room.id).count;
      if (count >= room.max_players) return fail(res, 409, "Ce salon est complet.");
      if (!isRoomPlayer(room.id, user.id)) db.prepare("INSERT INTO room_players (room_id, user_id) VALUES (?, ?)").run(room.id, user.id);
      broadcast(room.id);
      return json(res, 200, { code: room.code });
    }
    if (action === "leave" && method === "POST") {
      const currentPlayers = db.prepare("SELECT user_id AS id, is_bot AS isBot FROM room_players WHERE room_id = ? ORDER BY rowid").all(room.id);
      const leavingIndex = currentPlayers.findIndex((player) => player.id === user.id);
      if (leavingIndex < 0) return fail(res, 404, "Tu ne fais pas partie de ce salon.");
      db.prepare("DELETE FROM room_players WHERE room_id = ? AND user_id = ?").run(room.id, user.id);
      const remainingPlayers = db.prepare("SELECT user_id AS id, is_bot AS isBot FROM room_players WHERE room_id = ? ORDER BY rowid").all(room.id);
      const remainingHumans = remainingPlayers.filter((player) => !player.isBot);
      if (!remainingHumans.length) {
        db.prepare("UPDATE rooms SET status = 'finished', mode = NULL, prompt = NULL, image = NULL WHERE id = ?").run(room.id);
      } else {
        let turnIndex = room.turn_index;
        if (leavingIndex < turnIndex) turnIndex--;
        if (turnIndex >= remainingPlayers.length) turnIndex = 0;
        const hostId = room.host_id === user.id ? remainingHumans[0].id : room.host_id;
        db.prepare("UPDATE rooms SET host_id = ?, turn_index = ? WHERE id = ?").run(hostId, turnIndex, room.id);
        if (room.status === "playing" && remainingPlayers[turnIndex]?.isBot) scheduleBots(room.id);
      }
      broadcast(room.id);
      return json(res, 200, { ok: true });
    }
    if (!isRoomPlayer(room.id, user.id)) return fail(res, 403, "Tu ne fais pas partie de ce salon.");
    if (action === "start" && method === "POST") {
      if (room.host_id !== user.id) return fail(res, 403, "Seul l’hôte peut lancer la partie.");
      if (!room.is_private) addBots(room);
      beginRoom(room.id);
      room = db.prepare("SELECT * FROM rooms WHERE id = ?").get(room.id);
      if (room.status === "waiting") return fail(res, 409, "Il faut au moins deux joueurs pour démarrer.");
      return json(res, 200, getRoomState(room, user.id));
    }
    if (action === "turn" && method === "POST") {
      if (room.status !== "playing") return fail(res, 409, "La partie n’est pas en cours.");
      const players = db.prepare(`
        SELECT room_players.user_id AS id, room_players.bot_name AS username, room_players.is_bot AS isBot
        FROM room_players WHERE room_players.room_id = ? ORDER BY room_players.rowid
      `).all(room.id);
      const active = players[room.turn_index];
      if (active?.id !== user.id) return fail(res, 409, "Ce n’est pas ton tour.");
      const body = await readBody(req);
      const playerName = user.username;
      if (room.mode === "draw") {
        if (typeof body.image !== "string" || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(body.image) || body.image.length > 2_500_000) {
          return fail(res, 400, "Envoie un dessin PNG valide.");
        }
        db.prepare("INSERT INTO submissions (room_id, player_name, mode, image, created_at) VALUES (?, ?, 'draw', ?, ?)")
          .run(room.id, playerName, body.image, Date.now());
        db.prepare("UPDATE rooms SET mode = 'guess', prompt = NULL, image = ?, turn_index = (turn_index + 1) % ?, steps = steps + 1 WHERE id = ?")
          .run(body.image, players.length, room.id);
      } else if (room.mode === "guess") {
        const text = String(body.text || "").trim().slice(0, 160);
        if (!text) return fail(res, 400, "Écris ta devinette avant de l’envoyer.");
        db.prepare("INSERT INTO submissions (room_id, player_name, mode, text, created_at) VALUES (?, ?, 'guess', ?, ?)")
          .run(room.id, playerName, text, Date.now());
        db.prepare("UPDATE rooms SET mode = 'draw', prompt = ?, image = NULL, turn_index = (turn_index + 1) % ?, steps = steps + 1 WHERE id = ?")
          .run(text, players.length, room.id);
      } else return fail(res, 409, "Cette partie est terminée.");
      const fresh = db.prepare("SELECT * FROM rooms WHERE id = ?").get(room.id);
      if (fresh.steps >= players.length * 2) {
        db.prepare("UPDATE rooms SET status = 'finished', mode = NULL, prompt = NULL, image = NULL WHERE id = ?").run(room.id);
      }
      broadcast(room.id);
      scheduleBots(room.id);
      return json(res, 200, { ok: true });
    }
    if (!action && method === "GET") return json(res, 200, getRoomState(room, user.id));
  }
  return fail(res, 404, "Route introuvable.");
}

function serveStatic(req, res, pathname) {
  const file = pathname === "/" || pathname === "/index.html" ? "index.html" : staticAssets.get(pathname);
  if (!file) return fail(res, 404, "Fichier introuvable.");
  const target = path.join(PUBLIC_DIR, file);
  fs.readFile(target, (error, content) => {
    if (error) {
      if (error.code === "ENOENT") return fail(res, 404, "Page introuvable.");
      console.error("Static file error:", error);
      return fail(res, 500, "Impossible de charger la page.");
    }
    const type = target.endsWith(".css") ? "text/css; charset=utf-8"
      : target.endsWith(".js") ? "text/javascript; charset=utf-8"
        : target.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8";
    res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin" });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else if (req.method === "GET") serveStatic(req, res, url.pathname);
    else fail(res, 405, "Méthode non autorisée.");
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error.status) return fail(res, error.status, error.message);
    if (error.code === "SQLITE_CONSTRAINT_PRIMARYKEY" || error.code === "SQLITE_CONSTRAINT_UNIQUE") return fail(res, 409, "Cette action existe déjà.");
    console.error(error);
    fail(res, 500, "Une erreur est survenue. Réessaie.");
  }
});

server.listen(PORT, () => console.log(`TwinDraw écoute sur le port ${PORT}`));
