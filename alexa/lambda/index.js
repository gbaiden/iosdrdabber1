/**
 * Alexa skill for Skrunk's Dr Dabber Switch controller remote API.
 *
 * It just translates voice into the same HTTP calls the OBS script and Stream
 * Deck plugin make. The rig itself is driven by your phone/PC app over the
 * remote API, so the app must be open, connected, with remote control turned
 * on for that device (Social > Profile > Advanced).
 *
 * Nothing here touches Bluetooth or the rig directly.
 */

const Alexa = require('ask-sdk-core');
const https = require('https');

// ─── CONFIG ──────────────────────────────────────────────────────────────
// Paste your FIRE-level API key here (app > Social > Profile > Advanced > make
// a key with the "fire" scope, shown once). A "fire" key can do everything the
// other scopes can, so one key covers fire, profiles, stop, add time, battery.
const RIG_API_KEY = process.env.RIG_API_KEY || 'skr_PASTE_YOUR_FIRE_KEY_HERE';

const API_BASE = 'https://rvhzqvhigfseqgtpkmhl.supabase.co/functions/v1/rig-api';

// Alexa cuts the skill off at about 8 seconds, so give up a bit before that.
const TIMEOUT_MS = 7000;
// ───────────────────────────────────────────────────────────────────────────

// One HTTPS call. Resolves { http: <statusCode>, body: <parsed JSON or {}> }.
function apiRequest(method, path, payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(API_BASE + path);
    const data = payload ? JSON.stringify(payload) : null;
    const req = https.request(
      url,
      {
        method,
        headers: Object.assign(
          {
            Authorization: 'Bearer ' + RIG_API_KEY,
            'Content-Type': 'application/json',
          },
          data ? { 'Content-Length': Buffer.byteLength(data) } : {}
        ),
        timeout: TIMEOUT_MS,
      },
      (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          let body = {};
          try { body = JSON.parse(text); } catch (e) { /* leave {} */ }
          resolve({ http: res.statusCode, body: body });
        });
      }
    );
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const sendCommand = (action, args) =>
  apiRequest('POST', '/v1/command', { action: action, args: args || {} });
const getState = () => apiRequest('GET', '/v1/state', null);

// For a POST /v1/command response: returns null when it succeeded, otherwise
// a sentence to say. The app reuses the same refusal wording its buttons use,
// so a "failed" command already carries a human reason.
function commandProblem(http, body) {
  if (http === 200 && body && body.status === 'done') return null;
  if (body && body.status === 'failed' && body.error) return body.error;
  if (body && body.status === 'expired') {
    return "Your rig didn't answer. Make sure the app is open and connected.";
  }
  if (body && body.status === 'running') {
    return "I sent it, but the rig is taking a moment. Check the app.";
  }
  if (body && body.message) {
    if (body.error === 'offline') {
      return "Your rig is offline. Open the app, connect, and turn remote control on.";
    }
    return body.message; // cooldown, daily limit, scope, bad key, etc.
  }
  return "Something went wrong talking to your rig.";
}

const say = (handlerInput, speech) =>
  handlerInput.responseBuilder.speak(speech).getResponse();

// ─── handlers ───────────────────────────────────────────────────────────────

const LaunchRequestHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'LaunchRequest';
  },
  handle(h) {
    const speech =
      "Rig control is ready. You can say fire, stop the dab, switch to a profile, or ask what the battery is at.";
    return h.responseBuilder
      .speak(speech)
      .reprompt("Say fire, stop the dab, profile one through five, or battery.")
      .getResponse();
  },
};

const FireIntentHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(h.requestEnvelope) === 'FireIntent';
  },
  async handle(h) {
    let speech;
    try {
      const { http, body } = await sendCommand('start');
      const problem = commandProblem(http, body);
      if (problem) speech = problem;
      else if (body.result && body.result.already) speech = "It's already heating.";
      else speech = "Firing it up.";
    } catch (e) {
      speech = "That took too long. Try again.";
    }
    return say(h, speech);
  },
};

const StopHeatIntentHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(h.requestEnvelope) === 'StopHeatIntent';
  },
  async handle(h) {
    let speech;
    try {
      const { http, body } = await sendCommand('stop');
      const problem = commandProblem(http, body);
      if (problem) speech = problem;
      else if (body.result && body.result.already) speech = "It's already off.";
      else speech = "Stopped.";
    } catch (e) {
      speech = "That took too long. Try again.";
    }
    return say(h, speech);
  },
};

const SetProfileIntentHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(h.requestEnvelope) === 'SetProfileIntent';
  },
  async handle(h) {
    const raw = Alexa.getSlotValue(h.requestEnvelope, 'profile');
    const p = parseInt(raw, 10);
    if (!p || p < 1 || p > 5) {
      return say(h, "Pick a profile from one to five.");
    }
    let speech;
    try {
      const { http, body } = await sendCommand('set_profile', { profile: p });
      const problem = commandProblem(http, body);
      if (problem) {
        speech = problem;
      } else {
        const prof = body.result && body.result.profiles && body.result.profiles[p];
        const name = prof && prof.name;
        speech = name ? `Switched to profile ${p}, ${name}.` : `Switched to profile ${p}.`;
      }
    } catch (e) {
      speech = "That took too long. Try again.";
    }
    return say(h, speech);
  },
};

const AddTimeIntentHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(h.requestEnvelope) === 'AddTimeIntent';
  },
  async handle(h) {
    let speech;
    try {
      const { http, body } = await sendCommand('add_time');
      const problem = commandProblem(http, body);
      speech = problem ? problem : "Added ten seconds.";
    } catch (e) {
      speech = "That took too long. Try again.";
    }
    return say(h, speech);
  },
};

const BatteryIntentHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(h.requestEnvelope) === 'BatteryIntent';
  },
  async handle(h) {
    let speech;
    try {
      const { body } = await getState();
      if (!body || !body.online || !body.state) {
        speech = "Your rig is offline. Open the app, connect, and turn remote control on.";
      } else {
        const b = body.state.battery;
        if (b === null || b === undefined) {
          speech = "I couldn't read the battery just now. Try again in a second.";
        } else {
          speech = `Battery is at ${b} percent`;
          speech += body.state.charging ? ", and it's charging." : ".";
        }
      }
    } catch (e) {
      speech = "That took too long. Try again.";
    }
    return say(h, speech);
  },
};

const HelpIntentHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.HelpIntent';
  },
  handle(h) {
    const speech =
      "Say fire to start a dab, stop the dab to stop, profile one through five to switch, add ten seconds while it's running, or ask what the battery is at. Just so you know, if you only say stop, Alexa closes the skill, so say stop the dab.";
    return h.responseBuilder.speak(speech).reprompt("What should the rig do?").getResponse();
  },
};

// AMAZON.StopIntent / CancelIntent close the skill. (Bare "stop" lands here,
// which is why the heat-stop utterances are "stop the dab", "stop the rig".)
const CancelAndStopIntentHandler = {
  canHandle(h) {
    const t = Alexa.getRequestType(h.requestEnvelope);
    return t === 'IntentRequest'
      && (Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.CancelIntent'
        || Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.StopIntent');
  },
  handle(h) {
    return h.responseBuilder.speak("Okay.").getResponse();
  },
};

const FallbackIntentHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.FallbackIntent';
  },
  handle(h) {
    return h.responseBuilder
      .speak("I didn't catch that. Say fire, stop the dab, a profile number, or battery.")
      .reprompt("Say fire, stop the dab, a profile number, or battery.")
      .getResponse();
  },
};

const SessionEndedRequestHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'SessionEndedRequest';
  },
  handle(h) {
    return h.responseBuilder.getResponse();
  },
};

const ErrorHandler = {
  canHandle() { return true; },
  handle(h, error) {
    console.log('Error handled: ' + error.message);
    return say(h, "Something went wrong on my end. Try again.");
  },
};

exports.handler = Alexa.SkillBuilders.custom()
  .addRequestHandlers(
    LaunchRequestHandler,
    FireIntentHandler,
    StopHeatIntentHandler,
    SetProfileIntentHandler,
    AddTimeIntentHandler,
    BatteryIntentHandler,
    HelpIntentHandler,
    CancelAndStopIntentHandler,
    FallbackIntentHandler,
    SessionEndedRequestHandler
  )
  .addErrorHandlers(ErrorHandler)
  .lambda();
