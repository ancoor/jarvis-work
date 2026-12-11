/**
 * P3-08 voice latency. Spec 3.4 / Module 04: end of user speech → first audio
 * under 1.2 s with a resident small model. These tests drive the pure
 * measurement over recorded, timestamped voice events — the same events the
 * sidecar emits on the real box.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { measureVoiceTurns, summarizeVoiceLatency, parseVoiceTrace, VOICE_FIRST_AUDIO_BUDGET_MS, type TimedVoiceEvent } from '../src/index.ts';

const t = (at: number, event: TimedVoiceEvent['event']): TimedVoiceEvent => ({ at, event });

/** One clean hotkey turn: activate → speak → pause → transcript → token → audio. */
const cleanTurn = (start: number, firstAudioAfterEos: number): TimedVoiceEvent[] => [
  t(start, { type: 'activate', source: 'hotkey' }),
  t(start + 200, { type: 'vad_speech_start' }),
  t(start + 1700, { type: 'vad_speech_end' }),
  t(start + 1950, { type: 'final_transcript', text: 'what time is it' }),
  t(start + 2100, { type: 'llm_first_token' }),
  t(start + 1700 + firstAudioAfterEos, { type: 'tts_start' }),
  t(start + 4000, { type: 'tts_done' }),
];

describe('measureVoiceTurns', () => {
  it('measures end of speech → first token and → first audio for a clean turn', () => {
    const [turn, ...rest] = measureVoiceTurns(cleanTurn(10_000, 900));
    assert.equal(rest.length, 0);
    assert.deepEqual(turn, {
      source: 'hotkey',
      outcome: 'spoke',
      endOfSpeechToTranscriptMs: 250,
      endOfSpeechToFirstTokenMs: 400,
      endOfSpeechToFirstAudioMs: 900,
      activateToFirstTokenMs: 2100,
      activateToFirstAudioMs: 2600,
      withinBudget: true,
    });
  });

  it('flags a turn whose first audio misses the 1.2 s budget', () => {
    assert.equal(VOICE_FIRST_AUDIO_BUDGET_MS, 1200);
    const [turn] = measureVoiceTurns(cleanTurn(0, 1500));
    assert.equal(turn!.endOfSpeechToFirstAudioMs, 1500);
    assert.equal(turn!.withinBudget, false);
  });

  it('splits a session into turns and marks interrupted ones without audio timings', () => {
    const timeline = [
      ...cleanTurn(0, 800),
      // Second turn: the user cancels while JARVIS is still thinking.
      t(10_000, { type: 'activate', source: 'wake_word' }),
      t(10_100, { type: 'vad_speech_start' }),
      t(11_000, { type: 'vad_speech_end' }),
      t(11_200, { type: 'final_transcript', text: 'never mind' }),
      t(11_300, { type: 'cancel' }),
    ];
    const turns = measureVoiceTurns(timeline);
    assert.equal(turns.length, 2);
    assert.equal(turns[1]!.source, 'wake_word');
    assert.equal(turns[1]!.outcome, 'cancelled');
    assert.equal(turns[1]!.endOfSpeechToTranscriptMs, 200);
    assert.equal(turns[1]!.endOfSpeechToFirstAudioMs, undefined);
    assert.equal(turns[1]!.withinBudget, undefined);
  });

  it('a barge-in ends the current turn and starts a new one', () => {
    const timeline = [
      ...cleanTurn(0, 700).filter((e) => e.event.type !== 'tts_done'),
      t(3000, { type: 'barge_in' }),
      t(3100, { type: 'vad_speech_start' }),
      t(3600, { type: 'vad_speech_end' }),
      t(3800, { type: 'final_transcript', text: 'stop, louder' }),
      t(3900, { type: 'llm_first_token' }),
      t(4600, { type: 'tts_start' }),
    ];
    const turns = measureVoiceTurns(timeline);
    assert.equal(turns.length, 2);
    assert.equal(turns[0]!.outcome, 'interrupted');
    assert.equal(turns[0]!.endOfSpeechToFirstAudioMs, 700, 'first audio still counted before the barge-in');
    assert.equal(turns[1]!.source, 'barge_in');
    assert.equal(turns[1]!.endOfSpeechToFirstAudioMs, 1000);
    assert.equal(turns[1]!.activateToFirstAudioMs, 1600);
  });

  it('a turn that errors records the outcome', () => {
    const turns = measureVoiceTurns([
      t(0, { type: 'activate', source: 'push_to_talk' }),
      t(500, { type: 'vad_speech_end' }),
      t(600, { type: 'error', code: 'stt_failed', message: 'model missing' }),
    ]);
    assert.equal(turns[0]!.outcome, 'error');
  });
});

describe('summarizeVoiceLatency', () => {
  it('reports p50/p95 of end of speech → first audio over spoken turns and passes when p95 is within budget', () => {
    const latencies = [600, 700, 800, 900, 1000, 1100, 650, 750, 850, 950];
    const turns = latencies.flatMap((ms, i) => measureVoiceTurns(cleanTurn(i * 10_000, ms)));
    const s = summarizeVoiceLatency(turns);
    assert.equal(s.turns, 10);
    assert.equal(s.measured, 10);
    // Nearest-rank: p50 = 5th of sorted [600,650,…,1100] = 800; p95 = 10th = 1100.
    assert.equal(s.firstAudio.p50Ms, 800);
    assert.equal(s.firstAudio.p95Ms, 1100);
    assert.equal(s.firstAudio.maxMs, 1100);
    assert.equal(s.budgetMs, 1200);
    assert.equal(s.withinBudget, true);
  });

  it('fails the budget when p95 exceeds 1.2 s and ignores unspoken turns', () => {
    const turns = [
      ...[500, 600, 1300].flatMap((ms, i) => measureVoiceTurns(cleanTurn(i * 10_000, ms))),
      ...measureVoiceTurns([t(90_000, { type: 'activate', source: 'hotkey' }), t(90_100, { type: 'cancel' })]),
    ];
    const s = summarizeVoiceLatency(turns);
    assert.equal(s.turns, 4);
    assert.equal(s.measured, 3);
    assert.equal(s.firstAudio.p95Ms, 1300);
    assert.equal(s.withinBudget, false);
  });

  it('with no measured turns the budget verdict is unknown, not a pass', () => {
    const s = summarizeVoiceLatency([]);
    assert.equal(s.measured, 0);
    assert.equal(s.firstAudio.p50Ms, undefined);
    assert.equal(s.withinBudget, undefined);
  });
});

describe('parseVoiceTrace', () => {
  it('reads the sidecar JSONL trace (one {at, event} per line) and skips blank lines', () => {
    const trace = [
      '{"at":100.5,"event":{"type":"activate","source":"hotkey"}}',
      '',
      '{"at":900,"event":{"type":"vad_speech_end"}}',
      '{"at":1650,"event":{"type":"tts_start"}}',
      '',
    ].join('\n');
    const timeline = parseVoiceTrace(trace);
    assert.equal(timeline.length, 3);
    assert.deepEqual(timeline[0], { at: 100.5, event: { type: 'activate', source: 'hotkey' } });
    assert.equal(measureVoiceTurns(timeline)[0]!.endOfSpeechToFirstAudioMs, 750);
  });

  it('rejects a malformed line with its line number', () => {
    assert.throws(() => parseVoiceTrace('{"at":1,"event":{"type":"activate","source":"hotkey"}}\n{"at":"x"}'), /line 2/);
  });
});

describe('measureVoiceTurns follows the reducer', () => {
  it('exactly 1.2 s is over budget: the spec says first audio "under 1.2 s"', () => {
    assert.equal(measureVoiceTurns(cleanTurn(0, 1200))[0]!.withinBudget, false);
  });

  it('an activate while speaking is ignored (as the reducer does) and does not split the turn', () => {
    const timeline = cleanTurn(0, 900);
    timeline.splice(6, 0, t(3000, { type: 'activate', source: 'hotkey' }));
    const turns = measureVoiceTurns(timeline);
    assert.equal(turns.length, 1);
    assert.equal(turns[0]!.outcome, 'spoke');
  });

  it('reports wake → first token, and a turn that finished without audio as silent', () => {
    const turns = measureVoiceTurns([
      t(0, { type: 'activate', source: 'wake_word' }),
      t(1000, { type: 'vad_speech_end' }),
      t(1200, { type: 'final_transcript', text: 'add milk to the list' }),
      t(1400, { type: 'llm_first_token' }),
      t(1900, { type: 'llm_done' }),
    ]);
    assert.equal(turns[0]!.activateToFirstTokenMs, 1400);
    assert.equal(turns[0]!.outcome, 'silent');
    assert.equal(turns[0]!.withinBudget, undefined);
  });
});
