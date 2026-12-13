/**
 * P3-06 Voice backend selection. A local STT+TTS path is the default; cloud
 * speech-to-speech (OpenAI Realtime) is a Paid-only option the user opts into.
 * The hard rule: Local Mode never selects a cloud voice backend — it would send
 * audio off the machine, which Local Mode forbids.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectVoiceBackend } from '../src/index.ts';

describe('voice backend selection', () => {
  it('defaults to local when no preference is given', () => {
    const r = selectVoiceBackend({ mode: 'free', preference: undefined, localAvailable: true, cloudAvailable: true });
    assert.equal(r.backend, 'local');
  });

  it('honours an explicit cloud preference in Paid Mode when available', () => {
    const r = selectVoiceBackend({ mode: 'paid', preference: 'cloud_realtime', localAvailable: true, cloudAvailable: true });
    assert.equal(r.backend, 'cloud_realtime');
  });

  it('NEVER selects cloud voice in Local Mode, even when the user prefers it', () => {
    const r = selectVoiceBackend({ mode: 'local', preference: 'cloud_realtime', localAvailable: true, cloudAvailable: true });
    assert.equal(r.backend, 'local');
    assert.match(r.reason!, /local mode/i);
  });

  it('cloud voice is Paid-only: a cloud preference in Free Mode falls back to local', () => {
    const r = selectVoiceBackend({ mode: 'free', preference: 'cloud_realtime', localAvailable: true, cloudAvailable: true });
    assert.equal(r.backend, 'local');
    assert.match(r.reason!, /paid/i);
  });

  it('falls back to local when the cloud option is preferred but unavailable', () => {
    const r = selectVoiceBackend({ mode: 'paid', preference: 'cloud_realtime', localAvailable: true, cloudAvailable: false });
    assert.equal(r.backend, 'local');
  });

  it('is unavailable when neither local nor an eligible cloud path exists', () => {
    const r = selectVoiceBackend({ mode: 'local', preference: undefined, localAvailable: false, cloudAvailable: true });
    assert.equal(r.backend, 'none');
    assert.match(r.reason!, /no local voice/i);
  });

  it('in Local Mode an unavailable local stack does not silently use the cloud', () => {
    const r = selectVoiceBackend({ mode: 'local', preference: 'cloud_realtime', localAvailable: false, cloudAvailable: true });
    assert.equal(r.backend, 'none');
  });
});
