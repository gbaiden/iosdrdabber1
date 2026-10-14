// Tiny property inspector helper: talks to Stream Deck over its websocket.
// The API key is a global setting, so it's pasted once and every key uses it.
let ws, uuid, actionSettings = {};
const onGlobal = [];
window.pi = {
  setGlobal(settings) { ws?.send(JSON.stringify({ event: "setGlobalSettings", context: uuid, payload: settings })); },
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
    if (msg.event === "didReceiveGlobalSettings") onGlobal.forEach((fn) => fn(msg.payload.settings || {}));
  };
};

// The key field, shared by both inspectors.
window.addEventListener("DOMContentLoaded", () => {
  const key = document.getElementById("apiKey");
  const show = document.getElementById("showKey");
  const note = document.getElementById("keyNote");
  pi.onGlobal((g) => { if (document.activeElement !== key) key.value = g.apiKey || ""; check(); });
  const check = () => {
    const v = key.value.trim();
    note.textContent = !v ? "Paste your key from the app: Social > Profile > Advanced."
      : /^skr_[A-Za-z0-9]{20,64}$/.test(v) ? "Saved. Every Skrunk key on your deck uses it."
      : "That doesn't look like a key. It starts with skr_.";
  };
  key.addEventListener("change", () => { pi.setGlobal({ apiKey: key.value.trim() }); check(); });
  key.addEventListener("input", check);
  show.addEventListener("click", () => { key.type = key.type === "password" ? "text" : "password"; show.textContent = key.type === "password" ? "Show" : "Hide"; });
});
