const app = document.querySelector("#app");
const languageNames = { fr: "Français", en: "English", es: "Español", it: "Italiano", ar: "العربية", de: "Deutsch" };
let currentUser = null;
let currentRoom = null;
let roomEvents = null;
let friends = [];
let authMode = "login";

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Une erreur est survenue.");
  return data;
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function initials(name) {
  return String(name || "?").slice(0, 1).toUpperCase();
}

function showNotice(message, selector = "#notice") {
  const target = document.querySelector(selector);
  if (target) target.textContent = message;
}

function languageOptions(selected) {
  return Object.entries(languageNames).map(([code, name]) =>
    `<option value="${code}" ${code === selected ? "selected" : ""}>${name}</option>`).join("");
}

async function boot() {
  try {
    const { user } = await api("/api/me");
    currentUser = user;
    if (user) await renderDashboard();
    else renderAuth();
  } catch {
    app.innerHTML = `<section class="card waiting-state"><span class="waiting-emoji">🖍️</span><h2>Oups, TwinDraw ne répond pas</h2><p>Recharge la page dans quelques instants.</p></section>`;
  }
}

function heroMarkup() {
  return `<section class="hero-panel">
    <div><p class="hero-kicker">Un jeu, mille histoires</p><h1>Les mots se transforment en <em>dessins.</em></h1>
      <p class="hero-copy">Dessine ce que tu lis, devine ce que tu vois et regarde les idées voyager de joueur en joueur.</p></div>
    <div class="doodle-card" aria-hidden="true"><svg viewBox="0 0 210 145" fill="none">
      <path d="M37 105c15-46 39-66 63-62 26 4 20 48 48 43 12-2 17-11 24-23" stroke="#7654db" stroke-width="8" stroke-linecap="round"/>
      <circle cx="73" cy="67" r="20" fill="#ffb982"/><circle cx="142" cy="91" r="19" fill="#a0d4b1"/>
      <path d="M65 70h1m14 0h1m54 23h1m14 0h1" stroke="#382f47" stroke-width="4" stroke-linecap="round"/>
      <path d="M68 79q5 7 11 0m55 13q7 8 14 0" stroke="#382f47" stroke-width="3" stroke-linecap="round"/>
      <path d="M171 48l5-12m9 17 12-4M33 51l-9-8" stroke="#ff956f" stroke-width="4" stroke-linecap="round"/>
      <path d="M47 119h119" stroke="#e9e2d7" stroke-width="5" stroke-linecap="round"/>
    </svg></div>
    <span class="hero-bottom">Joue avec tes amis ou rencontre des dessinateurs du monde entier.</span>
  </section>`;
}

function renderAuth() {
  roomEvents?.close();
  roomEvents = null;
  currentRoom = null;
  app.innerHTML = `<div class="auth-layout">${heroMarkup()}
    <section class="auth-panel">
      <h2>${authMode === "login" ? "Content de te revoir !" : "Rejoins la partie !"}</h2>
      <p class="subhead">${authMode === "login" ? "Connecte-toi pour retrouver tes amis et dessiner." : "Crée ton compte et choisis la langue de tes parties."}</p>
      <div class="auth-tabs"><button class="auth-tab ${authMode === "login" ? "selected" : ""}" data-auth="login">Connexion</button><button class="auth-tab ${authMode === "register" ? "selected" : ""}" data-auth="register">Créer un compte</button></div>
      <form id="auth-form">
        <div class="field"><label for="username">Pseudo</label><input id="username" name="username" required minlength="3" maxlength="20" autocomplete="username" placeholder="Ton pseudo"></div>
        <div class="field"><label for="password">Mot de passe</label><input id="password" name="password" type="password" required minlength="8" autocomplete="${authMode === "login" ? "current-password" : "new-password"}" placeholder="8 caractères minimum"></div>
        ${authMode === "register" ? `<div class="field"><label for="language">Langue de jeu</label><select id="language" name="language">${languageOptions("fr")}</select></div>` : ""}
        <button class="primary-btn full-width" type="submit">${authMode === "login" ? "Se connecter" : "Créer mon compte"} <span aria-hidden="true">→</span></button>
        <p id="notice" class="notice" role="status"></p>
      </form>
    </section>
  </div>`;
  app.querySelectorAll("[data-auth]").forEach((button) => button.addEventListener("click", () => {
    authMode = button.dataset.auth;
    renderAuth();
  }));
  app.querySelector("#auth-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = Object.fromEntries(form.entries());
    try {
      const { user } = await api(`/api/auth/${authMode === "login" ? "login" : "register"}`, { method: "POST", body: JSON.stringify(body) });
      currentUser = user;
      await renderDashboard();
    } catch (error) {
      showNotice(error.message);
    }
  });
}

async function renderDashboard() {
  roomEvents?.close();
  roomEvents = null;
  const friendResponse = await api("/api/friends");
  friends = friendResponse.friends;
  app.innerHTML = `<div class="dashboard-head">
      <div><p class="eyebrow">Prêt à jouer ?</p><h1>Salut, ${esc(currentUser.username)} <span aria-hidden="true">✦</span></h1></div>
      <div class="head-actions"><div class="profile-chip"><span class="avatar">${esc(initials(currentUser.username))}</span><span>${esc(currentUser.username)}</span></div><button id="logout" class="quiet-btn">Déconnexion</button></div>
    </div>
    <div class="dashboard-grid">
      <div class="stack">
        <section class="card card-pad">
          <div class="card-title-row"><h2>Ta prochaine partie</h2><span class="muted small">Choisis ton mode</span></div>
          <div class="language-row"><div><strong>Ta langue de jeu</strong><div class="muted small" style="margin-top:4px">Le matchmaking te trouvera des joueurs qui la parlent.</div></div>
            <div class="field"><select id="profile-language" aria-label="Ta langue de jeu">${languageOptions(currentUser.language)}</select></div>
          </div>
          <p class="section-label">Lancer une partie</p>
          <div class="game-actions">
            <button id="public-game" class="game-mode"><span class="mode-icon">🌍</span><strong>Partie publique</strong><span>Matchmaking par langue, bots si besoin.</span></button>
            <button id="private-game" class="game-mode private"><span class="mode-icon">🔒</span><strong>Partie privée</strong><span>Invite tes amis avec un code. Pas de bots.</span></button>
          </div>
          <div class="join-row"><input id="join-code" class="code-input" maxlength="6" placeholder="CODE DU SALON" aria-label="Code du salon"><button id="join-room" class="secondary-btn">Rejoindre</button></div>
          <p id="notice" class="notice" role="status"></p>
        </section>
        <div class="info-strip"><span>💡</span><span>À ton tour, dessine la phrase ou devine le dessin. Puis l’histoire continue avec le joueur suivant !</span></div>
      </div>
      <section class="card card-pad">
        <div class="card-title-row"><h2>Amis</h2><span class="muted small">${friends.filter((friend) => friend.status === "accepted").length} connecté(s) à TwinDraw</span></div>
        <form id="friend-form" class="friend-form"><input name="username" required placeholder="Pseudo de ton ami" aria-label="Pseudo de ton ami"><button class="secondary-btn" type="submit" aria-label="Ajouter un ami">Ajouter</button></form>
        <p id="friend-notice" class="notice" role="status"></p>
        <div class="friend-list">${friendListMarkup()}</div>
      </section>
    </div>`;

  document.querySelector("#logout").addEventListener("click", async () => {
    await api("/api/auth/logout", { method: "POST" });
    currentUser = null;
    renderAuth();
  });
  document.querySelector("#profile-language").addEventListener("change", async (event) => {
    try {
      const { user } = await api("/api/me", { method: "PATCH", body: JSON.stringify({ language: event.target.value }) });
      currentUser = user;
      showNotice("Langue mise à jour.", "#notice");
    } catch (error) {
      showNotice(error.message);
    }
  });
  document.querySelector("#public-game").addEventListener("click", async () => {
    try {
      showNotice("Recherche de joueurs…", "#notice");
      const { code } = await api("/api/matchmake", { method: "POST", body: "{}" });
      await openRoom(code);
    } catch (error) {
      showNotice(error.message);
    }
  });
  document.querySelector("#private-game").addEventListener("click", async () => {
    try {
      const { code } = await api("/api/rooms", { method: "POST", body: JSON.stringify({ isPrivate: true, maxPlayers: 4 }) });
      await openRoom(code);
    } catch (error) {
      showNotice(error.message);
    }
  });
  document.querySelector("#join-room").addEventListener("click", async () => {
    const code = document.querySelector("#join-code").value.trim();
    if (!code) return showNotice("Entre le code du salon.", "#notice");
    try {
      await api(`/api/rooms/${encodeURIComponent(code)}/join`, { method: "POST", body: "{}" });
      await openRoom(code);
    } catch (error) {
      showNotice(error.message, "#notice");
    }
  });
  document.querySelector("#join-code").addEventListener("keydown", (event) => {
    if (event.key === "Enter") document.querySelector("#join-room").click();
  });
  document.querySelector("#friend-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = new FormData(event.currentTarget).get("username");
    try {
      await api("/api/friends/request", { method: "POST", body: JSON.stringify({ username }) });
      await renderDashboard();
      showNotice("Demande envoyée.", "#friend-notice");
    } catch (error) {
      showNotice(error.message, "#friend-notice");
    }
  });
  app.querySelectorAll("[data-accept]").forEach((button) => button.addEventListener("click", async () => {
    try {
      await api(`/api/friends/${button.dataset.accept}/accept`, { method: "POST", body: "{}" });
      await renderDashboard();
    } catch (error) {
      showNotice(error.message, "#friend-notice");
    }
  }));
}

function friendListMarkup() {
  if (!friends.length) return `<div class="empty-state">Pas encore d’amis ici. Ajoute quelqu’un avec son pseudo pour l’inviter dans un salon privé.</div>`;
  return friends.map((friend) => {
    const accepted = friend.status === "accepted";
    const outgoing = friend.direction === "outgoing";
    return `<div class="friend-item"><div class="friend-person"><span class="avatar">${esc(initials(friend.username))}</span><div><strong>${esc(friend.username)}</strong><small>${accepted ? "Ami" : outgoing ? "Demande envoyée" : "Demande reçue"}</small></div></div>
      ${!accepted && !outgoing ? `<button class="secondary-btn" data-accept="${friend.id}">Accepter</button>` : ""}</div>`;
  }).join("");
}

async function openRoom(code) {
  roomEvents?.close();
  currentRoom = code.toUpperCase();
  const state = await api(`/api/rooms/${encodeURIComponent(currentRoom)}`);
  renderRoom(state);
  roomEvents = new EventSource(`/api/rooms/${encodeURIComponent(currentRoom)}/events`);
  roomEvents.onmessage = (event) => {
    try { renderRoom(JSON.parse(event.data)); } catch (error) { console.error("TwinDraw update error:", error); }
  };
  roomEvents.onerror = () => {
    const status = document.querySelector("#room-status");
    if (status) status.textContent = "Reconnexion en cours…";
  };
}

function renderRoom(state) {
  const { room, players, submissions } = state;
  const active = players.find((player) => player.username === room.activePlayer);
  const hasCanvas = room.status === "playing" && room.mode === "draw" && room.isMyTurn;
  const isGuess = room.status === "playing" && room.mode === "guess" && room.isMyTurn;
  const statusText = room.status === "waiting" ? "En attente des joueurs" : room.status === "finished" ? "Partie terminée !" : "Partie en cours";
  app.innerHTML = `<div class="room-top">
      <div class="room-heading"><button id="back-dashboard" class="back-btn" aria-label="Retour">←</button><div><p class="eyebrow">TwinDraw · ${room.isPrivate ? "Partie privée" : "Partie publique"}</p><h1>${room.status === "finished" ? "Bien joué !" : "À toi de jouer"}</h1><p id="room-status" class="room-meta">${statusText} · ${esc(languageNames[room.language] || room.language)}</p></div></div>
      <button id="leave-room" class="quiet-btn">Quitter</button>
    </div>
    <div class="room-layout">
      <section class="card play-card">
        ${room.status === "waiting" ? `<div class="waiting-state"><span class="waiting-emoji">🎨</span><h2>Le salon est prêt</h2><p>${room.isPrivate ? "Partage le code avec tes amis. Les bots ne peuvent pas rejoindre cette partie." : "On cherche des joueurs qui parlent la même langue. Des bots rejoindront la partie si besoin."}</p>${room.isHost && room.playerCount >= 2 ? `<button id="start-game" class="primary-btn" style="margin-top:18px">Lancer la partie</button>` : `<span class="muted small" style="margin-top:16px">${room.playerCount}/${room.maxPlayers} joueurs · Code : <strong>${esc(room.code)}</strong></span>`}</div>`
          : room.status === "finished" ? `<div class="waiting-state"><span class="waiting-emoji">✨</span><h2>La chaîne est complète !</h2><p>Regarde comment les dessins et les devinettes ont transformé l’idée de départ.</p></div>`
            : hasCanvas ? `<div class="turn-banner"><span class="turn-kind">À toi de dessiner</span><span class="muted small">Étape ${room.steps + 1}</span></div><p class="turn-prompt">${esc(room.prompt)}</p>
              <div class="canvas-wrap"><canvas id="draw-canvas" width="900" height="540" aria-label="Zone de dessin"></canvas></div>
              <div class="canvas-tools"><div class="tool-group"><button class="color-dot selected" data-color="#292439" style="background:#292439" aria-label="Noir"></button><button class="color-dot" data-color="#7654db" style="background:#7654db" aria-label="Violet"></button><button class="color-dot" data-color="#ff956f" style="background:#ff956f" aria-label="Orange"></button><button class="color-dot" data-color="#56a679" style="background:#56a679" aria-label="Vert"></button><button id="clear-canvas" class="quiet-btn">Effacer</button></div><button id="send-drawing" class="primary-btn">Envoyer le dessin →</button></div><p id="play-notice" class="notice" role="status"></p>`
              : isGuess ? `<div class="turn-banner"><span class="turn-kind">À toi de deviner</span><span class="muted small">Étape ${room.steps + 1}</span></div><p class="muted small">Qu’est-ce que tu vois dans ce dessin ?</p><img class="guess-image" src="${esc(room.image)}" alt="Dessin à deviner"><form id="guess-form" class="guess-form"><input name="text" maxlength="160" required placeholder="Écris ce que tu penses voir…"><button class="primary-btn">Envoyer →</button></form><p id="play-notice" class="notice" role="status"></p>`
              : `<div class="waiting-state"><span class="waiting-emoji">${room.mode === "draw" ? "✏️" : "👀"}</span><h2>Au tour de ${esc(room.activePlayer || "un joueur")}</h2><p>${room.mode === "draw" ? "Il dessine la phrase. La suite arrive juste après !" : "Il devine ce que représente le dessin."}</p></div>`}
      </section>
      <aside class="room-side">
        <section class="card"><div class="card-title-row"><h2>Joueurs</h2><span class="muted small">${players.length}/${room.maxPlayers}</span></div><div class="player-list">${players.map((player) => `<div class="player-line ${room.status === "playing" && player.username === room.activePlayer ? "active" : ""}"><span class="avatar">${esc(initials(player.username))}</span><strong>${esc(player.username)}${player.id === currentUser.id ? " (toi)" : ""}</strong>${player.isBot ? `<span class="bot-tag">BOT</span>` : ""}</div>`).join("")}</div></section>
        <section class="card"><div class="card-title-row"><h2>Code du salon</h2><span class="muted small">${room.isPrivate ? "Privé" : "Public"}</span></div><p class="muted small">Partage ce code avec les joueurs que tu veux inviter.</p><div class="room-code"><strong>${esc(room.code)}</strong><button id="copy-code" class="quiet-btn">Copier</button></div></section>
        <section class="card history-card"><div class="card-title-row"><h2>La chaîne</h2><span class="muted small">${submissions.length} étape(s)</span></div><div class="history-list">${submissions.length ? submissions.map((item) => `<div class="history-item"><div class="history-head">${esc(item.playerName)} · ${item.mode === "draw" ? "dessin" : "devinette"}</div>${item.mode === "draw" ? `<img src="${esc(item.image)}" alt="Dessin de ${esc(item.playerName)}">` : `<p>${esc(item.text)}</p>`}</div>`).join("") : `<div class="empty-state">Les dessins et devinettes apparaîtront ici.</div>`}</div></section>
      </aside>
    </div>`;

  const leaveRoom = async () => {
    try {
      await api(`/api/rooms/${encodeURIComponent(room.code)}/leave`, { method: "POST", body: "{}" });
    } catch (error) {
      return showNotice(error.message, "#room-status");
    }
    roomEvents?.close();
    currentRoom = null;
    renderDashboard();
  };
  document.querySelector("#back-dashboard").addEventListener("click", leaveRoom);
  document.querySelector("#leave-room").addEventListener("click", leaveRoom);
  document.querySelector("#copy-code").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      document.querySelector("#copy-code").textContent = "Copié !";
    } catch {
      showNotice(`Code du salon : ${room.code}`, "#room-status");
    }
  });
  document.querySelector("#start-game")?.addEventListener("click", async () => {
    try { await api(`/api/rooms/${encodeURIComponent(room.code)}/start`, { method: "POST", body: "{}" }); }
    catch (error) { showNotice(error.message, "#room-status"); }
  });
  if (hasCanvas) setupCanvas();
  document.querySelector("#guess-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = new FormData(event.currentTarget).get("text");
    try {
      await api(`/api/rooms/${encodeURIComponent(room.code)}/turn`, { method: "POST", body: JSON.stringify({ text }) });
    } catch (error) { showNotice(error.message, "#play-notice"); }
  });
}

function setupCanvas() {
  const canvas = document.querySelector("#draw-canvas");
  const context = canvas.getContext("2d");
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = 7;
  context.strokeStyle = "#292439";
  let drawing = false;
  const point = (event) => {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height };
  };
  canvas.addEventListener("pointerdown", (event) => {
    drawing = true;
    canvas.setPointerCapture(event.pointerId);
    const { x, y } = point(event);
    context.beginPath();
    context.moveTo(x, y);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drawing) return;
    const { x, y } = point(event);
    context.lineTo(x, y);
    context.stroke();
  });
  canvas.addEventListener("pointerup", () => { drawing = false; });
  canvas.addEventListener("pointercancel", () => { drawing = false; });
  document.querySelectorAll("[data-color]").forEach((button) => button.addEventListener("click", () => {
    context.strokeStyle = button.dataset.color;
    document.querySelectorAll("[data-color]").forEach((dot) => dot.classList.toggle("selected", dot === button));
  }));
  document.querySelector("#clear-canvas").addEventListener("click", () => context.clearRect(0, 0, canvas.width, canvas.height));
  document.querySelector("#send-drawing").addEventListener("click", async () => {
    try {
      const image = canvas.toDataURL("image/png");
      await api(`/api/rooms/${encodeURIComponent(currentRoom)}/turn`, { method: "POST", body: JSON.stringify({ image }) });
    } catch (error) { showNotice(error.message, "#play-notice"); }
  });
}

boot();
