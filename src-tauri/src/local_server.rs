// Local control server.
//
// A tiny HTTP server so that OBS overlays, the Stream Deck plugin and the
// light / Discord scripts can read rig state and send commands with ZERO cloud
// requests. By default it is bound to 127.0.0.1 and serves tools on the SAME
// machine as the desktop app; localhost has no egress cost, so a reader can
// poll it as fast as it likes.
//
// It also doubles as a LAN *relay* for phones (the "forward to a computer"
// feature). A phone can't keep a server alive in the background, so instead it
// stays a client: it POSTs its rig state up to /ingest and long-polls
// /commands for anything coming back. The desktop then serves that phone's rig
// to the same localhost readers, which never have to change their URL. The LAN
// socket (0.0.0.0) is only opened while the user has turned the feature on; a
// plain desktop user is never exposed on the network.
//
// Security posture:
//   * GET /state is open. The rig's temperature is harmless to read, and
//     leaving it open keeps overlays zero-config (no key to paste).
//   * POST /command (from local scripts) requires the `lsk_` control token the
//     app shows in Advanced, so a random web page can't fire the heater.
//   * The phone endpoints (/ingest, /commands, /command-result) require a
//     per-phone `pdt_` token, handed out once by /pair in exchange for the
//     6-digit code the desktop shows during pairing.
//
// The rig's owner (the desktop webview, or a forwarding phone) runs the command
// rules in executor.ts, so this server is a bridge, not the brain:
//   * state is pushed in via `local_publish_state` (desktop) or POST /ingest
//     (phone); GET /state serves the last push;
//   * an incoming POST /command is handed to whoever owns the rig — the webview
//     via a `local:command` event, or a forwarding phone via the /commands long
//     poll — run through the exact same executor.ts rules, and answered back.

use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tiny_http::{Header, Method, Request, Response, Server};
use uuid::Uuid;

use mdns_sd::{ServiceDaemon, ServiceInfo};

/// The mDNS service type a phone browses for to find this computer.
const MDNS_SERVICE: &str = "_skrunkrig._tcp.local.";

/// Fixed so overlays can hard-code `http://127.0.0.1:8787/state` with no setup.
pub const PORT: u16 = 8787;

/// How long a POST /command waits for the rig's owner to answer before giving
/// up. Matches the cloud claim window: a command older than this is stale.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(6);

/// A rig counts as online only if state was pushed this recently. Mirrors
/// part33's 10s staleness window so /state behaves like remote_read_state.
const FRESH_WINDOW: Duration = Duration::from_secs(10);

/// How long the phone's `GET /commands` long poll is held open before it
/// returns empty and the phone immediately reopens it. Short enough that a
/// paused/closed phone is noticed quickly, long enough that reopening is rare.
const LONGPOLL_HOLD: Duration = Duration::from_secs(25);

/// How long a pairing code stays valid after the desktop shows it.
const PAIR_CODE_TTL: Duration = Duration::from_secs(180);

/// Correlates a POST /command with the owner's reply; unique per process.
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Count of real caller requests served this run (reads + commands + phone
/// ingest/long-poll). Shown next to "unlimited"; the app's own Tauri pushes are
/// not counted.
static CALLS: AtomicU64 = AtomicU64::new(0);

struct StateHold {
    enabled: bool,
    state: Option<Value>,
    updated_at: String,
    last_push: Option<Instant>,
    /// Whether the last push came over the network from a forwarding phone
    /// (true) or from this desktop's own webview (false).
    from_phone: bool,
}

/// A pairing code the desktop is currently showing, with its expiry.
struct PairCode {
    code: String,
    expires: Instant,
}

struct Inner {
    state: Mutex<StateHold>,
    /// The `lsk_` control token for local POST /command. Empty until the app
    /// configures it; control is refused while empty.
    token: Mutex<String>,
    /// Commands waiting for the owner's answer, keyed by request id. Used by
    /// both the webview path (`local_command_result`) and the phone path
    /// (POST /command-result).
    pending: Mutex<HashMap<String, Sender<Value>>>,

    /// Extra listeners bound to this machine's LAN IPs while "forward to a
    /// computer" is on. The localhost server is separate and always running, so
    /// toggling these never disturbs scripts on 127.0.0.1. `unblock()` on each
    /// stops it.
    lan_servers: Mutex<Vec<Arc<Server>>>,

    /// The pairing code currently shown on the desktop, if any.
    pair: Mutex<Option<PairCode>>,
    /// Paired phones: device token -> the name the phone gave itself.
    devices: Mutex<HashMap<String, String>>,
    /// Commands waiting for a forwarding phone to pick up on its long poll.
    cmd_queue: Mutex<VecDeque<Value>>,

    /// Stable identity the phone remembers this computer by, and the friendly
    /// name shown on the phone. Derived from the hostname so it survives
    /// restarts and DHCP changes without any persistence.
    pc_id: String,
    pc_name: String,

    /// The mDNS advertiser, running only while LAN mode is on, and the
    /// registered service fullname so it can be unregistered.
    mdns: Mutex<Option<ServiceDaemon>>,
    mdns_fullname: Mutex<Option<String>>,
}

impl Inner {
    fn set_state(&self, enabled: bool, state: Value, updated_at: String, from_phone: bool) {
        let mut h = self.state.lock().unwrap();
        h.enabled = enabled;
        h.state = if state.is_null() { None } else { Some(state) };
        h.updated_at = updated_at;
        h.last_push = Some(Instant::now());
        h.from_phone = from_phone;
    }

    /// True when a forwarding phone is the live source of state, i.e. its last
    /// ingest is still fresh. Decides where an incoming command is routed.
    fn phone_active(&self) -> bool {
        let h = self.state.lock().unwrap();
        h.from_phone && h.last_push.map(|t| t.elapsed() < FRESH_WINDOW).unwrap_or(false)
    }

    /// The same envelope shape as remote_read_state, so a reader only has to
    /// swap the URL and drop the API key to go local.
    fn envelope(&self) -> Value {
        let h = self.state.lock().unwrap();
        let fresh = h.last_push.map(|t| t.elapsed() < FRESH_WINDOW).unwrap_or(false);
        let online = h.enabled && fresh && h.state.is_some();
        let updated_at = if h.updated_at.is_empty() {
            Value::Null
        } else {
            Value::String(h.updated_at.clone())
        };
        let state = if online {
            h.state.clone().unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        json!({
            "online": online,
            "remote_enabled": h.enabled,
            "updated_at": updated_at,
            "state": state,
        })
    }

    /// Generate a fresh 6-digit pairing code, store it with its TTL, and return
    /// it for the desktop UI to display. Replaces any code already showing.
    fn new_pair_code(&self) -> String {
        let n = (Uuid::new_v4().as_u128() % 1_000_000) as u32;
        let code = format!("{n:06}");
        *self.pair.lock().unwrap() = Some(PairCode {
            code: code.clone(),
            expires: Instant::now() + PAIR_CODE_TTL,
        });
        code
    }

    /// Check a code against the one on screen. On a match, consume it (codes are
    /// one use) and hand back a new device token for the phone.
    fn redeem_pair(&self, code: &str, name: &str) -> Option<String> {
        {
            let mut p = self.pair.lock().unwrap();
            match p.as_ref() {
                Some(pc) if pc.code == code && pc.expires > Instant::now() => {}
                _ => return None,
            }
            *p = None; // one use, win or lose it's spent on a correct match
        }
        let token = format!("pdt_{}", Uuid::new_v4().simple());
        let name = if name.trim().is_empty() { "a phone" } else { name.trim() };
        self.devices
            .lock()
            .unwrap()
            .insert(token.clone(), name.to_string());
        Some(token)
    }

    fn device_ok(&self, token: &str) -> bool {
        !token.is_empty() && self.devices.lock().unwrap().contains_key(token)
    }

    /// Advertise this computer over mDNS so a phone can find it without a typed
    /// IP. Called when LAN mode turns on. No-op if already advertising or if no
    /// non-loopback interface is available. Best-effort: discovery failing just
    /// means the phone falls back to a manual IP, so every error is swallowed.
    fn start_advertising(&self) {
        if self.mdns.lock().unwrap().is_some() {
            return;
        }
        let ips = local_ipv4s();
        if ips.is_empty() {
            return; // nothing to announce on
        }
        let addr_str = ips.iter().map(|a| a.to_string()).collect::<Vec<_>>().join(",");
        let daemon = match ServiceDaemon::new() {
            Ok(d) => d,
            Err(e) => {
                eprintln!("mdns: couldn't start: {e}");
                return;
            }
        };
        let host = format!("{}.local.", slug(&self.pc_name));
        let mut props = HashMap::new();
        props.insert("pc_id".to_string(), self.pc_id.clone());
        props.insert("pc_name".to_string(), self.pc_name.clone());
        let info = match ServiceInfo::new(MDNS_SERVICE, &self.pc_name, &host, addr_str, PORT, props) {
            Ok(i) => i,
            Err(e) => {
                eprintln!("mdns: bad service info: {e}");
                return;
            }
        };
        let fullname = info.get_fullname().to_string();
        if let Err(e) = daemon.register(info) {
            eprintln!("mdns: register failed: {e}");
            return;
        }
        *self.mdns_fullname.lock().unwrap() = Some(fullname);
        *self.mdns.lock().unwrap() = Some(daemon);
    }

    /// Stop advertising. Called when LAN mode turns off.
    fn stop_advertising(&self) {
        let name = self.mdns_fullname.lock().unwrap().take();
        let daemon = self.mdns.lock().unwrap().take();
        if let Some(d) = daemon {
            if let Some(n) = name {
                let _ = d.unregister(&n);
            }
            let _ = d.shutdown();
        }
    }
}

/// Non-loopback IPv4 addresses of this machine, to announce in the mDNS record.
fn local_ipv4s() -> Vec<std::net::Ipv4Addr> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| !i.is_loopback())
        .filter_map(|i| match i.ip() {
            std::net::IpAddr::V4(v4) => Some(v4),
            std::net::IpAddr::V6(_) => None,
        })
        .collect()
}

pub struct LocalServer {
    inner: Arc<Inner>,
}

impl LocalServer {
    pub fn new(app: AppHandle) -> Self {
        let pc_name = hostname();
        // Stable id from the hostname, so a phone re-finds the same computer
        // across restarts and DHCP changes. The device token is what actually
        // authorizes; this is only identity for matching and display.
        let pc_id = format!("pc_{}", slug(&pc_name));
        let inner = Arc::new(Inner {
            state: Mutex::new(StateHold {
                enabled: false,
                state: None,
                updated_at: String::new(),
                last_push: None,
                from_phone: false,
            }),
            token: Mutex::new(String::new()),
            pending: Mutex::new(HashMap::new()),
            lan_servers: Mutex::new(Vec::new()),
            pair: Mutex::new(None),
            devices: Mutex::new(HashMap::new()),
            cmd_queue: Mutex::new(VecDeque::new()),
            pc_id,
            pc_name,
            mdns: Mutex::new(None),
            mdns_fullname: Mutex::new(None),
        });
        // The localhost server runs for the whole session and is never rebound,
        // so scripts on 127.0.0.1 are unaffected by the forward-to-a-computer
        // feature. LAN listeners (start_lan) are separate sockets.
        {
            let inner = inner.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                serve_forever(SocketAddr::from(([127, 0, 0, 1], PORT)), inner, app)
            });
        }
        LocalServer { inner }
    }
}

/// Serve on one fixed address forever. Used for the always-on localhost
/// listener, which must never be rebound or stopped — scripts depend on it.
/// `incoming_requests()` only ends on a socket error, so on the rare error we
/// rebind the same address rather than giving up.
fn serve_forever(addr: SocketAddr, inner: Arc<Inner>, app: AppHandle) {
    loop {
        let server = match Server::http(addr) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("local server: could not bind {addr}: {e}");
                std::thread::sleep(Duration::from_secs(2));
                continue;
            }
        };
        for req in server.incoming_requests() {
            // One thread per request: a POST /command blocks up to
            // COMMAND_TIMEOUT and a long poll holds for LONGPOLL_HOLD, neither
            // of which may stall overlays reading /state.
            let inner = inner.clone();
            let app = app.clone();
            std::thread::spawn(move || handle(req, inner, app));
        }
    }
}

/// Open LAN listeners (one per interface IP) and start mDNS, so a phone can
/// reach this computer. Separate sockets from the localhost server, so this
/// never disturbs scripts on 127.0.0.1. Binding a LAN IP is what triggers the
/// OS firewall prompt, which is why it only happens when the user opts in.
fn start_lan(inner: Arc<Inner>, app: AppHandle) {
    let mut servers = inner.lan_servers.lock().unwrap();
    if !servers.is_empty() {
        return; // already on
    }
    for ip in local_ipv4s() {
        let addr = SocketAddr::new(IpAddr::V4(ip), PORT);
        match Server::http(addr) {
            Ok(s) => {
                let s = Arc::new(s);
                servers.push(s.clone());
                let inner = inner.clone();
                let app = app.clone();
                std::thread::spawn(move || {
                    for req in s.incoming_requests() {
                        let inner = inner.clone();
                        let app = app.clone();
                        std::thread::spawn(move || handle(req, inner, app));
                    }
                });
            }
            Err(e) => eprintln!("local server: could not bind LAN {addr}: {e}"),
        }
    }
    drop(servers);
    inner.start_advertising();
}

/// Stop the LAN listeners and mDNS. The localhost server keeps running.
fn stop_lan(inner: &Inner) {
    for s in inner.lan_servers.lock().unwrap().drain(..) {
        s.unblock();
    }
    inner.stop_advertising();
}

fn query_param<'a>(url: &'a str, key: &str) -> Option<&'a str> {
    let q = url.split_once('?')?.1;
    q.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        if k == key {
            Some(v)
        } else {
            None
        }
    })
}

fn body_json(req: &mut Request) -> Value {
    let mut buf = String::new();
    let _ = req.as_reader().read_to_string(&mut buf);
    serde_json::from_str(&buf).unwrap_or(Value::Null)
}

fn handle(mut req: Request, inner: Arc<Inner>, app: AppHandle) {
    let method = req.method().clone();
    let url = req.url().to_string();
    let path = url.split('?').next().unwrap_or("");

    if method == Method::Options {
        let _ = req.respond(cors(Response::empty(204u16)));
        return;
    }

    // ---- open read: the rig's current state (localhost readers + the phone's
    // own confirmation). No token.
    if method == Method::Get && path == "/state" {
        CALLS.fetch_add(1, Ordering::Relaxed);
        let _ = req.respond(json_resp(200, &inner.envelope()));
        return;
    }

    // ---- pairing: trade the 6-digit code for a device token.
    if method == Method::Post && path == "/pair" {
        CALLS.fetch_add(1, Ordering::Relaxed);
        let parsed = body_json(&mut req);
        let code = parsed.get("code").and_then(|v| v.as_str()).unwrap_or("");
        let name = parsed.get("name").and_then(|v| v.as_str()).unwrap_or("");
        match inner.redeem_pair(code, name) {
            Some(token) => {
                let _ = req.respond(json_resp(
                    200,
                    &json!({ "token": token, "pc_id": inner.pc_id, "pc_name": inner.pc_name }),
                ));
            }
            None => {
                let _ = req.respond(json_resp(
                    401,
                    &json!({ "error": "that code didn't match, check the computer and try again" }),
                ));
            }
        }
        return;
    }

    // ---- phone pushes its rig state up.
    if method == Method::Post && path == "/ingest" {
        CALLS.fetch_add(1, Ordering::Relaxed);
        let parsed = body_json(&mut req);
        let token = parsed.get("token").and_then(|v| v.as_str()).unwrap_or("");
        if !inner.device_ok(token) {
            let _ = req.respond(json_resp(401, &json!({ "error": "unknown device" })));
            return;
        }
        let enabled = parsed.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
        let state = parsed.get("state").cloned().unwrap_or(Value::Null);
        let updated_at = parsed
            .get("updated_at")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_default();
        inner.set_state(enabled, state, updated_at, true);
        let _ = req.respond(json_resp(200, &json!({ "ok": true })));
        return;
    }

    // ---- phone long-polls for commands coming down.
    if method == Method::Get && path == "/commands" {
        CALLS.fetch_add(1, Ordering::Relaxed);
        let token = query_param(&url, "token").unwrap_or("");
        if !inner.device_ok(token) {
            let _ = req.respond(json_resp(401, &json!({ "error": "unknown device" })));
            return;
        }
        let deadline = Instant::now() + LONGPOLL_HOLD;
        loop {
            if let Some(cmd) = inner.cmd_queue.lock().unwrap().pop_front() {
                let _ = req.respond(json_resp(200, &cmd));
                return;
            }
            if Instant::now() >= deadline {
                let _ = req.respond(json_resp(200, &json!({})));
                return;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    // ---- phone returns a command's result.
    if method == Method::Post && path == "/command-result" {
        let parsed = body_json(&mut req);
        let token = parsed.get("token").and_then(|v| v.as_str()).unwrap_or("");
        if !inner.device_ok(token) {
            let _ = req.respond(json_resp(401, &json!({ "error": "unknown device" })));
            return;
        }
        let id = parsed.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let result = parsed.get("result").cloned().unwrap_or(Value::Null);
        if let Some(tx) = inner.pending.lock().unwrap().remove(id) {
            let _ = tx.send(result);
        }
        let _ = req.respond(json_resp(200, &json!({ "ok": true })));
        return;
    }

    // ---- local scripts send a command (OBS, Stream Deck, light scripts).
    // Routed to whoever owns the rig: a forwarding phone if one is live,
    // otherwise this desktop's webview.
    if method == Method::Post && path == "/command" {
        CALLS.fetch_add(1, Ordering::Relaxed);
        let parsed = body_json(&mut req);
        let token = parsed.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();

        let ok_token = {
            let t = inner.token.lock().unwrap();
            !t.is_empty() && *t == token
        };
        if !ok_token {
            let _ = req.respond(json_resp(401, &json!({ "error": "bad or missing local token" })));
            return;
        }

        let action = parsed.get("action").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if action.is_empty() {
            let _ = req.respond(json_resp(400, &json!({ "error": "no action" })));
            return;
        }
        let args = parsed.get("args").cloned().unwrap_or_else(|| json!({}));

        let id = format!("c{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = channel::<Value>();
        inner.pending.lock().unwrap().insert(id.clone(), tx);

        let envelope = json!({ "id": id, "action": action, "args": args });
        if inner.phone_active() {
            // Hand it to the forwarding phone's long poll.
            inner.cmd_queue.lock().unwrap().push_back(envelope);
        } else {
            // Hand it to this desktop's webview.
            let _ = app.emit("local:command", envelope);
        }

        let answer = rx.recv_timeout(COMMAND_TIMEOUT);
        inner.pending.lock().unwrap().remove(&id);
        match answer {
            Ok(v) => {
                let _ = req.respond(json_resp(200, &v));
            }
            Err(_) => {
                let _ = req.respond(json_resp(
                    504,
                    &json!({ "ok": false, "error": "the rig didn't answer (app not running, or the rig isn't connected)" }),
                ));
            }
        }
        return;
    }

    let _ = req.respond(json_resp(404, &json!({ "error": "not found" })));
}

/// COMPUTERNAME on Windows, HOSTNAME elsewhere, with a plain fallback. Only used
/// for display and the stable id, so an approximate name is fine.
fn hostname() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .or_else(|| std::env::var("HOSTNAME").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "This computer".to_string())
}

/// Lowercase, keep only a-z0-9, for a stable id derived from the hostname.
fn slug(s: &str) -> String {
    let out: String = s
        .chars()
        .filter_map(|c| {
            if c.is_ascii_alphanumeric() {
                Some(c.to_ascii_lowercase())
            } else {
                None
            }
        })
        .collect();
    if out.is_empty() {
        "computer".to_string()
    } else {
        out
    }
}

fn cors<R: Read>(resp: Response<R>) -> Response<R> {
    resp.with_header(Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]).unwrap())
        .with_header(Header::from_bytes(&b"Access-Control-Allow-Headers"[..], &b"content-type, x-local-token"[..]).unwrap())
        .with_header(Header::from_bytes(&b"Access-Control-Allow-Methods"[..], &b"GET, POST, OPTIONS"[..]).unwrap())
}

fn json_resp(status: u16, body: &Value) -> Response<std::io::Cursor<Vec<u8>>> {
    let data = serde_json::to_vec(body).unwrap_or_default();
    cors(Response::from_data(data).with_status_code(status))
        .with_header(Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap())
}

#[tauri::command]
pub fn local_publish_state(
    server: tauri::State<'_, LocalServer>,
    enabled: bool,
    state: Value,
    updated_at: String,
) {
    // The desktop's own webview is the source here (not a phone).
    server.inner.set_state(enabled, state, updated_at, false);
}

#[tauri::command]
pub fn local_configure(server: tauri::State<'_, LocalServer>, token: String) {
    *server.inner.token.lock().unwrap() = token;
}

#[tauri::command]
pub fn local_call_count() -> u64 {
    CALLS.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn local_command_result(server: tauri::State<'_, LocalServer>, id: String, result: Value) {
    if let Some(tx) = server.inner.pending.lock().unwrap().remove(&id) {
        let _ = tx.send(result);
    }
}

/// Open or close the LAN listeners (and mDNS) at runtime. The localhost server
/// is untouched either way, so scripts on 127.0.0.1 keep working.
#[tauri::command]
pub fn local_set_lan(app: AppHandle, server: tauri::State<'_, LocalServer>, enabled: bool) {
    if enabled {
        start_lan(server.inner.clone(), app);
    } else {
        stop_lan(&server.inner);
    }
}

/// Make a fresh 6-digit pairing code for the desktop to display while pairing.
#[tauri::command]
pub fn local_new_pair_code(server: tauri::State<'_, LocalServer>) -> String {
    server.inner.new_pair_code()
}

/// This computer's identity and its LAN address, for the desktop UI to show
/// during pairing (the phone types the ip/port, or finds it via mDNS).
#[tauri::command]
pub fn local_pc_identity(server: tauri::State<'_, LocalServer>) -> Value {
    let ip = local_ipv4s().first().map(|a| a.to_string()).unwrap_or_default();
    json!({ "id": server.inner.pc_id, "name": server.inner.pc_name, "ip": ip, "port": PORT })
}

/// Names of the phones currently paired, for the desktop to show / manage.
#[tauri::command]
pub fn local_paired_devices(server: tauri::State<'_, LocalServer>) -> Vec<String> {
    server.inner.devices.lock().unwrap().values().cloned().collect()
}
