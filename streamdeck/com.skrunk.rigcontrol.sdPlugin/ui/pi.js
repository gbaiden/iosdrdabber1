// Tiny property inspector helper: talks to Stream Deck over its websocket.
// The key, local toggle and local token are global settings, so they're set
// once and every key on the deck uses them.
let ws, uuid, actionSettings = {};
let currentGlobal = {};
const onGlobal = [];
window.pi = {
  setGlobal(settings) { ws?.send(JSON.stringify({ event: "setGlobalSettings", context: uuid, payload: settings })); },
  // Merge a patch into the known global settings so one field doesn't wipe another.
  saveGlobal(patch) { currentGlobal = { ...currentGlobal, ...patch }; this.setGlobal(currentGlobal); },
  setSettings(settings) { actionSettings = settings; ws?.send(JSON.stringify({ event: "setSettings", context: uuid, payload: settings })); },
  onGlobal(fn) { onGlobal.push(fn); },
  get settings() { return actionSettings; },
};
window.connectElgatoStreamDeckSocket = (port, inUuid, registerEvent, _info, actionInfo) => {
  uuid = inUuid;
  try { actionSettings = JSON.parse(actionInfo).payload.settings || {}; } catch { actionSettings = {}; }
  window.dispatchEvent(new Event("pi-settings"));
  ws = new WebSocket("ws://127.0.0.1:" + port);
  ws.onopen = () => {
    ws.send(JSON.stringify({ event: registerEvent, uuid }));
    ws.send(JSON.stringify({ event: "getGlobalSettings", context: uuid }));
  };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.event === "didReceiveGlobalSettings") {
      currentGlobal = msg.payload.settings || {};
      onGlobal.forEach((fn) => fn(currentGlobal));
    }
  };
};

// The key, local toggle and token fields, shared by both inspectors.
window.addEventListener("DOMContentLoaded", () => {
  const key = document.getElementById("apiKey");
  const show = document.getElementById("showKey");
  const note = document.getElementById("keyNote");
  const localOn = document.getElementById("localOn");
  const localToken = document.getElementById("localToken");
  const localRow = document.getElementById("localTokenRow");
  const localNote = document.getElementById("localNote");

  const check = () => {
    const v = key.value.trim();
    note.textContent = !v ? "Paste your key from the app: Social > Profile > Advanced."
      : /^skr_[A-Za-z0-9]{20,64}$/.test(v) ? "Saved. Every Skrunk key on your deck uses it."
      : "That doesn't look like a key. It starts with skr_.";
  };
  const updateLocal = () => {
    const on = !!(localOn && localOn.checked);
    if (localRow) localRow.style.display = on ? "" : "none";
    if (localNote) localNote.textContent = on
      ? "Reads the desktop app on 127.0.0.1, no key needed. The token (app: Advanced) is only for firing."
      : "";
  };

  pi.onGlobal((g) => {
    if (document.activeElement !== key) key.value = g.apiKey || "";
    if (localOn) localOn.checked = !!g.local;
    if (localToken && document.activeElement !== localToken) localToken.value = g.localToken || "";
    updateLocal();
    check();
  });

  key.addEventListener("change", () => { pi.saveGlobal({ apiKey: key.value.trim() }); check(); });
  key.addEventListener("input", check);
  show.addEventListener("click", () => { key.type = key.type === "password" ? "text" : "password"; show.textContent = key.type === "password" ? "Show" : "Hide"; });

  if (localOn) localOn.addEventListener("change", () => { pi.saveGlobal({ local: localOn.checked }); updateLocal(); });
  if (localToken) localToken.addEventListener("change", () => { pi.saveGlobal({ localToken: localToken.value.trim() }); });
});
