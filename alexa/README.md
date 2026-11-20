# Alexa skill: My Rig

Voice control for your Dr Dabber Switch over the remote API. It's a thin
translator: Alexa hears a phrase, calls your `rig-api` endpoint, speaks the
reply. No Lambda account wiring, no BLE, nothing new on the backend.

**The app has to be open, connected to the rig, with remote control on for that
device** (Social > Profile > Advanced). Same rule as the OBS and Stream Deck
tools. If it's off, the skill just says the rig is offline.

## What you can say

One-shots (no need to open the skill first):

- "Alexa, tell my rig to fire" / "...to do a dab"
- "Alexa, tell my rig to stop the dab"
- "Alexa, tell my rig profile three"
- "Alexa, tell my rig to add ten seconds"
- "Alexa, ask my rig what's the battery"

Or open it and keep talking: "Alexa, open my rig" then "fire", "stop the dab",
"profile two", "battery".

Heads up on one Alexa quirk: a bare "stop" is reserved by Alexa to close the
skill, so the stop command is "stop the dab" / "stop the rig", not just "stop".

## Setup (about 15 minutes)

1. Go to the Alexa Developer Console: https://developer.amazon.com/alexa/console/ask
   Sign in with a free Amazon account.

2. **Create Skill** > name it "My Rig" > choose **Custom** model and
   **Alexa-hosted (Node.js)** for the backend. Create it. (Hosting is free.)

3. **Build tab**: open the **JSON Editor** (left menu, under Interaction Model).
   Delete what's there, paste the whole contents of `interaction-model.json`,
   then **Save Model** and **Build Model**. Wait for the build to finish.

   - If the build complains about the invocation name "my rig", change
     `"invocationName"` to something else two words long (e.g. "the dabber",
     "dab rig") and build again.

4. **Code tab**: replace the two files with the ones here.
   - Open `index.js`, select all, paste in this `lambda/index.js`.
   - Open `package.json`, replace it with this `lambda/package.json`.
   - Near the top of `index.js`, set `RIG_API_KEY` to a real key: in the app go
     to Social > Profile > Advanced, make a key with the **fire** scope, and
     paste it in place of `skr_PASTE_YOUR_FIRE_KEY_HERE`. The key is shown once,
     so copy it right away.
   - **Deploy**.

5. **Test tab**: switch the dropdown from *Off* to **Development**. Type or say
   "open my rig", then "fire". Or try a one-shot: "ask my rig what's the
   battery". It works on any Echo signed in to the same Amazon account, no
   publishing or certification needed.

## Good to know

- The API base and your project are already filled in; only the key is blank.
- A "fire" scope key covers everything (fire, stop, profiles, add time,
  battery), so you only need one.
- Limits are the same as every API client: 500 calls a day per account, 5
  seconds between fires. Battery checks through this skill do count toward that
  500 (they use the edge function, not the free `remote_read_state` read).
- Alexa gives the skill about 8 seconds to answer. The normal case is well
  under that. The only slow path is when the app says it's online but isn't
  really responding, where it waits a few seconds then says the rig didn't
  answer.
