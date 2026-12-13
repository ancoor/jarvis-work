/**
 * Shell voice controller (ADR-0006). The sidecar owns audio and turn-taking;
 * the shell turns a final transcript into a backend reply and streams it back
 * as speak commands, and aborts the generation when the turn is cancelled.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { VoiceServerMessage, VoiceState } from '@jarvis/voice';
import { VoiceSession, type SocketLike } from '../src/voice-session.ts';

class FakeSocket implements SocketLike {
  readyState = 1;
  sent: unknown[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.onclose?.(); }
  serve(msg: VoiceServerMessage) { this.onmessage?.({ data: JSON.stringify(msg) }); }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(generate: (text: string, onText: (t: string) => void, signal: AbortSignal) => Promise<void>) {
  const socket = new FakeSocket();
  const states: VoiceState[] = [];
  const errors: string[] = [];
  const session = new VoiceSession({
    url: 'ws://sidecar/voice',
    generate,
    onState: (s) => states.push(s),
    onError: (code) => errors.push(code),
    connect: () => socket,
  });
  session.start();
  return { session, socket, states, errors };
}

const finalTranscript = (text: string): VoiceServerMessage => ({
  state: 'thinking', effects: ['stop_capture', 'begin_generation'], event: { type: 'final_transcript', text },
});

describe('VoiceSession', () => {
  it('sends activation to the sidecar and follows the state it reports', () => {
    const { session, socket, states } = setup(async () => {});
    session.activate('hotkey');
    assert.deepEqual(socket.sent, [{ type: 'activate', source: 'hotkey' }]);
    socket.serve({ state: 'listening', effects: ['start_capture'], event: { type: 'activate', source: 'hotkey' } });
    assert.equal(session.state, 'listening');
    assert.deepEqual(states, ['listening']);
  });

  it('turns a final transcript into a streamed reply: speak chunks, then speak_end', async () => {
    let asked = '';
    const { socket } = setup(async (text, onText) => {
      asked = text;
      onText('Hello ');
      onText('there.');
    });
    socket.serve(finalTranscript('say hi'));
    await tick();
    assert.equal(asked, 'say hi');
    assert.deepEqual(socket.sent, [{ type: 'speak', text: 'Hello ' }, { type: 'speak', text: 'there.' }, { type: 'speak_end' }]);
  });

  it('a cancelled turn aborts the generation and sends nothing more', async () => {
    let signal: AbortSignal | undefined;
    let push: ((t: string) => void) | undefined;
    let finish: (() => void) | undefined;
    const { socket } = setup((_text, onText, s) => {
      signal = s;
      push = onText;
      return new Promise<void>((r) => { finish = r; });
    });
    socket.serve(finalTranscript('long question'));
    push!('Partial ');
    socket.serve({ state: 'idle', effects: ['cancel_generation'], event: { type: 'cancel' } });
    assert.equal(signal!.aborted, true);
    push!('late');
    finish!();
    await tick();
    assert.deepEqual(socket.sent, [{ type: 'speak', text: 'Partial ' }]);
  });

  it('a barge-in (stop_playback) also abandons the in-flight reply', async () => {
    let signal: AbortSignal | undefined;
    const { socket } = setup((_t, _o, s) => { signal = s; return new Promise<void>(() => {}); });
    socket.serve(finalTranscript('q'));
    socket.serve({ state: 'listening', effects: ['stop_playback', 'start_capture'], event: { type: 'barge_in' } });
    assert.equal(signal!.aborted, true);
  });

  it('a failed generation is reported to the sidecar as an error event', async () => {
    const { socket } = setup(async () => { throw new Error('backend down'); });
    socket.serve(finalTranscript('q'));
    await tick();
    assert.deepEqual(socket.sent, [{ type: 'error', code: 'generation_failed', message: 'Error: backend down' }]);
  });

  it('surfaces the sidecar error cue to the UI', () => {
    const { socket, errors } = setup(async () => {});
    socket.serve({ state: 'idle', effects: ['play_error'], event: { type: 'error', code: 'stt_failed', message: 'x' } });
    assert.deepEqual(errors, ['stt_failed']);
  });

  it('a late close from a previous socket does not tear down a restarted session', async () => {
    const sockets: FakeSocket[] = [];
    let signal: AbortSignal | undefined;
    const session = new VoiceSession({
      url: 'ws://sidecar/voice',
      generate: (_t, _o, s) => { signal = s; return new Promise<void>(() => {}); },
      connect: () => { const s = new FakeSocket(); sockets.push(s); return s; },
    });
    session.start();
    session.stop();          // real WebSockets fire onclose later
    session.start();
    sockets[1]!.serve(finalTranscript('q'));
    sockets[0]!.close();     // the old socket's close arrives now
    assert.equal(signal!.aborted, false, 'the new turn keeps generating');
    session.activate('hotkey');
    assert.deepEqual(sockets[1]!.sent.at(-1), { type: 'activate', source: 'hotkey' }, 'and the new socket still sends');
  });

  it('ignores a malformed message from the sidecar', () => {
    const { socket, session } = setup(async () => {});
    assert.doesNotThrow(() => socket.onmessage?.({ data: 'not json' }));
    assert.doesNotThrow(() => socket.onmessage?.({ data: '{"state":"listening"}' }));
    assert.equal(session.state, 'idle');
  });

  it('reports every sidecar event so the UI can show it is hearing you', () => {
    const socket = new FakeSocket();
    const seen: string[] = [];
    const session = new VoiceSession({ url: 'ws://x', generate: async () => {}, connect: () => socket, onEvent: (e) => seen.push(e.type) });
    session.start();
    socket.serve({ state: 'listening', effects: ['start_capture'], event: { type: 'activate', source: 'hotkey' } });
    socket.serve({ state: 'listening', effects: [], event: { type: 'vad_speech_start' } });
    socket.serve({ state: 'listening', effects: [], event: { type: 'vad_speech_end' } });
    assert.deepEqual(seen, ['activate', 'vad_speech_start', 'vad_speech_end']);
  });

  it('closing the socket returns to idle', () => {
    const { socket, session } = setup(async () => {});
    socket.serve({ state: 'listening', effects: ['start_capture'], event: { type: 'activate', source: 'hotkey' } });
    socket.close();
    assert.equal(session.state, 'idle');
  });
});

describe('VoiceSession: wake word and setup messages', () => {
  function withHandlers() {
    const socket = new FakeSocket();
    const got: { profile: unknown[]; enroll: unknown[] } = { profile: [], enroll: [] };
    const session = new VoiceSession({
      url: 'ws://x', generate: async () => {}, connect: () => socket,
      onProfile: (p) => got.profile.push(p), onEnroll: (e) => got.enroll.push(e),
    });
    session.start();
    return { socket, session, got };
  }

  it('delivers the saved profile and setup progress, and they never change the turn state', () => {
    const { socket, session, got } = withHandlers();
    socket.onmessage?.({ data: JSON.stringify({ profile: { wake_word: true, enrolled: false } }) });
    socket.onmessage?.({ data: JSON.stringify({ enroll: { status: 'training' } }) });
    assert.deepEqual(got.profile, [{ wake_word: true, enrolled: false }]);
    assert.deepEqual(got.enroll, [{ status: 'training' }]);
    assert.equal(session.state, 'idle');
  });

  it('sends the wake-word and setup commands', () => {
    const { socket, session } = withHandlers();
    session.setWakeWord(true);
    session.startEnrollment();
    session.cancelEnrollment();
    assert.deepEqual(socket.sent, [{ type: 'set_wake_word', enabled: true }, { type: 'enroll_start' }, { type: 'enroll_cancel' }]);
  });
});

describe('VoiceSession: the speaking voice (set_tts, tts_sample)', () => {
  function withHandlers() {
    const socket = new FakeSocket();
    const got: { profile: unknown[]; sample: unknown[] } = { profile: [], sample: [] };
    const session = new VoiceSession({ url: 'ws://x', generate: async () => {}, connect: () => socket, onProfile: (p) => got.profile.push(p), onSample: (s) => got.sample.push(s) });
    session.start();
    return { socket, session, got };
  }

  it('sends the engine choice and the sample commands', () => {
    const { socket, session } = withHandlers();
    session.setTts('pocket', 'english', 'eve');
    session.setTts('piper');
    session.playSample('english', 'anna');
    session.stopSample('english', 'anna');
    assert.deepEqual(socket.sent, [
      { type: 'set_tts', engine: 'pocket', model: 'english', voice: 'eve' },
      { type: 'set_tts', engine: 'piper' },
      { type: 'tts_sample', action: 'play', model: 'english', voice: 'anna' },
      { type: 'tts_sample', action: 'stop', model: 'english', voice: 'anna' },
    ]);
  });

  it('delivers the tts part of the profile and the sample progress without touching the turn state', () => {
    const { socket, session, got } = withHandlers();
    socket.onmessage?.({ data: JSON.stringify({ profile: { wake_word: true, tts: { engine: 'pocket', active: 'piper', pending: true, model: 'english', voice: 'eve' } } }) });
    socket.onmessage?.({ data: JSON.stringify({ tts_sample: { status: 'preparing' } }) });
    socket.onmessage?.({ data: JSON.stringify({ tts_sample: { status: 'error', message: 'JARVIS is busy right now.' } }) });
    assert.deepEqual(got.profile, [{ wake_word: true, tts: { engine: 'pocket', active: 'piper', pending: true, model: 'english', voice: 'eve' } }]);
    assert.deepEqual(got.sample, [{ status: 'preparing' }, { status: 'error', message: 'JARVIS is busy right now.' }]);
    assert.equal(session.state, 'idle');
  });
});
