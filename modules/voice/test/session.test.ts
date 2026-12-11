/**
 * P3-05 Voice session turn-taking (spec Module 04). The reducer governs the
 * idle → listening → thinking → speaking cycle and, crucially, barge-in: a user
 * speaking over the assistant cuts playback and starts a fresh listening turn.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { voiceReducer, initialVoiceState, reduceSequence } from '../src/index.ts';
import type { VoiceEvent } from '@jarvis/contracts';

describe('activation and a clean turn', () => {
  it('idle + activate → listening, arming capture', () => {
    const t = voiceReducer('idle', { type: 'activate', source: 'wake_word' });
    assert.equal(t.state, 'listening');
    assert.deepEqual(t.effects, ['start_capture']);
  });

  it('a full turn: activate → speech → final → generate → speak → done', () => {
    const events: VoiceEvent[] = [
      { type: 'activate', source: 'hotkey' },
      { type: 'vad_speech_start' },
      { type: 'partial_transcript', text: 'what is' },
      { type: 'vad_speech_end' },
      { type: 'final_transcript', text: 'what is the time' },
      { type: 'llm_first_token' },
      { type: 'tts_start' },
      { type: 'tts_done' },
    ];
    const { state, effects } = reduceSequence(initialVoiceState, events);
    assert.equal(state, 'idle');
    assert.ok(effects.includes('begin_generation'));
    assert.ok(effects.includes('stop_capture'));
  });
});

describe('final transcript drives generation', () => {
  it('listening + final_transcript → thinking, stopping capture and beginning generation', () => {
    const t = voiceReducer('listening', { type: 'final_transcript', text: 'hi' });
    assert.equal(t.state, 'thinking');
    assert.deepEqual([...t.effects].sort(), ['begin_generation', 'stop_capture']);
  });

  it('an empty final transcript returns to idle without generating', () => {
    const t = voiceReducer('listening', { type: 'final_transcript', text: '   ' });
    assert.equal(t.state, 'idle');
    assert.deepEqual(t.effects, ['stop_capture']);
    assert.ok(!t.effects.includes('begin_generation'));
  });
});

describe('barge-in', () => {
  it('speaking + barge_in → listening, cutting playback and re-arming capture', () => {
    const t = voiceReducer('speaking', { type: 'barge_in' });
    assert.equal(t.state, 'listening');
    assert.deepEqual([...t.effects].sort(), ['start_capture', 'stop_playback']);
  });

  it('barge-in during generation cancels the in-flight request', () => {
    const t = voiceReducer('thinking', { type: 'barge_in' });
    assert.equal(t.state, 'listening');
    assert.deepEqual([...t.effects].sort(), ['cancel_generation', 'start_capture']);
  });
});

describe('cancel and sleep', () => {
  it('cancel from speaking stops playback and goes idle', () => {
    const t = voiceReducer('speaking', { type: 'cancel' });
    assert.equal(t.state, 'idle');
    assert.ok(t.effects.includes('stop_playback'));
  });

  it('cancel from thinking cancels generation and goes idle', () => {
    const t = voiceReducer('thinking', { type: 'cancel' });
    assert.equal(t.state, 'idle');
    assert.ok(t.effects.includes('cancel_generation'));
  });

  it('sleep from listening disarms capture and goes idle', () => {
    const t = voiceReducer('listening', { type: 'sleep' });
    assert.equal(t.state, 'idle');
    assert.deepEqual(t.effects, ['stop_capture']);
  });
});

describe('generation to playback', () => {
  it('thinking + llm_first_token → speaking (TTS will start streaming)', () => {
    assert.equal(voiceReducer('thinking', { type: 'llm_first_token' }).state, 'speaking');
  });
  it('speaking + tts_done → idle', () => {
    assert.equal(voiceReducer('speaking', { type: 'tts_done' }).state, 'idle');
  });
});

describe('errors and ignored events', () => {
  it('any error surfaces an error cue and returns to idle', () => {
    const t = voiceReducer('speaking', { type: 'error', code: 'stt_failed', message: 'x' });
    assert.equal(t.state, 'idle');
    assert.ok(t.effects.includes('play_error'));
    assert.ok(t.effects.includes('stop_playback'));
  });

  it('a partial transcript while listening changes nothing but keeps listening', () => {
    const t = voiceReducer('listening', { type: 'partial_transcript', text: 'hel' });
    assert.equal(t.state, 'listening');
    assert.deepEqual(t.effects, []);
  });

  it('activation while already speaking is ignored (no double capture)', () => {
    const t = voiceReducer('speaking', { type: 'activate', source: 'wake_word' });
    assert.equal(t.state, 'speaking');
    assert.deepEqual(t.effects, []);
  });

  it('a stray final_transcript in idle is ignored', () => {
    const t = voiceReducer('idle', { type: 'final_transcript', text: 'hi' });
    assert.equal(t.state, 'idle');
    assert.deepEqual(t.effects, []);
  });
});
