// cc-live-listen.js — Live listening for the script panel (Dec 5, 2026).
//
// THE BROKEN HOP THIS FIXES: the script panel only ever advanced when
// Troy typed what the seller said (or tapped a canned reply). On a live
// call he is talking and listening — he cannot type — so after the
// opener nothing ever advanced. This module feeds the panel the
// seller's words AS HE SPEAKS, from the remote (seller) audio already
// playing in the page (#remoteAudio / call.remoteStream):
//   remote stream -> ScriptProcessor PCM -> VAD turn detection
//     -> rolling interim chunks (every ~2s of speech) -> cc-scribe
//        (OpenRouter STT, the same {action:'transcribe', audio,
//        audioSeconds} shape the recording Transcribe button uses)
//     -> onInterim(text): the panel previews the reply — tree matches
//        render instantly, BEFORE the seller stops, so the next line
//        is already waiting at the stop (zero wait — Troy's Dec 5 rule)
//     -> silence gap ends the turn -> final chunk -> onTurn(text):
//        the panel confirms the turn (sellerSaid: the move advances).
//   Interim transcripts are cumulative (turn start -> now), so the
//   text grows word by word and the match fires the moment the
//   condition word lands ("tenants" -> the tenants reply, mid-sentence).
//
// SELLER AUDIO ONLY. The module never touches the microphone
// (no getUserMedia — the remote stream is the seller's leg), never
// speaks (no speechSynthesis, no TTS, no audible output — the
// processor runs through a zero-gain node), and sends nothing but
// short audio clips to the Command Center's own cc-scribe function.
// If anything is unavailable it reports unsupported and the panel
// keeps working by hand (type / tap) — listening can never break a call.
//
// COST: elevenlabs/scribe-v2 via OpenRouter, $0.000061/audio-second
// (~$0.004/min of seller speech). A 10-minute call with ~5 minutes
// of seller talking costs ~$0.02, interim chunks included.
//
// No top-level side effects: loading this file only defines
// window.CCLiveListen.
(function (global) {
  'use strict';

  var SCRIBE_URL = '/.netlify/functions/cc-scribe';
  var STT_TIMEOUT_MS = 15000;
  var OUT_RATE = 16000;

  var DEFAULTS = {
    interimMs: 2000,        // rolling interim chunk while the seller talks
    silenceMs: 850,         // quiet gap that ends a turn
    speechFramesToStart: 2, // frames above threshold to open a turn
    minTurnMs: 400,         // ignore blips shorter than this
    maxTurnMs: 30000,       // force-flush a turn this long
    maxSliceSeconds: 20,    // interim window cap (bounds STT cost/latency)
    frameSamples: 4096,
  };

  function base64encode(bytes) {
    if (typeof Buffer !== 'undefined' && Buffer.from) return Buffer.from(bytes).toString('base64');
    var s = '';
    var CHUNK = 8192;
    for (var i = 0; i < bytes.length; i += CHUNK) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(s);
  }

  // 16-bit PCM mono WAV at OUT_RATE, downsampled from the capture rate.
  function encodeWav(samples, inRate) {
    var ratio = inRate / OUT_RATE;
    var outLen = Math.max(1, Math.floor(samples.length / ratio));
    var pcm = new Int16Array(outLen);
    for (var i = 0; i < outLen; i++) {
      var idx = Math.floor(i * ratio);
      var v = samples[idx] || 0;
      if (v > 1) v = 1; if (v < -1) v = -1;
      pcm[i] = v < 0 ? v * 32768 : v * 32767;
    }
    var buf = new ArrayBuffer(44 + pcm.length * 2);
    var dv = new DataView(buf);
    function wstr(off, s) { for (var k = 0; k < s.length; k++) dv.setUint8(off + k, s.charCodeAt(k)); }
    wstr(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); wstr(8, 'WAVE');
    wstr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true); dv.setUint32(24, OUT_RATE, true);
    dv.setUint32(28, OUT_RATE * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    wstr(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
    var bytes = new Uint8Array(buf);
    bytes.set(new Uint8Array(pcm.buffer), 44);
    return { bytes: bytes, seconds: pcm.length / OUT_RATE };
  }

  function concatSegs(segs) {
    var total = 0;
    for (var i = 0; i < segs.length; i++) total += segs[i].length;
    var out = new Float32Array(total);
    var off = 0;
    for (var j = 0; j < segs.length; j++) { out.set(segs[j], off); off += segs[j].length; }
    return out;
  }
  function sliceTail(segs, maxSamples) {
    // Last maxSamples of the segments, as one Float32Array.
    var total = 0;
    for (var i = 0; i < segs.length; i++) total += segs[i].length;
    if (total <= maxSamples) return concatSegs(segs);
    var out = new Float32Array(maxSamples);
    var need = maxSamples;
    for (var j = segs.length - 1; j >= 0 && need > 0; j--) {
      var s = segs[j];
      var take = Math.min(s.length, need);
      out.set(s.subarray(s.length - take), need - take);
      need -= take;
    }
    return out;
  }

  function isSupported() {
    var AC = (typeof AudioContext !== 'undefined') ? AudioContext
      : (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null);
    return !!AC && typeof fetch === 'function';
  }

  function start(audioEl, opts) {
    var o = opts || {};
    var onInterim = typeof o.onInterim === 'function' ? o.onInterim : function () {};
    var onTurn = typeof o.onTurn === 'function' ? o.onTurn : function () {};
    var onStatus = typeof o.onStatus === 'function' ? o.onStatus : function () {};
    var fetchFn = o.fetchFn || ((typeof fetch === 'function') ? fetch : null);
    var scribeUrl = o.scribeUrl || SCRIBE_URL;
    var T = {};
    var k;
    for (k in DEFAULTS) T[k] = DEFAULTS[k];
    if (o.timing) for (k in o.timing) T[k] = o.timing[k];
    var now = o.now || Date.now;

    var AC = o.AudioContextCtor
      || ((typeof AudioContext !== 'undefined') ? AudioContext : null)
      || ((typeof webkitAudioContext !== 'undefined') ? webkitAudioContext : null);
    if (!AC || !fetchFn) { onStatus('unsupported', 'Live listening is not available in this browser.'); return null; }
    if (!audioEl) { onStatus('no-audio', 'No seller audio to listen to yet.'); return null; }

    var stream = null;
    try {
      // Prefer the live srcObject — the stream the Telnyx SDK itself
      // set (and swaps on Attach/re-attach). captureStream() is only
      // the fallback for elements playing without a srcObject: it
      // captures the element's output, which can lag a srcObject swap
      // or go silent if the element is paused/muted.
      stream = audioEl.srcObject
        || ((typeof audioEl.captureStream === 'function') ? audioEl.captureStream() : null);
    } catch (e) { stream = null; }
    if (!stream) { onStatus('no-audio', 'No seller audio to listen to yet.'); return null; }
    var tracks = [];
    try { tracks = (typeof stream.getAudioTracks === 'function') ? stream.getAudioTracks() : [1]; } catch (e) { tracks = [1]; }
    if (!tracks.length) { onStatus('no-audio', 'No seller audio to listen to yet.'); return null; }

    var ctx;
    try {
      ctx = new AC();
    } catch (e) {
      onStatus('unsupported', 'Live listening is not available in this browser.');
      return null;
    }
    var sampleRate = ctx.sampleRate || 48000;
    var frameMs = (T.frameSamples / sampleRate) * 1000;
    var silenceFrames = Math.max(1, Math.ceil(T.silenceMs / frameMs));
    var preFrames = Math.max(1, Math.ceil(500 / frameMs));

    var source = null;
    var proc = null;
    var zero = null;
    try {
      source = ctx.createMediaStreamSource(stream);
      proc = ctx.createScriptProcessor(T.frameSamples, 1, 1);
      zero = ctx.createGain();
      zero.gain.value = 0;
      source.connect(proc);
      proc.connect(zero);
      zero.connect(ctx.destination);
    } catch (e) {
      try { if (ctx.close) ctx.close(); } catch (e2) {}
      onStatus('unsupported', 'Live listening is not available in this browser.');
      return null;
    }
    // Dec 5, 2026 — Troy: a suspended AudioContext used to report
    // "Listening" while producing zero frames (panel frozen on the
    // opener, no signal). The resume promise is watched below:
    // "listening" is only claimed once the context is actually
    // running, and the 2s refresh tick retries the resume until then.
    var resumeP = null;
    try { if (ctx.resume) resumeP = ctx.resume(); } catch (e) {}

    var stopped = false;
    var noiseFloor = 0.004;
    var inSpeech = false;
    var speechFrames = 0;
    var quietFrames = 0;
    var turnSegs = [];
    var preSegs = [];
    var turnStartAt = 0;
    var lastInterimAt = 0;
    var lastInterimText = '';
    var lastInterimSeq = 0;
    var turnId = 0;
    var seq = 0;
    var turns = 0;
    var interimSent = 0;
    var finalSent = 0;
    var sttBusy = false;
    var pending = null;
    var attachedSrcObject = null;
    try { attachedSrcObject = audioEl.srcObject || null; } catch (e) {}
    var refreshTimer = null;
    try {
      refreshTimer = setInterval(function () { refresh(); }, 2000);
    } catch (e) { refreshTimer = null; }

    var suspendedNotified = false;
    var sttFailedNotified = false;
    function checkRunning() {
      try {
        if (ctx.state === 'suspended') {
          if (ctx.resume) { try { var rp = ctx.resume(); if (rp && rp.catch) rp.catch(function () {}); } catch (e) {} }
          return false;
        }
        return true;
      } catch (e) { return true; }
    }
    // Emit 'listening' only when the context is actually running;
    // otherwise emit 'suspended' (once) and let the 2s refresh tick
    // retry the resume until it runs.
    function reportRunning() {
      if (stopped) return;
      if (checkRunning()) {
        if (suspendedNotified) { suspendedNotified = false; onStatus('listening', ''); }
      } else if (!suspendedNotified) {
        suspendedNotified = true;
        onStatus('suspended', 'Listening is paused — tap anywhere to wake it up.');
      }
    }
    if (resumeP && typeof resumeP.then === 'function') resumeP.then(reportRunning, reportRunning);

    function threshold() {
      return Math.max(0.012, noiseFloor * 3.5);
    }
    function rmsOf(frame) {
      var sum = 0;
      for (var i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      return Math.sqrt(sum / Math.max(1, frame.length));
    }

    function postTranscribe(samples, kind, fallbackText) {
      var wav = encodeWav(samples, sampleRate);
      var b64 = base64encode(wav.bytes);
      var mySeq = ++seq;
      var myTurn = turnId;
      var payload = {
        action: 'transcribe',
        audio: 'data:audio/wav;base64,' + b64,
        audioSeconds: Math.round(wav.seconds * 100) / 100,
      };
      if (kind === 'interim') interimSent += 1;
      else finalSent += 1;
      if (sttBusy) {
        // Latest wins; a final always beats a queued interim.
        if (!pending || kind === 'final' || pending.kind !== 'final') {
          pending = { samples: samples, kind: kind, seq: mySeq, turn: myTurn, fallbackText: fallbackText || '' };
        }
        return;
      }
      sttBusy = true;
      sendNow(payload, kind, mySeq, myTurn, fallbackText || '');
    }
    function sendNow(payload, kind, mySeq, myTurn, fallbackText) {
      var controller = null;
      var timer = null;
      var signal;
      try {
        if (typeof AbortController === 'function') {
          controller = new AbortController();
          signal = controller.signal;
          timer = setTimeout(function () { try { controller.abort(); } catch (e) {} }, STT_TIMEOUT_MS);
        }
      } catch (e) {}
      var finished = false;
      var finish = function () {
        if (finished) return;
        finished = true;
        sttBusy = false;
        if (timer) { try { clearTimeout(timer); } catch (e) {} }
        if (pending && !stopped) {
          var p = pending;
          pending = null;
          // A queued interim from a turn that already ended is stale —
          // the final owns that turn now. Finals always go through.
          if (p.kind === 'interim' && p.turn !== turnId) return;
          postTranscribe(p.samples, p.kind, p.fallbackText);
        }
      };
      var sendTurn = myTurn;
      var p;
      try {
        p = fetchFn(scribeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: signal,
        });
      } catch (e) {
        finish();
        return;
      }
      Promise.resolve(p).then(function (res) {
        return res.text().then(function (raw) {
          var body = null;
          try { body = JSON.parse(raw); } catch (e) {}
          finish();
          if (stopped) return;
          var text = '';
          if (res.ok && body && body.status === 'ok' && typeof body.text === 'string') text = body.text.trim();
          // A transcript again after a failure clears the loud
          // failure note (and only if the context is actually
          // running — a suspended context cannot be "listening").
          if (text && sttFailedNotified) {
            sttFailedNotified = false;
            if (checkRunning()) onStatus('listening', '');
          }
          if (kind === 'interim') {
            if (!text) return;
            if (sendTurn !== turnId) return; // turn already ended; the final owns it
            if (mySeq < lastInterimSeq) return; // an older chunk resolved late
            if (text === lastInterimText) return; // no new words
            lastInterimSeq = mySeq;
            lastInterimText = text;
            onInterim(text);
          } else {
            // Final: an empty/failed STT still finalizes the turn on
            // the best-known (interim) text, so the move never wedges
            // on a failed transcribe.
            if (!text) text = fallbackText || '';
            if (!text) {
              // No transcript at all for this turn — the panel cannot
              // advance. Say so LOUDLY (Dec 5, Troy) instead of
              // leaving the old line up in silence.
              if (!sttFailedNotified) {
                sttFailedNotified = true;
                onStatus('stt-failed', 'Transcription failed — the line will not update itself. Type what the seller said or tap a reply.');
              }
              return;
            }
            lastInterimText = text;
            onTurn(text);
          }
        });
      }).catch(function () {
        // STT failed — the preview line (if any) stays on screen and
        // listening continues. A failed final still finalizes on the
        // interim text so the move never wedges. A failed final with
        // NO interim text at all leaves the panel unable to advance —
        // say so LOUDLY instead of leaving the old line up in silence.
        finish();
        if (stopped) return;
        if (kind === 'final') {
          if (fallbackText) onTurn(fallbackText);
          else if (!sttFailedNotified) {
            sttFailedNotified = true;
            onStatus('stt-failed', 'Transcription failed — the line will not update itself. Type what the seller said or tap a reply.');
          }
        }
      });
    }

    function endTurn(force) {
      if (!inSpeech) return;
      var durMs = now() - turnStartAt;
      inSpeech = false;
      quietFrames = 0;
      speechFrames = 0;
      if (durMs < T.minTurnMs && !force) { turnSegs = []; return; }
      var samples = concatSegs(turnSegs);
      turnSegs = [];
      turns += 1;
      // Capture this turn's best-known text now: the final STT may
      // resolve after the next turn has started, and its fallback
      // must be THIS turn's words, not the next turn's.
      var fallback = lastInterimText;
      lastInterimText = '';
      turnId += 1;
      postTranscribe(samples, 'final', fallback);
    }

    function onFrame(frame) {
      if (stopped) return;
      var rms = rmsOf(frame);
      var th = threshold();
      if (!inSpeech) {
        if (rms > th) {
          speechFrames += 1;
          if (speechFrames >= T.speechFramesToStart) {
            inSpeech = true;
            turnStartAt = now();
            lastInterimAt = turnStartAt;
            quietFrames = 0;
            turnSegs = preSegs.slice();
            turnSegs.push(frame.slice());
            preSegs = [];
          } else {
            preSegs.push(frame.slice());
            if (preSegs.length > preFrames) preSegs.shift();
          }
        } else {
          speechFrames = 0;
          noiseFloor = noiseFloor * 0.98 + rms * 0.02;
          preSegs.push(frame.slice());
          if (preSegs.length > preFrames) preSegs.shift();
        }
        return;
      }
      // In a turn.
      turnSegs.push(frame.slice());
      if (rms > th) {
        quietFrames = 0;
      } else {
        quietFrames += 1;
      }
      var durMs = now() - turnStartAt;
      if (durMs >= T.minTurnMs && now() - lastInterimAt >= T.interimMs) {
        lastInterimAt = now();
        var slice = sliceTail(turnSegs, Math.floor(T.maxSliceSeconds * sampleRate));
        postTranscribe(slice, 'interim');
      }
      if (quietFrames >= silenceFrames) {
        endTurn(false);
      } else if (durMs >= T.maxTurnMs) {
        endTurn(true);
      }
    }

    proc.onaudioprocess = function (ev) {
      try {
        var input = ev.inputBuffer.getChannelData(0);
        onFrame(input);
      } catch (e) {}
    };

    function refresh() {
      if (stopped) return;
      // Retry a suspended context on every tick; while it is
      // suspended there are no frames to re-attach, so skip the rest.
      reportRunning();
      if (suspendedNotified) return;
      var cur = null;
      try { cur = audioEl.srcObject || null; } catch (e) {}
      if (cur === attachedSrcObject || !cur) return;
      // The SDK swapped the remote stream (Attach / re-attach): rebuild
      // the source node from the live srcObject so listening follows
      // it. srcObject first (the stream the SDK set); captureStream()
      // only if the direct source cannot be wired.
      try {
        if (source) { try { source.disconnect(); } catch (e) {} }
        var s = cur;
        try {
          source = ctx.createMediaStreamSource(s);
        } catch (e) {
          try { s = (typeof audioEl.captureStream === 'function') ? audioEl.captureStream() : null; } catch (e2) { s = null; }
          if (!s) return;
          source = ctx.createMediaStreamSource(s);
        }
        source.connect(proc);
        attachedSrcObject = cur;
      } catch (e) {}
    }

    function stop() {
      stopped = true;
      inSpeech = false;
      if (refreshTimer) { try { clearInterval(refreshTimer); } catch (e) {} }
      try { if (proc) proc.onaudioprocess = null; } catch (e) {}
      try { if (proc) proc.disconnect(); } catch (e) {}
      try { if (source) source.disconnect(); } catch (e) {}
      try { if (zero) zero.disconnect(); } catch (e) {}
      try { if (ctx.close) ctx.close(); } catch (e) {}
      onStatus('idle', '');
    }

    // Claim "listening" only once the context is actually running
    // (see the resume watch above); a suspended context reports
    // 'suspended' instead and the refresh tick retries it.
    if (checkRunning()) onStatus('listening', '');
    else reportRunning();
    return {
      stop: stop,
      refresh: refresh,
      getState: function () {
        return {
          listening: !stopped, inSpeech: inSpeech, turns: turns,
          interimSent: interimSent, finalSent: finalSent, sttBusy: sttBusy,
        };
      },
      _test: {
        onFrame: onFrame,
        encodeWav: encodeWav,
        base64encode: base64encode,
        getThreshold: threshold,
      },
    };
  }

  global.CCLiveListen = {
    start: start,
    isSupported: isSupported,
    SCRIBE_URL: SCRIBE_URL,
    DEFAULTS: DEFAULTS,
  };
})(typeof window !== 'undefined' ? window : this);
