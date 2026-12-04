# Remote control API

Control your own Dr Dabber Switch 2 or Switch Go from Home Assistant, a
script, iOS Shortcuts, OBS, Stream Deck, anything that can make an HTTP
request.

Either way, the API never talks to the rig itself. It hands the command to
your app, and the app runs it through the same rules as its own buttons. So
the app has to be open, connected to the rig, with remote control switched on
(Social > Profile > Advanced).

## Two ways to connect: use Local for most things

There are two ways in, and **for most setups you want Local.**

**Local** talks straight to the desktop app on the same machine (or the same
network) over `http://127.0.0.1:8787`. No key, no account, no cloud. Reads
are free and as fast as you want (down to a few times a second), and nothing
touches the internet. This is the right choice for an OBS overlay, a stream
graph, a Stream Deck, a Home Assistant box on your LAN, or any script running
on the same computer as the app. If you can reach the machine running the app,
use Local.

**Cloud** routes through Supabase so you can reach your rig from anywhere, off
your network, with an API key. Use it only when you actually need to reach the
rig from somewhere else, an automation in the cloud, a phone far from home.
Cloud reads and commands are metered (500 a day), so it's built for the
occasional command, not a dashboard hammering it every second.

> Rule of thumb: **same machine or same network → Local. Somewhere else →
> Cloud.** An always-on overlay should almost never be on Cloud.

Both are off by default. Turn on the one you need in Social > Profile >
Advanced, where there are now two separate switches: **Local** and **Cloud**.

---

## Local (recommended)

Turn on **Local** in Social > Profile > Advanced. This is desktop only (the
Windows, Mac and Linux apps); it's the app's own built-in web server. Local is
still behind the same one time API unlock as Cloud.

The Advanced tab shows the address to use and a **local token** (copy button).
Reads need nothing; the token is only for sending commands.

### Reading state — no key

```sh
curl http://127.0.0.1:8787/state
```

Returns the same `{online, state, ...}` shape as the cloud `GET /v1/state`.
Read it as often as you like; it's your own machine.

For an overlay or any browser page in `tools/`, just add `?local=1` to the
URL instead of a key:

```
obs-cat.html?local=1
obs-temp-graph.html?local=1
remote-api-tester.html          (type 127.0.0.1 as the address)
```

`?local=1` **is** the "key" for local reads — there's nothing else to paste.
The overlay reads `http://127.0.0.1:8787/state` directly.

### Sending a command — token in the body

```sh
curl -X POST http://127.0.0.1:8787/command \
  -H "Content-Type: application/json" \
  -d '{"token":"lsk_yourlocaltoken","action":"set_temperature","args":{"temp":420}}'
```

The token goes in the JSON body, not a header. Actions, args and the
firing-locked rules are exactly the same as Cloud (see
[Actions](#actions)). On success you get `{"ok": true}`; on a refusal,
`{"ok": false, "error": "..."}` in the app's own words.

### Over the network

The server listens on the LAN too, so a phone or another box on the same
network can read `http://<the-app-machine's-ip>:8787/state` and send commands
the same way. Your rig, your network — there's no cloud in the middle.

---

## Cloud (reach it from anywhere)

Turn on **Cloud** in Social > Profile > Advanced, then make a key. Pick the
least it needs:

- **Read only**: state only.
- **Settings**: temps, modes, hold time, curves, lights, haptics, auto off,
  Advanced Stealth, and **Stop**. Can't start a session.
- **Settings + Fire**: all of that plus **start** and **+10**.

The key is shown once; only a hash is stored.

Base address: `https://<project>.supabase.co/functions/v1/rig-api`
Send the key as `Authorization: Bearer skr_...`.

| Call | What |
|------|------|
| `GET /v1/state` | `{online, remote_enabled, updated_at, state}`. `online` = the app reported recently. |
| `POST /v1/command` | `{"action": "...", "args": {...}}`, waits for the app and returns the result |
| `GET /v1/commands/{id}` | check a command later |
| `GET /v1/openapi.json` | machine readable description, no key needed |

### Reading state from the cloud without burning your quota

Two ways, both uncounted against the 500 a day:

**Live push (best).** The app pushes state over Supabase Realtime whenever
something changes, plus a heartbeat every 20s. Subscribe to your channel
instead of polling. Call `remote_channel` once with your key to get the
channel name (a token), then join `rig:<token>` and listen for `state` events.
This is what the overlays in `tools/` now do — an idle watched rig costs almost
nothing because nothing is sent while nothing changes. They fall back to a
database read only if the push goes quiet (about 25s).

**Database read.** `POST https://<project>.supabase.co/rest/v1/rpc/remote_read_state`
with `apikey: <anon key>` and body `{"p_key": "skr_..."}` returns the same
thing as `GET /v1/state`, straight from the database (`supabase/part33`). Use
it for a one-off read, or as the fallback when you're not set up for push.

**This path is throttled per account** (`supabase/part40`): at most one served
read every few seconds, plus a daily backstop. Go over and you get a small
`429` with a `retry_after` instead of the state — the read isn't served. Push
overlays never hit this (they read only on connect and the rare resync); a
tight poll loop will. That throttle is deliberate:

> If you find yourself reaching for a 1-second poll loop against the cloud,
> that's the signal to switch that thing to **Local** instead. Local has no
> limits; the cloud read path is capped on purpose.

### Actions

| Action | Key | Args | Refused when (same as the button) |
|--------|-----|------|-----------------------------------|
| `start` | fire | | already heating returns `already: true` |
| `add_time` | fire | | not heating, more than 80s left, or session at max |
| `quick_adjust` | fire | `direction` up/down | not heating, firmware older than SW2-261202, hold on, or already ±50 °F |
| `stop` | settings | | not heating returns `already: true` |
| `set_profile` | settings | `profile` 1-5 | mid-session |
| `set_temperature` | settings | `temp` 300-650 °F, `profile`? | mid-session, or that profile is on Custom |
| `set_mode` | settings | `mode` steady/ascent/descent/valley/hill/custom, `profile`? | mid-session |
| `set_hold_time` | settings | `seconds` 15-90, `profile`? | mid-session |
| `set_curve` | settings | `points` 2-6 of `{temp, time}`, `profile`? | mid-session; first time not 0, points under 1s apart, rise over 10 °F/s, fall over 3 °F/s |
| `set_light_mode` | settings | `mode` name or number | not on this rig's firmware |
| `set_brightness` | settings | `value` 0-100 | Advanced Stealth is on |
| `set_haptic` | settings | `enabled` | |
| `set_auto_off` | settings | `minutes` 0-60 | |
| `set_stealth` | settings | `enabled` | |

**While the rig is firing, `set_temperature`, `set_mode`, `set_curve`,
`set_hold_time` and `set_profile` are all refused, for every profile.** Only
`stop`, `add_time`, `quick_adjust`, lights, haptics, auto off and stealth work
mid-session. `quick_adjust` is the app's -/+ while firing: each call shifts the
running session 5 °F (the whole profile, Custom curves included), up to ±50 °F,
and the rig drops it when the session ends. State has `temp_offset` (°F, `null`
on firmware without quick adjust) and `added_time` (seconds added with
`add_time` or the app's +10 this session, 10 a press, 0 when not firing).
These rules are identical on Local and Cloud.

Every command also needs the rig connected and done loading, and is refused
while cleaning assist runs. Cleaning assist and renaming the rig are not in
the API.

### Responses to `POST /v1/command` (cloud)

| Status | Meaning |
|--------|---------|
| 200 | done; `result` is the rig's state afterwards |
| 202 | the app took it and is still working; poll `/v1/commands/{id}` |
| 400 | bad action or args |
| 401 | missing, wrong or deleted key |
| 403 | key scope too low |
| 409 | app not open with remote control on |
| 422 | the app refused it; `error` says why, in the same words as the app |
| 429 | rate limited, or the 500 a day are used up; see `Retry-After` |
| 504 | the app never picked it up within 6s; it was dropped, not queued |

### Cloud limits

- 500 API calls a day per account (commands and `GET /v1/state` together),
  reset at midnight UTC (`supabase/part34`). Push and the database read don't
  count against this.
- The database read (`remote_read_state`) is itself throttled per account
  (`supabase/part40`): ~one served read every few seconds and a daily backstop,
  with a tiny `429` past either. Use push or Local for anything faster.
- 30 commands a minute per key.
- 5 seconds between `start` commands per account.
- 10 live keys per account.
- A command not picked up within 6 seconds is marked expired and can never run
  later, so a phone coming back online doesn't replay old commands.
- The app shows a note at the top for every command it runs.
- The activity log keeps the last 15 minutes.

**Local has none of these call limits** — it's your own machine.

## Examples

Local command (no account):

```sh
curl -X POST http://127.0.0.1:8787/command \
  -H "Content-Type: application/json" \
  -d '{"token":"lsk_yourtoken","action":"set_temperature","args":{"temp":420}}'
```

Cloud command:

```sh
curl -X POST "$BASE/v1/command" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"action":"set_temperature","args":{"temp":420}}'
```

Home Assistant on the same network as the app can point straight at Local:

```yaml
rest_command:
  rig_temp:
    url: "http://127.0.0.1:8787/command"
    method: post
    content_type: "application/json"
    payload: '{"token":"lsk_yourtoken","action":"set_temperature","args":{"temp":{{ temp }}}}'
```

Away from home, the same automation can use Cloud instead (Bearer key, the
`/functions/v1/rig-api/v1/command` URL).

## Deploying (owner)

1. Run `supabase/part31-remote-control.sql` in the SQL editor, then the later
   parts: `part37` (freshness window), `part38` (push channels), `part39`
   (read backstop).
2. Check Realtime is on for `remote_commands` (the SQL adds it to the
   `supabase_realtime` publication).
3. `supabase functions deploy rig-api --no-verify-jwt`. JWT checking must be
   off: callers send an API key, not a Supabase login. The function gets
   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` automatically.

## How it fits together

```
Local (same machine / LAN):
  caller --> http://127.0.0.1:8787  (app's built-in server) --> rig
             GET /state  open    POST /command  token in body

Cloud (anywhere):
  caller --key--> rig-api (edge fn) --insert--> remote_commands
                                                  | Realtime (+ 2.5s sweep)
  app: remote_claim (once, within 6s) -> runRemote (button rules) -> rig
       remote_finish -> rig-api returns the result
  app: publishes state on change + a 20s heartbeat
       -> remote_state (GET /v1/state, remote_read_state)
       -> Realtime broadcast on rig:<token> (live push to overlays)
```

State publishing is dirty-flagged: the app writes and broadcasts only when
something meaningful changes (temperature is bucketed, the heat countdown is
excluded), not on a fixed 1s timer, which is what keeps idle rigs cheap.

Code: `src-tauri/src/local_server.rs` and `src/services/localServer.ts`
(local), `supabase/functions/rig-api/index.ts`, `src/remote/executor.ts` (the
rules), `src/remote/remoteService.ts`, `src/remote/useRemoteControl.ts`,
`src/remote/enabled.ts`, `src/components/SocialRemote.tsx`.
