/**
 * P3-08 latency pass (machine-only). Reads a sidecar voice trace and reports
 * end of speech → first audio against the spec 3.4 budget (1.2 s, p95).
 *
 *   JARVIS_VOICE_TRACE=voice-trace.jsonl  (set on the sidecar, then talk to JARVIS)
 *   node --experimental-strip-types modules/voice/scripts/voice-latency.ts voice-trace.jsonl
 *
 * Exit code: 0 within budget, 1 when p95 misses it, 2 when nothing was measured,
 * 64 on a usage error.
 */
import { readFileSync } from 'node:fs';
import { measureVoiceTurns, parseVoiceTrace, summarizeVoiceLatency } from '../src/index.ts';

function main(path: string | undefined): number {
  if (!path) {
    console.error('usage: voice-latency.ts <voice-trace.jsonl>');
    return 64;
  }
  const turns = measureVoiceTurns(parseVoiceTrace(readFileSync(path, 'utf8')));
  const s = summarizeVoiceLatency(turns);
  const ms = (v: number | undefined) => (v === undefined ? '—' : `${Math.round(v)} ms`);

  console.log(`turns: ${s.turns} (measured ${s.measured})`);
  for (const [i, t] of turns.entries()) {
    console.log(
      `  #${i + 1} ${t.source.padEnd(12)} ${t.outcome.padEnd(11)} stt ${ms(t.endOfSpeechToTranscriptMs)} · token ${ms(t.endOfSpeechToFirstTokenMs)} · audio ${ms(t.endOfSpeechToFirstAudioMs)}`,
    );
  }
  console.log(`end of speech → first audio: p50 ${ms(s.firstAudio.p50Ms)} · p95 ${ms(s.firstAudio.p95Ms)} · max ${ms(s.firstAudio.maxMs)} (budget ${s.budgetMs} ms)`);
  if (s.withinBudget === undefined) {
    console.log('verdict: no spoken turns measured');
    return 2;
  }
  console.log(s.withinBudget ? 'verdict: within budget' : 'verdict: OVER budget');
  return s.withinBudget ? 0 : 1;
}

// exitCode, not exit(): exiting mid-flush trips a libuv assert on Windows.
process.exitCode = main(process.argv[2]);
