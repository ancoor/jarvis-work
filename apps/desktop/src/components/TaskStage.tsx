/**
 * Where a task that was sent to the coding agents is in its life: a capsule with an icon and a word (never colour alone), one quiet line
 * about what is happening, and a five-step track. Needs-you and ready are loud on purpose: they are the two that wait for the owner.
 */
import { STEPS, type StageInfo } from '../task-completion.ts';
import { Icon } from './Icon.tsx';

export function TaskStage({ info }: { info: StageInfo }) {
  const step = Math.min(STEPS.length - 1, Math.max(0, info.step));
  return (
    <div className="tk-stage-wrap" role="group" aria-label={`Build: ${info.label}, step ${step + 1} of ${STEPS.length} (${STEPS[step]})`}>
      <span className={`tk-stage tk-stage-${info.stage}`}>
        <span className={info.stage === 'building' ? 'tk-spin' : 'tk-ico'}><Icon name={info.icon} size={13} /></span>
        {info.label}
      </span>
      {info.job !== undefined && <span className="tk-job" title="The coding job number. Ask about it in Chat: what is the status of task 128?">Job #{info.job}</span>}
      <span className="tk-steps" aria-hidden="true">{STEPS.map((s, i) => <i key={s} className={i < step ? 'past' : i === step ? 'now' : ''} title={s} />)}</span>
      {info.line && <span className="tk-stage-line" title={info.line}>{info.line}</span>}
    </div>
  );
}
