// Local control server.
//
// A tiny HTTP server so that OBS overlays, the Stream Deck plugin and the
// light / Discord scripts can read rig state and send commands with ZERO cloud
// requests. It is bound to 127.0.0.1 and serves tools on the SAME machine as
// the desktop app; localhost has no egress cost, so a reader can poll it as
// fast as it likes.
//
// Security posture:
//   * GET /state is open. The rig's temperature is harmless to read, and
//     leaving it open keeps overlays zero-config (no key to paste).
//   * POST /command (from local scripts) requires the `lsk_` control token the
//     app shows in Advanced, so a random web page can't fire the heater.
//
// The desktop webview runs the command rules in executor.ts, so this server is
// a bridge, not the brain:
//   * state is pushed in via `local_publish_state`; GET /state serves the last
//     push;
//   * an incoming POST /command is handed to the webview via a `local:command`
//     event, run through the exact same executor.ts rules, and answered back.

use std::collections::HashMap;
use std::io::Read;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tiny_http::{Header, Method, Request, Response, Server};

/// Fixed so overlays can hard-code `http://127.0.0.1:8787/state` with no setup.
pub const PORT: u16 = 8787;

/// How long a POST /command waits for the rig's owner to answer before giving
/// up. Matches the cloud claim window: a command older than this is stale.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(6);

/// A rig counts as online only if state was pushed this recently. Mirrors
/// part33's 10s staleness window so /state behaves like remote_read_state.
const FRESH_WINDOW: Duration = Duration::from_secs(10);

/// Correlates a POST /command with the owner's reply; unique per process.
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Count of real caller requests served this run (reads + commands). Shown next
/// to "unlimited"; the app's own Tauri pushes are not counted.
static CALLS: AtomicU64 = AtomicU64::new(0);

struct StateHold {
    enabled: bool,
    state: Option<Value>,
    updated_at: String,
    last_push: Option<Instant>,
}

struct Inner {
    state: Mutex<StateHold>,
    /// The `lsk_` control token for local POST /command. Empty until the app
    /// configures it; control is refused while empty.
    token: Mutex<String>,
    /// Commands waiting for the owner's answer, keyed by request id.
    pending: Mutex<HashMap<String, Sender<Value>>>,
}

impl Inner {
    fn set_state(&self, enabled: bool, state: Value, updated_at: String) {
        let mut h = self.state.lock().unwrap();
        h.enabled = enabled;
        h.state = if state.is_null() { None } else { Some(state) };
        h.updated_at = updated_at;
        h.last_push = Some(Instant::now());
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
}

pub struct LocalServer {
    inner: Arc<Inner>,
}

impl LocalServer {
    pub fn new(app: AppHandle) -> Self {
        let inner = Arc::new(Inner {
            state: Mutex::new(StateHold {
                enabled: false,
                state: None,
                updated_at: String::new(),
                last_push: None,
            }),
            token: Mutex::new(String::new()),
            pending: Mutex::new(HashMap::new()),
        });
        // The localhost server runs for the whole session on 127.0.0.1.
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

/// Serve on one fixed address forever. `incoming_requests()` only ends on a
/// socket error, so on the rare error we rebind the same address rather than
/// giving up.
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
            // COMMAND_TIMEOUT, which must not stall overlays reading /state.
            let inner = inner.clone();
            let app = app.clone();
            std::thread::spawn(move || handle(req, inner, app));
        }
    }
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

    // ---- open read: the rig's current state. No token.
    if method == Method::Get && path == "/state" {
        CALLS.fetch_add(1, Ordering::Relaxed);
        let _ = req.respond(json_resp(200, &inner.envelope()));
        return;
    }

    // ---- local scripts send a command (OBS, Stream Deck, light scripts),
    // handed to this desktop's webview.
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
        let _ = app.emit("local:command", envelope);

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
    server.inner.set_state(enabled, state, updated_at);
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
