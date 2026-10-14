# Skrunk Rig Control for Stream Deck

Fire, stop and switch profiles on a Dr Dabber Switch 2 or Switch Go from a
Stream Deck, through Skrunk's Dr Dabber Switch Controller and its remote
control API.

Needs the Stream Deck app 7.1 or newer, on Windows 10+ or macOS 12+. The dial
part needs a Stream Deck + (the one with knobs).

## Install

1. Double click `com.skrunk.rigcontrol.streamDeckPlugin`. Stream Deck asks to
   install it.
2. In the controller app: Social, Profile, Advanced. Tick the box, turn on
   remote control, and make a key. **Settings + Fire** if you want the Rig key
   to fire.
3. Drag a **Rig** key onto your deck, click it, and paste the key. Every key
   from this plugin shares it, so you only do this once.

The app has to stay open with the rig connected. When it isn't, the keys go
grey and say so.

## Keys

**Rig** (key or dial)

- Top: profile number and name. Middle: temp. Then battery. Bottom: status.
- Press: fire. Press again: stop.
- Green ready, red heating or firing (with the countdown), grey when the rig
  or the app is off, yellow when something needs fixing (bad key, no
  internet, a key that isn't allowed to fire).
- On a dial: press fires or stops, turning picks a profile (sent once you stop
  turning), tapping the screen refreshes. Profiles are locked while firing.

**Profile** (key)

- Pick 1 to 5 in its settings. Shows the number, name, temp and mode (with
  hold time, or a little drawing of the curve for Custom). Lit up when it's
  the one in use.
- Press to switch to it. Locked while firing.

## What the messages mean

| Shows | Means |
|-------|-------|
| READY / HEATING / FIRING 24s | all good |
| NO RIG | app is on, rig isn't connected (asleep or out of range) |
| APP OFF | app closed, or remote control is off on that device |
| SET KEY | no API key pasted yet |
| BAD KEY | key is wrong or was deleted |
| NEED FIRE KEY | the key is Settings or Read only, so it can't fire |
| LOCKED | can't change profiles while firing |
| WAIT | 5 seconds between fires |
| NO NET | can't reach the server |
| SETUP | the server's missing part33 (Skrunk's side) |

## Building it yourself

```
npm install
npm run build      # bundles src/ into the .sdPlugin folder
npm run pack       # makes dist/com.skrunk.rigcontrol.streamDeckPlugin
```

`src/rig.ts` is the API side (one shared reader, once a second), `src/render.ts`
draws the keys, `src/plugin.ts` wires up the actions. API docs:
https://switch.skrunk.org/api
