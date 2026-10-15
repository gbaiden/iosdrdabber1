# Remote control API

Control your own Dr Dabber Switch 2 or Switch Go from Home Assistant, a
script, iOS Shortcuts, anything that can make an HTTP request.

**It works only while the app is open, connected to the rig, with remote
control switched on for that device** (Social > Profile > Advanced). The API
never talks to the rig itself. It hands the command to your app, and the app
runs it through the same rules as its own buttons.

## Setup

1. Social > Profile > Advanced. Read the warning, tick "I understand".
2. Unlock API access: a one time $5 on Buy Me a Coffee. The Advanced tab
   shows your friend code and a Buy button. Paste the code when Buy Me a
   Coffee asks for it, then tap Check. The API is in early access beta;
   once it's out of beta, read only access (for things like OBS overlays)
   may become free.
3. Turn on "On for this device".
4. Make a key. Pick the least it needs:
   - **Read only**: state only.
   - **Settings**: temps, modes, hold time, curves, lights, haptics, auto off,
     Advanced Stealth, and **Stop**. Can't start a session.
   - **Settings + Fire**: all of that plus **start** and **+10**.
5. Copy the key. It's shown once; only a hash is stored.

## Calls

Base address: `https://<project>.supabase.co/functions/v1/rig-api`
Send the key as `Authorization: Bearer skr_...`.

| Call | What |
|------|------|
| `GET /v1/state` | `{online, remote_enabled, updated_at, state}`. `online` = the app reported in the last 15s. |
| `POST /v1/command` | `{"action": "...", "args": {...}}`, waits for the app and returns the result |
| `GET /v1/commands/{id}` | check a command later |
| `GET /v1/openapi.json` | machine readable description, no key needed |

### Reading the state often

`POST https://<project>.supabase.co/rest/v1/rpc/remote_read_state` with
`apikey: <anon key>` and body `{"p_key": "skr_..."}` returns the same thing
as `GET /v1/state`, straight from the database (`supabase/part33`). Edge
function calls are capped on the free plan (500k a month); database reads
aren't counted per request. The overlays in `tools/` and the OBS script use it.

### Actions

| Action | Key | Args | Refused when (same as the button) |
|--------|-----|------|-----------------------------------|
| `start` | fire | | already heating returns `already: true` |
| `add_time` | fire | | not heating, more than 80s left, or session at max |
| `stop` | settings | | not heating returns `already: true` |
| `set_profile` | settings | `profile` 1-5 | |
| `set_temperature` | settings | `temp` 300-650 °F, `profile`? | mid-session, or that profile is on Custom |
| `set_mode` | settings | `mode` steady/ascent/descent/valley/hill/custom, `profile`? | hold is on |
| `set_hold_time` | settings | `seconds` 15-90, `profile`? | hold is on |
| `set_curve` | settings | `points` 2-6 of `{temp, time}`, `profile`? | first time not 0, points under 1s apart, rise over 10 °F/s, fall over 3 °F/s, hold is on |
| `set_light_mode` | settings | `mode` name or number | not on this rig's firmware |
| `set_brightness` | settings | `value` 0-100 | Advanced Stealth is on |
| `set_haptic` | settings | `enabled` | |
| `set_auto_off` | settings | `minutes` 0-60 | |
| `set_stealth` | settings | `enabled` | |

**While the rig is firing, `set_temperature`, `set_mode`, `set_curve`,
`set_hold_time` and `set_profile` are all refused, for every profile.** Only
`stop`, `add_time`, lights, haptics, auto off and stealth work mid-session.

Every command also needs the rig connected and done loading, and is refused
while cleaning assist runs. Cleaning assist and renaming the rig are not in
the API.

### Responses to `POST /v1/command`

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

## Limits

- 500 API calls a day per account (commands and `GET /v1/state` together), reset at midnight UTC (`supabase/part34`). The database read doesn't count.
- 30 commands a minute per key.
- 5 seconds between `start` commands per account.
- 10 live keys per account.
- A command not picked up within 6 seconds is marked expired and can never
  run later, so a phone coming back online doesn't replay old commands.
- The app shows a note at the top for every command it runs.
- The activity log keeps the last 15 minutes. Older commands are deleted every 15 minutes.

## Example

```sh
curl -X POST "$BASE/v1/command" \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"action":"set_temperature","args":{"temp":420}}'
```

Home Assistant `rest_command`:

```yaml
rest_command:
  rig_temp:
    url: "https://<project>.supabase.co/functions/v1/rig-api/v1/command"
    method: post
    headers:
      Authorization: "Bearer skr_..."
    content_type: "application/json"
    payload: '{"action":"set_temperature","args":{"temp":{{ temp }}}}'
```

## Deploying (owner)

1. Run `supabase/part31-remote-control.sql` in the SQL editor.
2. Check Realtime is on for `remote_commands` (the SQL adds it to the
   `supabase_realtime` publication).
3. `supabase functions deploy rig-api --no-verify-jwt`. JWT checking must be
   off: callers send an API key, not a Supabase login. The function gets
   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` automatically.

## How it fits together

```
caller --key--> rig-api (edge fn) --insert--> remote_commands
                                                  | Realtime (+ 2.5s sweep)
app: remote_claim (once, within 6s) -> runRemote (button rules) -> rig
     remote_finish -> rig-api returns the result
app: remote_publish_state every 3s -> remote_state -> GET /v1/state
```

Code: `supabase/functions/rig-api/index.ts`, `src/remote/executor.ts`
(the rules), `src/remote/remoteService.ts`, `src/remote/useRemoteControl.ts`,
`src/components/SocialRemote.tsx`.
