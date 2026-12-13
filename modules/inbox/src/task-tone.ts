/**
 * Things that are definitely not tasks, recognised before any model sees a message (and again on what a model drafts): a ping to join a
 * meeting, a calendar notification, a bare thank-you or reaction. A request to attend something belongs to the calendar, not to the task list.
 * Only clear cases are filtered here. Anything that could be real work (it also asks for something to be produced, sent, reviewed or
 * fixed) is left to the model, which marks the doubtful ones as unsure so the owner decides.
 */

const MEETING_LINK = /\b(?:https?:\/\/)?(?:meet\.google\.com|[a-z0-9-]+\.zoom\.us|zoom\.us|teams\.microsoft\.com|teams\.live\.com|whereby\.com|huddle\.slack\.com|app\.slack\.com\/huddle|webex\.com|discord\.gg)\/?\S*/gi;
const LINK = /https?:\/\/\S+/gi;

const MEETING_NOUN = '(?:meet|meeting|call|huddle|zoom|teams|stand-?up|sync|room|bridge|session|webinar|stream|catch-?up|check-?in|1:1|one-on-one|all-hands|town ?hall|retro|kick-?off)';
const JOIN_VERB = "(?:join(?:ing)?|hop(?:ping)? (?:on|in)|jump(?:ing)? (?:on|in)|come(?: to| on)?|coming to|dial(?:ing)? in|get on|log(?:ging)? (?:on|in)(?: to)?|connect(?:ing)? to|attend(?:ing)?|be on|join us)";

/** Work that someone might really be asking for. If this appears, the message is not a plain meeting ping. */
const WORK = /\b(review|send|fix|prepare|update|share|write|approve|deploy|submit|finish|draft|create|investigate|merge|release|upload|present|walk (?:us |them |me )?through|bring|confirm|decide|summari[sz]e|document|test|debug|implement|ship|publish|deliver|complete|follow up|take notes|minutes|agenda|book|schedule|reschedule|invite)\b/;

/** The text without links, @mentions, emoji and extra spaces, in lower case: what the words actually say. */
export function plain(text: string): string {
  return text
    .replace(MEETING_LINK, ' ')
    .replace(LINK, ' ')
    .replace(/<@[^>]+>|@[\w.-]+/g, ' ')
    .replace(/:[a-z0-9_+-]+:/gi, ' ')
    .replace(/[\p{Extended_Pictographic}‍️]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const P_JOIN = new RegExp(`\\b${JOIN_VERB}\\b[^.?!]{0,40}\\b${MEETING_NOUN}\\b`);
const P_STARTING = new RegExp(`\\b${MEETING_NOUN}\\b[^.?!]{0,30}\\b(?:now|starting|starts|in \\d+ ?(?:min|mins|minutes)|is live|has started|about to start|is on|going on|begins)\\b`);
const P_AVAILABLE = /\b(?:are you|r u|you) (?:free|available|around|up for)\b[^.?!]{0,30}\b(?:call|chat|sync|meeting|meet|huddle|talk)\b|\b(?:free|available) (?:for|to|at) (?:a |the )?(?:quick )?(?:call|chat|sync|meeting|meet|huddle)\b/;
const CALENDAR_NOTICE = /^(?:updated )?invitation:|^(?:accepted|declined|tentatively accepted):|invitation from google calendar|^reminder: .{0,80}\b(?:meeting|call|standup)\b/i;
const ACK = /^(?:thanks|thank you|thx|ty|ok|okay|k|cool|nice|great|awesome|got it|noted|sounds good|lgtm|will do|done|np|no problem|lol|haha|yes|yep|yup|no|nope|perfect|good morning|good night|gm|hello|hi|hey)[.! ]*$/;

/** Why a message is definitely not a task, or undefined when it might be one. An email arrives as "Subject: ..." then the body; that form is read too. */
export function notATaskReason(text: string, subject = ''): string | undefined {
  const mail = /^Subject:[ \t]*(.*)\r?\n([\s\S]*)$/.exec(text);
  if (mail && !subject) { subject = mail[1] ?? ''; text = mail[2] ?? ''; }
  if (CALENDAR_NOTICE.test(subject.trim()) || CALENDAR_NOTICE.test(text.trim())) return 'a calendar notification';
  const whole = plain(`${subject} ${text}`);
  const body = plain(text);
  if (!whole) return `${subject}${text}`.trim() ? 'only a link, mention or reaction' : 'empty';
  // A bare thank-you or reaction: judged on the words of the message itself (an email's subject line is not part of it).
  if (ACK.test(subject ? body : whole)) return 'only a greeting or an acknowledgement';
  if (whole.length > 220 || WORK.test(whole)) return undefined;
  const hadMeetingLink = new RegExp(MEETING_LINK.source, 'i').test(`${subject} ${text}`);
  if (P_JOIN.test(whole) || P_STARTING.test(whole)) return 'an invitation or ping to join a meeting';
  if (P_AVAILABLE.test(whole)) return 'a question about availability';
  if (hadMeetingLink && whole.split(' ').length <= 4) return 'a meeting link';
  return undefined;
}

/** A drafted task that is really "go to a meeting": the calendar's job, never a task. */
export function isAttendingTitle(title: string): boolean {
  const t = title.trim().toLowerCase();
  return new RegExp(`^(?:join|attend|dial in|hop on|hop in|jump on|jump in|get on|come to|be on|go to)\\b[^.?!]{0,50}\\b${MEETING_NOUN}\\b`).test(t) && !WORK.test(t);
}

/** The message quoted in the notes of a draft made from a message ("From x in y (Slack):\n\"quote\"\n\nWhy: ..."), or '' when there is none. */
export function quoteFromNotes(notes: string | undefined): string {
  return /^From [^\n]*\n"([\s\S]*?)"(?:\n\nWhy:|$)/.exec(notes ?? '')?.[1] ?? '';
}
