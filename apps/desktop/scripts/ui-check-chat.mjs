/**
 * Chat continuity checks for ui-check.mjs (resume, older pages, info popover and sheet, handoff seam, compaction line, New chat, Chats).
 * Driven by the preview fixtures in src/preview-chat.ts (?screen=chat&cc=<state>). Run on its own with:  CC_ONLY=1 node apps/desktop/scripts/ui-check.mjs
 */
export default async function chatChecks(ctx) {
  const { send, run, shot, sleep, open, check, reachable } = ctx;
  const key = async (k, code, vk) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
  const clickText = (t) => run(`[...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(t)}))?.click()`);
  const exists = (sel) => run(`!!document.querySelector(${JSON.stringify(sel)})`);
  const noSide = () => run(`document.documentElement.scrollWidth <= innerWidth + 1 && [...document.querySelectorAll('.content')].every((e) => e.scrollWidth <= e.clientWidth + 1)`);
  const verdict = (sel) => run(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return 'missing ' + ${JSON.stringify(sel)}; return (${reachable})(el); })()`);
  // Contrast ratio of an element's text colour on the first opaque background up its parents (colours read as rgb()).
  const contrastOf = (sel) => run(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); const nums = (c) => c.match(new RegExp('[0-9.]+', 'g')).map(Number); const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; const L = (c) => { const m = nums(c); return 0.2126 * lin(m[0]) + 0.7152 * lin(m[1]) + 0.0722 * lin(m[2]); }; let bg = null; for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const m = nums(c); if (m.length < 4 || m[3] > 0.9) { bg = c; break; } } const a = L(getComputedStyle(el).color), b = L(bg ?? 'rgb(0,0,0)'); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); })()`);
  const send1 = async (text) => {
    await run(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(80);
    await run(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  };

  // CC_MEM_ONLY=1: just the chat memory checks (quick loop while building them).
  if (process.env.CC_MEM_ONLY) { await memoryChecks(); if (process.env.CC_SHOTS !== '0') await memoryShots(); return; }

  for (const w of [840, 390]) {
    const phone = w === 390;
    const tag = `[chat ${w}]`;
    const popSel = phone ? '.sheet[aria-label="About this chat"]' : '.cc-info';

    // ---- resume: no empty-state flash, lands at the bottom, header is one row ----
    await open('screen=chat&cc=ready', w, 800);
    await sleep(900);
    check(await run(`!document.querySelector('.chat-empty') && document.querySelectorAll('.messages .msg').length > 10`), `${tag} a resumed chat shows its messages and not the empty state`);
    check(await run(`(() => { const s = document.querySelector('.messages'); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; })()`), `${tag} the resumed chat starts at the bottom`);
    check(await run(`(() => { const t = [...document.querySelectorAll('.chat-head > button')].map((b) => Math.round(b.getBoundingClientRect().top)); return t.length >= 3 && Math.max(...t) - Math.min(...t) <= 1; })()`), `${tag} the header controls (New chat, info, Chats) sit on one row`);
    // The page records when the transcript first exists and when the skeleton first appears, from the very first frame.
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const t = window.__cc = { messages: 0, skeleton: 0, empty: false }; new MutationObserver(() => { const now = performance.now(); if (!t.messages && document.querySelector('.messages')) t.messages = now; if (!t.skeleton && document.querySelector('.cc-loading')) t.skeleton = now; if (document.querySelector('.chat-empty')) t.empty = true; }).observe(document, { childList: true, subtree: true }); })()` });
    await open('screen=chat&cc=loading', w, 800);
    await sleep(600);
    const seen = await run(`window.__cc`);
    check(seen.messages > 0 && seen.skeleton - seen.messages >= 140 && !seen.empty, `${tag} while loading, the transcript is blank for 150 ms and then shows a skeleton, never the empty state (blank ${Math.round(seen.skeleton - seen.messages)} ms)`);
    check(await run(`!!document.querySelector('.cc-loading[role=status]') && !document.querySelector('.chat-empty')`), `${tag} the skeleton is announced as a status`);
    await open('screen=chat&cc=error', w, 800);
    check((await exists('.cc-error[role=alert]')) && !(await exists('[aria-label="About this chat"]')), `${tag} a failed first load shows the error block and no info icon`);
    check(await run(`!document.querySelector('.composer textarea').disabled`), `${tag} the composer stays enabled when the first load failed`);
    await open('screen=chat', w, 800);
    check((await exists('.chat-empty')) && !(await exists('[aria-label="About this chat"]')) && !(await exists('.cc-chats-btn')), `${tag} no chat yet: empty state, no info icon, no Chats button`);

    // ---- the info icon: popover (desktop) or sheet (phone) ----
    for (const [state, expectChip] of [['ready', 'Continued from earlier'], ['fresh', 'Fresh start']]) {
      await open(`screen=chat&cc=${state}`, w, 800);
      await sleep(700);
      await key('Shift', 'ShiftLeft', 16); // keyboard modality, so :focus-visible rings can show
      await run(`document.querySelector('[aria-label="About this chat"]').click()`);
      await sleep(350);
      const v = await verdict(popSel);
      check(v === 'ok', `${tag} info (${state}) opens ${phone ? 'a bottom sheet' : 'a popover'} that is visible and unclipped${v === 'ok' ? '' : ' -> ' + v}`);
      check(await run(`document.querySelector('${popSel}').textContent.includes(${JSON.stringify(expectChip)})`), `${tag} info (${state}) says ${expectChip}`);
      check(await run(`[...document.querySelectorAll('${popSel}, ${popSel} .cc-info-body')].every((e) => !getComputedStyle(e).boxShadow.includes('37, 188, 232'))`), `${tag} info (${state}) has no focus ring around the panel itself`);
      if (!phone) check(await run(`document.querySelector('.cc-info').parentElement === document.body && !document.querySelector('.chat-head .cc-info')`), `${tag} the popover is drawn in a portal, not inside the header`);
      check(await noSide(), `${tag} info (${state}) does not widen the page`);
      check(await run(`!/handed off|handoff|origin|segment|filled the model|token/i.test(document.querySelector('${popSel}').textContent)`), `${tag} info (${state}) uses plain words, none of the internal ones`);
      if (phone) {
        const closeV = await verdict('.sheet[aria-label="About this chat"] .cc-close');
        check(closeV === 'ok', `${tag} the info sheet has a visible Close button${closeV === 'ok' ? '' : ' -> ' + closeV}`);
        check(await run(`document.querySelector('.sheet-scrim') !== null && getComputedStyle(document.querySelector('.sheet-scrim')).backgroundColor !== 'rgba(0, 0, 0, 0)'`), `${tag} the info sheet has a dim backdrop`);
        check(await run(`(() => { const t = document.querySelector('.sheet[aria-label="About this chat"] .cc-pop-title').getBoundingClientRect(); const c = document.querySelector('.sheet[aria-label="About this chat"] .cc-close').getBoundingClientRect(); return Math.abs((t.top + t.height / 2) - (c.top + c.height / 2)) <= 2; })()`), `${tag} the sheet title and its Close button are centred on each other`);
        check(await run(`(() => { const t = document.querySelector('.sheet[aria-label="About this chat"] .cc-pop-title').getBoundingClientRect(); const c = document.querySelector('.sheet[aria-label="About this chat"] .cc-close').getBoundingClientRect(); return c.top < t.bottom && c.left > t.left; })()`), `${tag} the sheet title and its Close button share one row`);
        check(await run(`(() => { const r = [...document.querySelectorAll('.sheet[aria-label="About this chat"] .cc-info-rows dd')].map((d) => d.getBoundingClientRect().height); return Math.max(...r) <= 40; })()`), `${tag} the info sheet rows are tight (36 px)`);
      }
      if (state === 'ready') {
        await run(`[...document.querySelectorAll('${popSel} button')].find((b) => /Show summary/.test(b.textContent)).click()`);
        await sleep(250);
        const sv = await verdict(`${popSel} .cc-summary-text`);
        check(sv === 'ok', `${tag} the summary opens inside the info view, visible${sv === 'ok' ? '' : ' -> ' + sv}`);
        await shot(`chat-info-summary-${w}`);
      }
      await key('Escape', 'Escape', 27);
      await sleep(250);
      check((await run(`!document.querySelector('${popSel}')`)) && (await run(`document.activeElement?.getAttribute('aria-label') === 'About this chat'`)), `${tag} Escape closes info and focus goes back to the icon`);
    }

    // ---- lazy history: loader, a page arrives, the place holds, the start of the chat shows ----
    await open('screen=chat&cc=older-slow', w, 800);
    await sleep(500);
    await run(`document.querySelector('.messages').scrollTop = 300`);
    await sleep(500);
    check(await run(`document.querySelector('.cc-top .cc-top-row[role=status]')?.textContent.includes('Loading earlier messages') === true`), `${tag} scrolling up shows "Loading earlier messages"`);
    await open('screen=chat&cc=ready', w, 800);
    await sleep(600);
    const proof = await run(`(async () => { const sc = document.querySelector('.messages'); sc.scrollTop = 500; await new Promise((r) => setTimeout(r, 30));
      const r0 = sc.getBoundingClientRect(); const rows = [...sc.querySelectorAll('.msg')]; const el = rows.find((r) => r.getBoundingClientRect().top > r0.top + 40); const id = el.textContent;
      const before = el.getBoundingClientRect().top; const n0 = rows.length;
      await new Promise((r) => setTimeout(r, 900));
      const el2 = [...sc.querySelectorAll('.msg')].find((r) => r.textContent === id); return { delta: Math.abs(el2.getBoundingClientRect().top - before), added: sc.querySelectorAll('.msg').length - n0 }; })()`);
    check(proof.added >= 20, `${tag} an older page loads as the owner nears the top (${proof.added} rows added)`);
    check(proof.delta <= 1, `${tag} the row the owner is reading moves by at most 1 px when the page is added (moved ${proof.delta.toFixed(2)} px)`);
    for (let i = 0; i < 8; i++) { await run(`document.querySelector('.messages').scrollTop = 0`); await sleep(450); }
    check(await run(`document.querySelector('.cc-start')?.textContent.includes('This is where the chat begins') === true && /Started .* \\d{4}, \\d\\d:\\d\\d/.test(document.querySelector('.cc-start').textContent)`), `${tag} the start of the chat is marked with its date`);
    check(await run(`document.querySelectorAll('.messages .msg').length >= 100 && new Set([...document.querySelectorAll('.messages .msg')].map((m) => m.textContent)).size >= 6`), `${tag} the whole chat is there once, nothing doubled (${await run(`document.querySelectorAll('.messages .msg').length`)} rows)`);
    await open('screen=chat&cc=older-error', w, 800);
    await sleep(500);
    await run(`document.querySelector('.messages').scrollTop = 300`);
    await sleep(700);
    check(await run(`document.querySelector('.cc-top [role=alert]')?.textContent.includes("Couldn't load earlier messages") === true`), `${tag} a failed older page says so, with Try again`);
    const n1 = await run(`document.querySelectorAll('.messages .msg').length`);
    await sleep(900);
    check((await run(`document.querySelectorAll('.messages .msg').length`)) === n1, `${tag} the loader does not retry by itself while in error`);
    await clickText('Try again');
    await sleep(700);
    check((await run(`document.querySelectorAll('.messages .msg').length`)) > n1 && !(await exists('.cc-top [role=alert]')), `${tag} Try again loads the page`);

    // ---- the handoff seam ----
    await open('screen=chat&cc=ready', w, 800);
    await sleep(500);
    for (let i = 0; i < 3; i++) { await run(`document.querySelector('.messages').scrollTop = 0`); await sleep(450); }
    await run(`document.querySelector('.cc-seam .cc-pill').scrollIntoView({ block: 'center' })`);
    check(await run(`!!document.querySelector('.msg-marker') && !!document.querySelector('.cc-seam') && document.querySelector('.cc-seam .cc-pill').tagName === 'BUTTON' && document.querySelector('.msg-marker').tagName !== 'BUTTON'`), `${tag} the seam is its own control, distinct from the model line`);
    await run(`document.querySelector('.cc-seam .cc-pill.interactive').click()`);
    await sleep(300);
    await run(`document.querySelector('.cc-seam-card').scrollIntoView({ block: 'nearest' })`);
    const seamV = await verdict('.cc-seam-card .cc-summary-text');
    check(seamV === 'ok', `${tag} clicking the seam opens its summary, visible and unclipped${seamV === 'ok' ? '' : ' -> ' + seamV}`);
    check(await run(`document.querySelector('.cc-seam .cc-pill').getAttribute('aria-expanded') === 'true'`), `${tag} the seam pill reports expanded`);
    check(await run(`(() => { const p = document.querySelector('.cc-seam .cc-pill'); const c = p.querySelector('.cc-chev').getBoundingClientRect(); const r = p.getBoundingClientRect(); const l = p.querySelector('.cc-pill-label'); return r.height <= 46 && l.getClientRects().length === 1 && l.getBoundingClientRect().height < 24 && Math.abs((c.top + c.height / 2) - (r.top + r.height / 2)) <= 2; })()`), `${tag} the seam pill is one line with its chevron centred`);
    check(await run(`(() => { const sub = document.querySelector('.cc-seam-sub'); const fs = parseFloat(getComputedStyle(sub).fontSize); const lum = (c) => { const m = c.match(/\\d+(\\.\\d+)?/g).map(Number).slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; }; const a = lum(getComputedStyle(sub).color), b = lum(getComputedStyle(document.querySelector('.messages')).backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.querySelector('.chat')).backgroundColor : getComputedStyle(document.querySelector('.messages')).backgroundColor); const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); return fs >= 12.5 && ratio >= 4.5; })()`), `${tag} the line under the seam is at least 12.5 px and passes 4.5:1 contrast`);
    check(await run(`!/handed off|handoff|filled the model|segment/i.test(document.querySelector('.cc-seam').textContent)`), `${tag} the seam uses plain words`);

    // ---- New chat: a fresh view, a way back, no stacking ----
    await open('screen=chat&cc=ready', w, 800);
    await sleep(700);
    const chatsX = () => run(`Math.round([...document.querySelectorAll('.chat-head button')].find((b) => b.textContent.trim() === 'Chats').getBoundingClientRect().left)`);
    const x0 = await chatsX();
    await clickText('New chat');
    await sleep(500);
    check((await chatsX()) === x0, `${tag} the Chats button does not move when the info icon goes away (x ${x0} -> ${await chatsX()})`);
    check((await exists('.chat-empty')) && !(await exists('.messages .msg')) && !(await exists('[aria-label="About this chat"]')), `${tag} New chat shows the fresh view with nothing above it and no info icon`);
    check((await run(`!!document.querySelector('.cc-back')`)) && (await run(`document.querySelector('.cc-back').textContent.includes('Back to previous chat')`)), `${tag} the fresh view offers "Back to previous chat"`);
    const backC = await contrastOf('.cc-back');
    const backH = await run(`document.querySelector('.cc-back').getBoundingClientRect().height`);
    check(backC >= 4.5 && backH >= (phone ? 44 : 36) && (await run(`getComputedStyle(document.querySelector('.cc-back')).borderTopWidth !== '0px'`)), `${tag} "Back to previous chat" is a bordered button with readable text (${backC.toFixed(1)}:1) and a ${phone ? '44' : '36'} px target (${Math.round(backH)} px)`);
    await clickText('New chat');
    await sleep(300);
    check((await run(`document.querySelectorAll('.chat-empty').length === 1`)) && (await run(`document.activeElement === document.querySelector('.composer textarea')`)), `${tag} New chat again changes nothing and focuses the composer`);
    await clickText('Back to previous chat');
    await sleep(900);
    check((await run(`document.querySelectorAll('.messages .msg').length > 10 && !document.querySelector('.chat-empty')`)) && (await exists('[aria-label="About this chat"]')) && !(await exists('.cc-back')), `${tag} Back to previous chat restores the chat`);
    await clickText('New chat');
    await sleep(400);
    await send1('A new topic');
    await sleep(1500);
    check(!(await exists('.cc-back')) && (await run(`document.querySelectorAll('.messages .msg.user').length === 1`)), `${tag} after the first message the way back is gone and only the new chat shows`);

    // ---- the Chats list ----
    await open('screen=chat&cc=ready', w, 800);
    await sleep(800);
    const chatsPop = phone ? '.sheet[aria-label="Chats"]' : '.cc-chats';
    await key('Shift', 'ShiftLeft', 16);
    await run(`[...document.querySelectorAll('.chat-head button')].find((b) => b.textContent.trim() === 'Chats').click()`);
    await sleep(500);
    const cv = await verdict(chatsPop);
    check(cv === 'ok', `${tag} Chats opens ${phone ? 'a sheet' : 'a popover'} that is visible and unclipped${cv === 'ok' ? '' : ' -> ' + cv}`);
    check(await noSide(), `${tag} Chats does not widen the page`);
    check(await run(`document.querySelectorAll('${chatsPop} [role=option]').length >= 5 && document.querySelector('${chatsPop} [role=option][aria-selected=true]')?.textContent.includes('Stuttgart') && !!document.querySelector('${chatsPop} [aria-selected=true] .cc-row-now')`), `${tag} Chats lists previous chats and marks the current one`);
    const rowV = await run(`(() => { const rows = [...document.querySelectorAll('${chatsPop} [role=option]')].slice(0, 4); const f = ${reachable}; for (const r of rows) { const v = f(r); if (v !== 'ok') return r.textContent.slice(0, 20) + ' ' + v; } return 'ok'; })()`);
    check(rowV === 'ok', `${tag} the first rows of the list are visible and clickable${rowV === 'ok' ? '' : ' -> ' + rowV}`);
    check(await run(`document.activeElement?.getAttribute('role') === 'listbox'`), `${tag} focus is on the list when it opens`);
    check(await run(`[...document.querySelectorAll('${chatsPop}, ${chatsPop} .cc-chats-body')].every((e) => !getComputedStyle(e).boxShadow.includes('37, 188, 232'))`), `${tag} the Chats panel has no focus ring around itself`);
    check(await run(`(() => { const l = [...document.querySelectorAll('${chatsPop} .cc-row-title')].map((t) => Math.round(t.getBoundingClientRect().left)); return l.length >= 5 && Math.max(...l) - Math.min(...l) <= 1; })()`), `${tag} chat titles line up whether or not the chat has a lock`);
    check(await run(`!/handed off|handoff|segment|origin/i.test(document.querySelector('${chatsPop}').textContent)`), `${tag} the Chats list uses plain words`);
    if (phone) {
      const cl = await verdict('.sheet[aria-label="Chats"] .cc-close');
      check(cl === 'ok' && (await run(`document.querySelector('.sheet-scrim') !== null`)), `${tag} the Chats sheet has a visible Close button and a backdrop${cl === 'ok' ? '' : ' -> ' + cl}`);
    }
    await key('ArrowDown', 'ArrowDown', 40);
    await sleep(120);
    check(await run(`document.querySelector('${chatsPop} [role=listbox]').getAttribute('aria-activedescendant') === document.querySelectorAll('${chatsPop} [role=option]')[1].id`), `${tag} the down arrow moves the cursor to the next chat`);
    check(await run(`(() => { const l = document.querySelector('${chatsPop} [role=listbox]'); const cs = getComputedStyle(l); const row = document.querySelector('${chatsPop} .cc-chat-row.cursor'); return (cs.outlineStyle === 'none' || cs.outlineWidth === '0px') && cs.boxShadow === 'none' && getComputedStyle(row).boxShadow !== 'none'; })()`), `${tag} the list shows one focus style, on the active row only`);
    await shot(`chat-chats-open-${w}`);
    await key('Escape', 'Escape', 27);
    await sleep(250);
    check((await run(`!document.querySelector('${chatsPop}')`)) && (await run(`document.activeElement?.textContent.trim() === 'Chats'`)), `${tag} Escape closes Chats and focus goes back to the button`);
    await run(`[...document.querySelectorAll('.chat-head button')].find((b) => b.textContent.trim() === 'Chats').click()`);
    await sleep(400);
    await key('ArrowDown', 'ArrowDown', 40);
    await key('Enter', 'Enter', 13);
    await sleep(900);
    check((await run(`!document.querySelector('${chatsPop}')`)) && (await run(`document.querySelectorAll('.messages .msg').length === 8`)), `${tag} Enter on a chat closes the list and opens that chat (8 messages)`);
    check(await run(`document.activeElement === document.querySelector('.composer textarea')`), `${tag} after Enter the composer has focus`);
    check(await run(`(() => { const t = [...document.querySelectorAll('.chat-head > button')].map((b) => Math.round(b.getBoundingClientRect().top)); return Math.max(...t) - Math.min(...t) <= 1; })()`), `${tag} the header stays one row after opening a chat`);
    await open('screen=chat&cc=chats-many&ccmore=error', w, 800);
    await sleep(700);
    await run(`[...document.querySelectorAll('.chat-head button')].find((b) => b.textContent.trim() === 'Chats').click()`);
    await sleep(400);
    await run(`document.querySelector('.cc-chat-list').scrollTop = 99999`);
    await sleep(900);
    check(await run(`document.querySelector('.cc-chats-foot [role=alert], .cc-chats-foot')?.textContent.includes("Couldn't load more chats") === true`), `${tag} a failed next page of chats says so inside the list`);

    // ---- the jump pill: scrolled up while a reply streams ----
    await open('screen=chat&cc=ready', w, 800);
    await sleep(700);
    await send1('Tell me more');
    await sleep(60);
    await run(`document.querySelector('.messages').scrollTop = 300`);
    await sleep(350);
    const pillV = await verdict('.cc-jump');
    check(pillV === 'ok' && (await run(`document.querySelector('.cc-jump').textContent.includes('JARVIS is replying')`)), `${tag} scrolled up while a reply streams, a "JARVIS is replying" pill is visible${pillV === 'ok' ? '' : ' -> ' + pillV}`);
    const top0 = await run(`document.querySelector('.messages').scrollTop`);
    await sleep(900);
    check((await run(`Math.abs(document.querySelector('.messages').scrollTop - ${top0}) < 400`)), `${tag} the streaming reply does not drag the owner down while they read older messages`);
    await run(`document.querySelector('.cc-jump').click()`);
    await sleep(1800);
    check((await run(`(() => { const s = document.querySelector('.messages'); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; })()`)) && !(await exists('.cc-jump')), `${tag} the pill takes the owner to the newest message and goes away`);

    // ---- the Chats button stays while its list loads ----
    await open('screen=chat&cc=chats-slow', w, 800);
    await sleep(900);
    check(await run(`!![...document.querySelectorAll('.chat-head button')].find((b) => b.textContent.trim() === 'Chats')`), `${tag} the Chats button is there while the list is still loading`);
    await run(`[...document.querySelectorAll('.chat-head button')].find((b) => b.textContent.trim() === 'Chats').click()`);
    await sleep(500);
    check(await run(`document.querySelector('[role=status]')?.textContent.includes('Loading your chats') || !!document.querySelector('.cc-chats-skel')`), `${tag} the open list shows its loading rows`);
    await shot(`chat-chats-loading-${w}`);

    // ---- a Private chat: the banner sits under the messages, never over them ----
    await open('screen=chat&cc=private', w, 800);
    await sleep(900);
    check(await run(`(() => { const s = document.querySelector('.messages'); const last = [...s.querySelectorAll('.msg')].at(-1).getBoundingClientRect(); const note = document.querySelector('.chat-note.private').getBoundingClientRect(); return s.scrollHeight - s.scrollTop - s.clientHeight < 4 && last.bottom <= note.top + 1; })()`), `${tag} in a Private chat the newest message ends above the banner and the scroller is at the bottom`);

    // ---- the model line keeps its hairlines and sits with the seam in one frame ----
    await open('screen=chat&cc=ready', w, 800);
    await sleep(900);
    check(await run(`(() => { const m = document.querySelector('.msg-marker'); const bef = getComputedStyle(m, '::before'); return bef.display !== 'none' && m.getBoundingClientRect().height < 40; })()`), `${tag} the model line keeps its hairlines and does not stack into a tall block`);
    check(await run(`(() => { const a = document.querySelector('.cc-seam').getBoundingClientRect(), b = document.querySelector('.msg-marker').getBoundingClientRect(), s = document.querySelector('.messages').getBoundingClientRect(); return a.top >= s.top && b.bottom <= s.bottom; })()`), `${tag} the seam and the model line are both fully in view in one frame`);

    // ---- compaction line, then the seam ----
    await open('screen=chat&cc=compact&compactms=3500', w, 800);
    await sleep(700);
    await send1('Please also check the hotel near the venue');
    await sleep(900);
    check(await run(`document.querySelector('.cc-compact[role=status]')?.textContent.includes('Compacting this chat') === true && !!document.querySelector('.cc-compact .spinner')`), `${tag} the compaction line shows while the chat is compacted`);
    check(await run(`document.querySelectorAll('.messages .msg').length > 20 && !!document.querySelector('.cc-compact').previousElementSibling`), `${tag} older messages stay visible above the compaction line`);
    const c0 = await run(`document.querySelector('.cc-elapsed').textContent`);
    await sleep(1300);
    const c1 = await run(`document.querySelector('.cc-elapsed').textContent`);
    check(c0 !== c1 && /^\d+s$/.test(c1), `${tag} the compaction counter moves (${c0} -> ${c1})`);
    const cv2 = await verdict('.cc-compact');
    check(cv2 === 'ok', `${tag} the compaction line is visible${cv2 === 'ok' ? '' : ' -> ' + cv2}`);
    await shot(`chat-compacting-${w}`);
    await sleep(3000);
    check(await run(`!document.querySelector('.cc-compact')`), `${tag} the compaction line is gone when the handoff is done`);
    check(await run(`(() => { const kids = [...document.querySelector('.messages').children]; const seam = kids.findLastIndex((k) => k.classList.contains('cc-seam') && k.textContent.includes('Chat compacted')); const mine = kids.findIndex((k) => k.textContent.includes('Please also check the hotel')); return seam > 0 && mine === seam + 1; })()`), `${tag} the line settles into the seam and the owner's message sits below it`);
    await shot(`chat-compacted-${w}`);
  }
  await memoryChecks();
  if (process.env.CC_SHOTS !== '0') await memoryShots();

  // ===================================================================================================================
  // Chat memory: the footer meter, its panel, Compact now (docs/design/CHAT-CONTINUITY.md, revision 3, checks R3.12)
  // ===================================================================================================================
  async function memoryChecks() {
    const calls = () => run(`window.__ccCalls?.compact ?? 0`);
    const memOpen = async (cc, w, extra = '', h = 800) => { await open(`screen=chat&cc=${cc}${extra}`, w, h); await sleep(1300); };
    const meterText = () => run(`document.querySelector('.composer-bar .cc-mem')?.textContent.trim() ?? null`);
    const popSel = (w) => (w === 390 ? '.sheet[aria-label="Chat memory"]' : '.cc-mem-pop');
    const openPanel = async () => { await run(`document.querySelector('.composer-bar .cc-mem').click()`); await sleep(350); };
    const DLG = `[role=dialog][aria-label="Chat memory"]`;
    const btn = (label) => `[...document.querySelectorAll('${DLG} button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
    const cn = btn('Compact now');
    const rgbOf = (cssVar) => run(`(() => { const d = document.createElement('div'); d.style.color = 'var(${cssVar})'; document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`);
    const fillColor = () => run(`getComputedStyle(document.querySelector('.composer-bar .cc-mem-fill')).backgroundColor`);

    // Class names stay in their own file: nothing else may define cc-mem, cc-notice or cc-foot (a past collision was .cc-head).
    {
      const { readdirSync, readFileSync, statSync } = await import('node:fs');
      const { join, dirname } = await import('node:path');
      const { fileURLToPath } = await import('node:url');
      const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
      const css = [];
      const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.css') && !p.endsWith('chat-continuity.css')) css.push(p); } };
      walk(src);
      const bad = css.filter((p) => /\.cc-(mem|notice|foot)\b/.test(readFileSync(p, 'utf8')));
      check(bad.length === 0, `the memory meter's class names are defined only in chat-continuity.css (also in: ${bad.join(', ') || 'none'})`);
    }

    // The preview freezes every transition (screenshots are taken at any instant), so motion is read from the stylesheet rules themselves.
    await memOpen('mem-calm', 840);
    const motion = await run(`(() => { const out = { base: null, reduced: null }; const walk = (rules, media) => { for (const r of rules) { if (r.selectorText === '.cc-mem-fill') { if (media) out.reduced = r.style.transitionProperty; else out.base = r.style.transition; } if (r.cssRules && r.conditionText !== undefined) walk(r.cssRules, r.conditionText.includes('prefers-reduced-motion: reduce') ? true : media); } }; for (const s of document.styleSheets) { try { walk(s.cssRules, false); } catch (e) {} } return out; })()`);
    check(/240ms/.test(motion.base ?? ''), `[memory] the bar eases over 240 ms (rule says "${motion.base}")`);
    check(motion.reduced === 'none', `[memory] with reduced motion the bar does not animate (rule says "${motion.reduced}")`);

    for (const w of [840, 390]) {
      const phone = w === 390;
      const tag = `[memory ${w}]`;
      const pop = popSel(w);

      // 1-3: the meter in the footer
      await memOpen('mem-calm', w);
      const text = await meterText();
      check(phone ? /^48K of 128K$/.test(text) : /^About 48K of 128K used$/.test(text), `${tag} the footer meter says the number in words ("${text}")`);
      check(await run(`!!document.querySelector('.composer-bar .cc-mem') && document.querySelector('.composer-bar .cc-mem').tagName === 'BUTTON'`), `${tag} the meter is a button in the composer footer`);
      const hh = await run(`document.querySelector('.composer-bar .cc-mem').getBoundingClientRect().height`);
      check(hh >= (phone ? 44 : 32), `${tag} the meter is at least ${phone ? 44 : 32} px tall (${Math.round(hh)} px)`);
      const meter = await run(`(() => { const b = document.querySelector('.composer-bar .cc-mem-bar'); return { role: b.getAttribute('role'), min: b.getAttribute('aria-valuemin'), max: b.getAttribute('aria-valuemax'), now: b.getAttribute('aria-valuenow'), text: b.getAttribute('aria-valuetext'), label: b.getAttribute('aria-label'), hidden: b.getAttribute('aria-hidden') }; })()`);
      check(meter.role === 'meter' && meter.min === '0' && meter.max === '100' && meter.now === String(Math.round((48000 / 128000) * 100)) && meter.label === 'Chat memory', `${tag} the bar is a meter, 0 to 100, now ${meter.now} (48K of the 128K the model has)`);
      check(meter.text === 'About 48K of 128K used' && (phone || meter.text === text), `${tag} the meter's value text is the words the owner sees${phone ? ' (the phone button shortens them)' : ''}`);
      check(meter.hidden === 'true', `${tag} in the button the bar is hidden from a screen reader (the button's label carries it)`);
      check(await run(`document.querySelector('.composer-bar .cc-mem').getAttribute('aria-label') === 'Chat memory: about 48K of 128K used. Open details'`), `${tag} the button has the full spoken label`);
      const geo = await run(`(() => { const t = document.querySelector('.composer-bar .cc-mem-bar').getBoundingClientRect(), f = document.querySelector('.composer-bar .cc-mem-fill').getBoundingClientRect(), k = document.querySelector('.composer-bar .cc-mem-tick').getBoundingClientRect(), r = document.querySelector('.composer-bar .cc-mem-reserve').getBoundingClientRect(); return { track: t.width, fill: f.width, tick: k.left + k.width / 2 - t.left, h: t.height, kw: k.width, reserve: r.left - t.left }; })()`);
      check(Math.abs(geo.fill - geo.track * (48 / 128)) <= 1, `${tag} the fill is 48K of the model's 128K, ${(48 / 128 * 100).toFixed(1)}% of the track (${geo.fill.toFixed(1)} of ${geo.track} px)`);
      check(Math.abs(geo.tick - geo.track * 0.75 * (110 / 128)) <= 1 && geo.h === 4 && geo.kw === 2, `${tag} the mark sits where JARVIS compacts, 75% of the usable 110K (${geo.tick.toFixed(1)} of ${geo.track} px), 2 px wide on a 4 px bar`);
      check(Math.abs(geo.reserve - geo.track * (110 / 128)) <= 1, `${tag} the end kept free for the answer starts at 110K of 128K (${geo.reserve.toFixed(1)} of ${geo.track} px)`);

      // 4: colour by level
      for (const [cc, v] of [['mem-calm', '--brand-primary'], ['mem-info', '--status-info'], ['mem-warn', '--status-warning'], ['mem-full', '--status-warning']]) {
        await memOpen(cc, w);
        check((await fillColor()) === (await rgbOf(v)), `${tag} ${cc}: the fill is ${v}`);
        if (cc === 'mem-full') check(await run(`!!document.querySelector('.composer-bar .cc-mem .cc-mem-text svg')`), `${tag} at 97% the footer text gets a warning icon`);
        if (cc === 'mem-warn') check(await run(`!document.querySelector('.composer-bar .cc-mem .cc-mem-text svg')`), `${tag} at 80% there is no icon, only the colour change`);
        if (cc === 'mem-info') check(await run(`!!document.querySelector('.composer-bar .cc-mem[data-level=info] .cc-mem-text svg')`), `${tag} filling up has its own icon, not only a different colour`);
        if (cc === 'mem-calm') check(await run(`!document.querySelector('.composer-bar .cc-mem .cc-mem-text svg')`), `${tag} calm has no icon`);
        const tc = await run(`(() => { const nums = (c) => c.match(new RegExp('[0-9.]+', 'g')).map(Number); const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; const L = (c) => { const m = nums(c); return 0.2126 * lin(m[0]) + 0.7152 * lin(m[1]) + 0.0722 * lin(m[2]); }; const ratio = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }; const k = getComputedStyle(document.querySelector('.composer-bar .cc-mem-tick')); const fill = getComputedStyle(document.querySelector('.composer-bar .cc-mem-fill')).backgroundColor; const track = getComputedStyle(document.querySelector('.composer-bar .cc-mem-bar')).backgroundColor; const edge = k.boxShadow.match(new RegExp('rgb[a]?\\([^)]*\\)'))?.[0] ?? k.backgroundColor; return { core: ratio(k.backgroundColor, fill), edge: ratio(edge, track) }; })()`);
        check(tc.core >= 3 && tc.edge >= 3, `${tag} ${cc}: the mark shows over the fill (${tc.core.toFixed(1)}:1) and over the empty track (${tc.edge.toFixed(1)}:1)`);
        if (cc === 'mem-full') {
          const fw = await run(`({ w: parseInt(getComputedStyle(document.querySelector('.composer-bar .cc-mem')).fontWeight), ring: getComputedStyle(document.querySelector('.composer-bar .cc-mem')).boxShadow !== 'none' })`);
          check(fw.w >= 600 && fw.ring, `${tag} full looks heavier than warn: bold text and an outline, with the icon`);
        }
      }

      await memOpen('mem-info', w);
      await openPanel();
      check(await run(`document.querySelector('${pop}').innerText.includes('Filling up.') && !document.querySelector('${pop}').innerText.includes('Plenty of room.')`), `${tag} the filling panel says "Filling up." in words, not only in colour`);
      await run(`document.querySelector('.composer-bar .cc-mem').click()`);
      await memOpen('mem-warn', w);
      await openPanel();
      check(await run(`(() => { const t = document.querySelector('${pop}').innerText; const f = document.querySelector('${pop} .cc-mem-fill').getBoundingClientRect().width, k = document.querySelector('${pop} .cc-mem-tick').getBoundingClientRect(), b = document.querySelector('${pop} .cc-mem-bar').getBoundingClientRect(); return t.includes('Past the mark') && !/nearly full/i.test(t) && f > k.left + 1 - b.left; })()`), `${tag} the warning panel says "Past the mark" and the fill really is past the mark on the bar`);
      await run(`document.querySelector('.composer-bar .cc-mem').click()`);

      // 5: the header is unchanged and nothing overflows; the model line gives way before the meter
      await memOpen('mem-calm', w);
      check(await run(`(() => { const h = document.querySelector('.chat-head'); const names = [...h.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim()); return !h.querySelector('.cc-mem') && names[0] === 'New chat' && names[1] === 'About this chat' && names[2].startsWith('Chats'); })()`), `${tag} the header is unchanged (New chat, info, Chats) and has no meter`);
      check(await run(`(() => { const e = document.querySelector('.composer-bar'); const c = document.querySelector('.cc-foot'); return e.scrollWidth <= e.clientWidth + 1 && c.scrollWidth <= c.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; })()`), `${tag} nothing in the footer overflows`);
      const wide = await run(`({ meter: document.querySelector('.composer-bar .cc-mem').getBoundingClientRect().width, model: document.querySelector('.am-answering').getBoundingClientRect().width })`);
      if (phone) {
        // The left label never shrinks to a stub, and the meter never changes width or moves the label by state.
        for (const vw of [390, 320]) {
          const seen = [];
          for (const cc of ['mem-calm', 'mem-info', 'mem-warn', 'mem-full']) {
            await open(`screen=chat&cc=${cc}`, vw, 700);
            await sleep(1300);
            seen.push(await run(`(() => { const t = document.querySelector('.am-answering-text'); const a = document.querySelector('.am-answering').getBoundingClientRect(); return { right: a.right, meter: document.querySelector('.composer-bar .cc-mem').getBoundingClientRect().width, textW: t.clientWidth, cut: t.scrollWidth > t.clientWidth, text: t.innerText, over: document.querySelector('.composer-bar').scrollWidth > document.querySelector('.composer-bar').clientWidth + 1 }; })()`));
            if (cc === 'mem-full') await shot(`14-mem-footer-${vw}`);
          }
          check(seen.every((x) => !x.cut || x.textW >= 40) && seen.every((x) => !x.over), `[memory ${vw}] the model name is never cut to a stub (shows "${seen[0].text}", ${Math.round(seen[0].textW)} px${seen.some((x) => x.cut) ? ', ellipsis' : ''}) and the footer does not overflow`);
          check(seen.every((x) => Math.abs(x.right - seen[0].right) <= 1 && Math.abs(x.meter - seen[0].meter) <= 1), `[memory ${vw}] the meter and the model name stay put between calm, filling, warning and full (right edge ${seen.map((x) => Math.round(x.right)).join('/')}, meter ${seen.map((x) => Math.round(x.meter)).join('/')} px)`);
          check(!/^Answering/.test(seen[0].text) && seen[0].text.length >= 4, `[memory ${vw}] the phone drops "Answering with" and keeps the name ("${seen[0].text}")`);
        }
        await open('screen=chat&cc=mem-calm', 390, 800);
        await sleep(1300);
      }

      // 6-8: the panel
      await memOpen('mem-calm', w);
      await key('Shift', 'ShiftLeft', 16);
      await openPanel();
      check(await run(`!!document.querySelector('${pop}') && document.querySelector('.composer-bar .cc-mem').getAttribute('aria-expanded') === 'true' && !!document.querySelector('${DLG}')`), `${tag} the meter opens the "Chat memory" dialog${phone ? ' in a sheet' : ''} and reports expanded`);
      check(await run(`document.querySelector('${DLG}').contains(document.activeElement)`), `${tag} focus moves into the panel`);
      const pv = await verdict(`${pop}`);
      check(pv === 'ok', `${tag} the panel is visible and unclipped${pv === 'ok' ? '' : ' -> ' + pv}`);
      const panelText = await run(`document.querySelector('${pop}').innerText`);
      check(panelText.includes('Smart') && panelText.includes('Plenty of room.') && panelText.includes('shaded end') && panelText.includes('JARVIS compacts on its own at the mark.'), `${tag} the panel names the model ("Smart"), says "Plenty of room." and explains the shaded end and the mark`);
      check(panelText.split('About 48K of 128K used').length === 2, `${tag} the number line appears exactly once in the panel`);
      check(!/token|context window|ratio|handoff|handed/i.test(panelText), `${tag} the panel uses the owner's words only`);
      check(await run(`(() => { const m = document.querySelector('${pop} [role=meter]'); const line = document.querySelector('${pop} .cc-mem-line'); return m.getAttribute('aria-valuetext') === 'About 48K of 128K used' && m.getAttribute('aria-hidden') !== 'true' && line.getAttribute('aria-hidden') === 'true'; })()`), `${tag} in the panel the bar is the meter and the visible number line is hidden from a screen reader (read once)`);
      const pgeo = await run(`(() => { const t = document.querySelector('${pop} .cc-mem-bar').getBoundingClientRect(), f = document.querySelector('${pop} .cc-mem-fill').getBoundingClientRect(), k = document.querySelector('${pop} .cc-mem-tick').getBoundingClientRect(); return { track: t.width, fill: f.width, tick: k.left + k.width / 2 - t.left, h: t.height, kw: k.width }; })()`);
      check(Math.abs(pgeo.fill - pgeo.track * (48 / 128)) <= 1 && Math.abs(pgeo.tick - pgeo.track * 0.75 * (110 / 128)) <= 1 && pgeo.h === 8 && pgeo.kw === 2, `${tag} the panel bar is 8 px high, filled ${(pgeo.fill / pgeo.track * 100).toFixed(1)}%, with the 2 px mark at ${(pgeo.tick / pgeo.track * 100).toFixed(1)}%`);
      const box = await run(`(() => { const r = document.querySelector('${pop}').getBoundingClientRect(), m = document.querySelector('.composer-bar .cc-mem').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, meterTop: m.top, w: innerWidth, h: innerHeight }; })()`);
      if (!phone) check(box.bottom <= box.meterTop && box.left >= 8 && box.right <= box.w - 8 && box.top >= 8 && box.bottom <= box.h - 8, `${tag} the popover opens upward from the meter and stays 8 px inside the window (bottom ${Math.round(box.bottom)} <= meter top ${Math.round(box.meterTop)})`);
      else check(box.left >= 0 && box.right <= box.w && box.top >= 0 && box.bottom <= box.h && box.bottom - box.top <= box.h * 0.6 + 1, `${tag} the sheet stays inside the window and is at most 60% tall (${Math.round(box.bottom - box.top)} of ${box.h} px)`);
      check(await noSide(), `${tag} the open panel does not widen the page`);
      const helpC = await contrastOf(`${pop} .cc-mem-help`);
      const stateC = await contrastOf(`${pop} .cc-mem-state`);
      check(helpC >= 4.5 && stateC >= 4.5, `${tag} the panel's small text passes 4.5:1 (${helpC.toFixed(1)}:1, ${stateC.toFixed(1)}:1)`);
      const cb = await run(`(() => { const b = document.querySelector('${pop} .cc-mem-compact'); const r = b.getBoundingClientRect(), p = document.querySelector('${pop} .cc-mem-body').getBoundingClientRect(); return { h: r.height, w: r.width, pw: p.width }; })()`);
      check(cb.h >= (phone ? 44 : 38) && cb.w >= cb.pw - 2, `${tag} "Compact now" is full width and ${phone ? '44' : '38'} px tall (${Math.round(cb.h)} px)`);
      if (phone) {
        const cl = await verdict('.sheet[aria-label="Chat memory"] .cc-close');
        check(cl === 'ok' && (await run(`document.querySelector('.sheet-scrim') !== null`)), `${tag} the memory sheet has a visible Close button and a backdrop${cl === 'ok' ? '' : ' -> ' + cl}`);
      }
      await key('Escape', 'Escape', 27);
      await sleep(300);
      check((await run(`!document.querySelector('${DLG}')`)) && (await run(`document.activeElement === document.querySelector('.composer-bar .cc-mem')`)), `${tag} Escape closes the panel and focus returns to the meter`);
      await openPanel();
      if (!phone) {
        await run(`document.querySelector('.messages').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
        await sleep(300);
        check(await run(`!document.querySelector('.cc-mem-pop')`), `${tag} a click outside closes the popover`);
      } else {
        await run(`document.querySelector('.sheet-scrim').click()`);
        await sleep(300);
        check(await run(`!document.querySelector('.sheet')`), `${tag} the scrim closes the sheet`);
      }

      // 9: unknown and loading never block sending
      await memOpen('mem-unknown', w);
      check((await meterText()) === 'Memory unknown' && (await run(`!document.querySelector('.composer-bar .cc-mem-bar') && document.querySelector('.composer-bar .cc-mem').tagName === 'BUTTON'`)), `${tag} when the numbers cannot be read the footer says "Memory unknown" with no bar`);
      check(await run(`!document.querySelector('.composer textarea').disabled`), `${tag} the composer stays enabled`);
      await send1('Still works');
      await sleep(1500);
      check(await run(`[...document.querySelectorAll('.messages .msg.user')].at(-1)?.textContent.includes('Still works') === true`), `${tag} typing and Enter still sends while the memory is unknown`);
      await openPanel();
      check((await run(`document.querySelector('${pop}').innerText.includes('could not check this chat’s memory just now')`)) && (await run(`!!document.querySelector('${pop} button.cc-mem-retry')`)) && (await run(`!document.querySelector('${pop} .cc-mem-compact')`)), `${tag} the panel for an unknown memory explains calmly and offers Try again, with no Compact now`);
      await run(`document.querySelector('${pop} button.cc-mem-retry').click()`);
      await sleep(500);
      check(await run(`!!document.querySelector('${DLG} button.cc-mem-retry')`), `${tag} Try again keeps the panel steady while the memory is still unknown`);
      await memOpen('mem-loading', w);
      await run(`window.scrollTo(0, 0)`);
      const early = await run(`(() => { const m = document.querySelector('.am-answering').getBoundingClientRect(), s = document.querySelector('.composer button.primary').getBoundingClientRect(); const k = document.querySelector('.cc-mem-skel'); return { skel: !!k && k.getAttribute('aria-busy') === 'true', label: k?.getAttribute('aria-label'), tag: k?.tagName, mw: m.width, ml: m.left, sl: s.left }; })()`);
      check(await run(`document.querySelector('.cc-mem-skel')?.textContent.includes('Checking memory') === true`), `${tag} the loading state says "Checking memory" to a screen reader`);
      check(early.skel && early.label === 'Chat memory, checking' && early.tag === 'SPAN', `${tag} a slow first load shows a skeleton that says it is checking and is not a button`);
      await sleep(3600);
      const late = await run(`(() => { const m = document.querySelector('.am-answering').getBoundingClientRect(), s = document.querySelector('.composer button.primary').getBoundingClientRect(); return { skel: !!document.querySelector('.cc-mem-skel'), btn: !!document.querySelector('.composer-bar button.cc-mem'), mw: m.width, ml: m.left, sl: s.left }; })()`);
      check(!late.skel && late.btn, `${tag} the skeleton is replaced by the meter when it arrives`);
      check(Math.abs(late.ml - early.ml) <= 1 && Math.abs(late.sl - early.sl) <= 1 && Math.abs(late.mw - early.mw) <= (phone ? 24 : 1), `${tag} the model line and Send hold their place when the meter arrives (model ${Math.round(early.mw)} -> ${Math.round(late.mw)} px, Send x ${Math.round(early.sl)} -> ${Math.round(late.sl)})`);
      await memOpen('mem-calm', w);
      check(await run(`!document.querySelector('.cc-mem-skel')`), `${tag} a fast answer shows no skeleton at all`);

      // 10: Compact now, disabled
      await memOpen('mem-disabled', w);
      await openPanel();
      check(await run(`(() => { const b = ${cn}; b.focus(); return b.getAttribute('aria-disabled') === 'true' && !b.disabled && document.activeElement === b; })()`), `${tag} with nothing to summarize, "Compact now" is aria-disabled but still focusable`);
      await run(`${cn}?.click()`);
      await sleep(300);
      check(((await calls()) === 0) && (await run(`!document.querySelector('${pop}').innerText.includes('Compact this chat')`)) && (await run(`document.querySelector('${pop}').innerText.includes('Nothing to summarize yet')`)), `${tag} pressing it does nothing (no request, no confirm) and the reason is written under it`);
      check(await run(`getComputedStyle(${cn}).borderStyle === 'dashed' && Number(getComputedStyle(${cn}).opacity) < 1`), `${tag} the disabled button looks disabled (dashed outline, dimmed)`);
      await memOpen('mem-calm', w);
      await send1('Tell me more');
      await sleep(120);
      await run(`document.querySelector('.composer-bar .cc-mem').click()`);
      await sleep(120);
      check(await run(`(() => { const b = ${cn}; return !!b && b.getAttribute('aria-disabled') === 'true' && document.querySelector('${pop}').innerText.includes('JARVIS is answering'); })()`), `${tag} while JARVIS is answering, "Compact now" is disabled and says why`);

      // 11: the whole compact flow
      await memOpen('mem-compact', w, '&compactms=3500');
      const before = await run(`document.querySelectorAll('.messages .msg').length`);
      const sizeBefore = await meterText();
      await openPanel();
      await run(`${cn}?.click()`);
      await sleep(300);
      check((await run(`!!${btn('Compact this chat')} && !!${btn('Cancel')} && !${cn}`)) && (await calls()) === 0 && (await run(`document.querySelector('${pop}').innerText.includes('JARVIS will write a summary')`)), `${tag} the first press asks "Compact this chat" / "Cancel" and sends nothing`);
      check(await run(`document.activeElement === ${btn('Cancel')}`), `${tag} the question opens with focus on Cancel, the safe answer`);
      await key('Escape', 'Escape', 27);
      await sleep(250);
      check((await run(`!!${cn} && !${btn('Cancel')}`)) && (await run(`document.activeElement === ${cn}`)) && (await run(`!!document.querySelector('${pop}')`)), `${tag} Escape on the question cancels it only: the panel stays and focus is back on "Compact now"`);
      await run(`${cn}?.click()`);
      await sleep(250);
      await run(`${btn('Cancel')}?.click()`);
      await sleep(250);
      check((await run(`document.activeElement === ${cn}`)) && (await calls()) === 0, `${tag} Cancel returns to "Compact now" with focus on it and no request`);
      await run(`${cn}?.click()`);
      await sleep(250);
      await run(`${btn('Compact this chat')}?.click()`);
      await sleep(900);
      check((await calls()) === 1 && (await run(`!document.querySelector('${DLG}')`)), `${tag} confirming sends exactly one request and closes the panel`);
      check(await run(`document.activeElement === document.querySelector('.composer textarea')`), `${tag} after confirming, focus is in the message box (not back on the meter)`);
      check(await run(`document.querySelector('.cc-compact[role=status]')?.textContent.includes('Compacting this chat') === true && document.querySelector('.messages').lastElementChild === document.querySelector('.cc-compact')`), `${tag} the compaction line appears at the end of the chat`);
      check(await run(`(() => { const s = document.querySelector('.messages'); const l = document.querySelector('.cc-compact').getBoundingClientRect(), r = s.getBoundingClientRect(); return l.bottom <= r.bottom + 1 && l.top >= r.top - 1; })()`), `${tag} the compaction line is scrolled into view`);
      check(await run(`document.querySelector('.composer button.primary').getAttribute('aria-disabled') === 'true'`), `${tag} Send is held while it runs`);
      await run(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'typed meanwhile'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await run(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
      await sleep(200);
      check((await run(`document.querySelector('.composer textarea').value === 'typed meanwhile'`)) && (await run(`document.querySelectorAll('.messages .msg').length === ${before}`)), `${tag} typing works while it runs, and Enter does not send until it is done`);
      check(await run(`getComputedStyle(document.querySelector('.composer-bar .cc-mem-fill')).opacity === '0.6' && document.querySelector('.composer-bar .cc-mem').textContent.trim() === ${JSON.stringify(sizeBefore)}`), `${tag} the meter keeps the old numbers, dimmed, until it is done`);
      const k0 = await run(`document.querySelector('.cc-elapsed').textContent`);
      await sleep(1700);
      const k1 = await run(`document.querySelector('.cc-elapsed')?.textContent`);
      check(parseInt(k0) <= 1 && parseInt(k1) >= 2, `${tag} the seconds counter runs (${k0} -> ${k1})`);
      await sleep(2800);
      check(await run(`!document.querySelector('.cc-compact') && document.querySelector('.messages').lastElementChild.classList.contains('cc-seam') && document.querySelector('.messages').lastElementChild.textContent.includes('Chat compacted')`), `${tag} the line becomes the "Chat compacted" seam at the end`);
      check(await run(`document.querySelector('.messages').lastElementChild.querySelector('.cc-seam-sub').textContent === 'You compacted this chat.'`), `${tag} the seam says "You compacted this chat." (not the automatic wording)`);
      await sleep(500);
      const after = await meterText();
      const num = (t) => Number((t.match(/(\d+)K of/) ?? [])[1]);
      check(num(after) < num(sizeBefore) && /^(About )?6K of 128K/.test(after), `${tag} the meter shows the lower number (${sizeBefore} -> ${after})`);
      check(await run(`getComputedStyle(document.querySelector('.composer-bar .cc-mem-fill')).opacity === '1'`), `${tag} the meter is back to full strength`);
      check(await run(`document.activeElement === document.querySelector('.composer textarea')`), `${tag} focus is in the message box when it is done`);
      check(await run(`[...document.querySelectorAll('[role=status][aria-live=polite]')].some((e) => e.textContent === 'Chat compacted. Memory is now about 6K of 128K.')`), `${tag} the screen reader hears "Chat compacted. Memory is now about 6K of 128K."`);
      check(await run(`document.querySelector('.composer button.primary').getAttribute('aria-disabled') !== 'true'`), `${tag} Send is released`);

      // 12: failures leave the chat alone
      for (const [cc, wantText] of [['mem-compact-fail', 'Could not compact this chat. Nothing was changed.'], ['mem-compact-busy', 'JARVIS is still answering. Try again in a moment.']]) {
        await memOpen(cc, w);
        const n0 = await run(`document.querySelectorAll('.messages .msg').length`);
        const seams0 = await run(`document.querySelectorAll('.messages .cc-seam').length`);
        const m0 = await meterText();
        await openPanel();
        await run(`${cn}?.click()`);
        await sleep(250);
        await run(`${btn('Compact this chat')}?.click()`);
        await sleep(1400);
        check(await run(`document.querySelectorAll('.messages .msg').length === ${n0} && document.querySelectorAll('.messages .cc-seam').length === ${seams0} && !document.querySelector('.cc-compact')`), `${tag} ${cc}: nothing is added to the chat and the line is gone`);
        check(await run(`(() => { const n = document.querySelector('.cc-notice'); return !!n && n.getAttribute('role') === 'status' && n.textContent.includes(${JSON.stringify(wantText)}) && [...n.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Try again'); })()`), `${tag} ${cc}: a notice above the message box says "${wantText}" with Try again`);
        const nv = await verdict('.cc-notice');
        check(nv === 'ok' && (await run(`(() => { const n = document.querySelector('.cc-notice').getBoundingClientRect(), c = document.querySelector('.composer-box').getBoundingClientRect(); return n.bottom <= c.top + 1; })()`)), `${tag} ${cc}: the notice is visible and sits above the message box${nv === 'ok' ? '' : ' -> ' + nv}`);
        check((await meterText()) === m0 && (await run(`document.querySelector('.composer button.primary').getAttribute('aria-disabled') !== 'true'`)), `${tag} ${cc}: the meter keeps its numbers and Send is back`);
        const c0 = await calls();
        await run(`[...document.querySelectorAll('.cc-notice button')].find((b) => b.textContent.trim() === 'Try again').click()`);
        await sleep(1400);
        check((await calls()) === c0 + 1 && (await run(`!!document.querySelector('.cc-notice')`)), `${tag} ${cc}: Try again sends exactly one more request`);
        await run(`document.querySelector('.cc-notice button[aria-label="Dismiss"]').click()`);
        await sleep(200);
        check(await run(`!document.querySelector('.cc-notice')`), `${tag} ${cc}: the notice closes`);
        if (cc === 'mem-compact-fail') {
          await openPanel();
          await run(`${cn}?.click()`); await sleep(200); await run(`${btn('Compact this chat')}?.click()`); await sleep(1400);
          check(await run(`!!document.querySelector('.cc-notice')`), `${tag} a second failure shows the notice again`);
          await send1('Carry on');
          await sleep(1600);
          check(await run(`!document.querySelector('.cc-notice')`), `${tag} the notice goes after the next successful send`);
        }
      }
      // a second click while one request runs does not send another
      await memOpen('mem-compact', w, '&compactms=2500');
      await openPanel();
      await run(`${cn}?.click()`); await sleep(200);
      await run(`(() => { const b = ${btn('Compact this chat')}; b?.click(); b?.click(); })()`);
      await sleep(600);
      check((await calls()) === 1, `${tag} a double click sends one request`);
      await sleep(2600);

      // 13: a smaller model
      await memOpen('mem-switch', w);
      const t0 = await meterText();
      await run(`document.querySelector('.am-answering').click()`);
      await sleep(700);
      const picked = await run(`(() => { const b = [...document.querySelectorAll('button, [role=radio], [role=option], label')].find((x) => /^Free only/.test(x.textContent.trim())); if (!b) return 'none'; b.click(); return 'ok'; })()`);
      const seenSkel = [];
      for (let i = 0; i < 8; i++) { seenSkel.push(await run(`!!document.querySelector('.cc-mem-skel')`)); await sleep(150); }
      await sleep(500);
      const t1 = await meterText();
      check(picked === 'ok' && /^Too long for Fast \(32K\)$|^Over 32K$/.test(t1 ?? '') && !/32K/.test(t0 ?? '') && !/48K of 32K/.test(t1 ?? ''), `${tag} after switching to a smaller model the meter says it is too long for it, never "48K of 32K" (${t0} -> ${t1}; picker ${picked})`);
      check((await run(`document.querySelector('.composer-bar .cc-mem').dataset.level === 'full' && document.querySelector('.composer-bar .cc-mem-fill').getBoundingClientRect().width >= document.querySelector('.composer-bar .cc-mem-bar').getBoundingClientRect().width - 1`)) && !seenSkel.some(Boolean), `${tag} the bar is full for the smaller model, with no skeleton in between`);
      await run(`document.querySelector('.composer-bar .cc-mem').click()`);
      await sleep(300);
      check(await run(`(() => { const t = document.querySelector('${DLG}')?.innerText ?? ''; return t.includes('Too long for Fast (32K)') && !t.includes('48K of 32K') && t.includes('JARVIS will compact before it answers.') && document.querySelector('${DLG} [role=meter]').getAttribute('aria-valuetext') === 'Too long for Fast (32K)' && document.querySelector('${DLG} [role=meter]').getAttribute('aria-valuenow') === '100' && !![...document.querySelectorAll('${DLG} button')].find((b) => b.textContent.trim() === 'Compact now' && b.getAttribute('aria-disabled') !== 'true'); })()`), `${tag} the panel says the chat is too long for the new model (same in the meter's value text) and keeps Compact now available`);

      // 14-16: motion, keyboard, contrast
      await memOpen('mem-calm', w);
      await key('Shift', 'ShiftLeft', 16);
      await run(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'hello'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(80);
      await run(`document.querySelector('.am-answering').focus()`);
      await key('Tab', 'Tab', 9);
      const onMeter = await run(`document.activeElement === document.querySelector('.composer-bar .cc-mem')`);
      const ring = await run(`getComputedStyle(document.querySelector('.composer-bar .cc-mem')).boxShadow`);
      check(onMeter && ring !== 'none', `${tag} Tab from the model line lands on the meter, with a focus ring (${onMeter}, ${ring === 'none' ? 'no ring' : 'ring'})`);
      await key('Tab', 'Tab', 9);
      check(await run(`document.activeElement === document.querySelector('.composer button.primary')`) || await run(`document.activeElement?.tagName === 'BUTTON' && !!document.activeElement.closest('.composer-bar') && document.activeElement !== document.querySelector('.composer-bar .cc-mem')`), `${tag} the next Tab leaves the meter for Send`);
      await memOpen('mem-warn', w);
      const warnC = await contrastOf('.composer-bar .cc-mem');
      check(warnC >= 4.5, `${tag} the warning text in the footer passes 4.5:1 (${warnC.toFixed(1)}:1)`);
      await memOpen('mem-calm', w);
      const calmC = await contrastOf('.composer-bar .cc-mem');
      check(calmC >= 4.5, `${tag} the calm text in the footer passes 4.5:1 (${calmC.toFixed(1)}:1)`);
    }
  }

  // The full screenshot set (revision 3, R3.10), at 1280 and 390.
  async function memoryShots() {
    for (const w of [1280, 390]) {
      const memOpen = async (cc, extra = '') => { await open(`screen=chat&cc=${cc}${extra}`, w, 800); await sleep(1300); };
      const panelOpen = async () => { await key('Shift', 'ShiftLeft', 16); await run(`document.querySelector('.composer-bar .cc-mem').click()`); await sleep(450); };
      const DLG = `[role=dialog][aria-label="Chat memory"]`;
      const btnText = (label) => `[...document.querySelectorAll('${DLG} button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
      await open('screen=chat&cc=mem-loading', w, 800); await sleep(700); await shot(`14-mem-loading-${w}`);
      for (const l of ['calm', 'info', 'warn', 'full', 'unknown']) { await memOpen(`mem-${l}`); await shot(`14-mem-${l}-${w}`); }
      for (const l of ['calm', 'warn', 'full', 'unknown', 'disabled']) { await memOpen(`mem-${l}`); await panelOpen(); await shot(`14-mem-panel-${l}-${w}`); }
      await memOpen('mem-calm'); await run(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'Tell me more'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`); await sleep(80);
      await run(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`); await sleep(120); await key('Shift', 'ShiftLeft', 16); await run(`document.querySelector('.composer-bar .cc-mem').click()`); await sleep(150); await shot(`14-mem-panel-busy-${w}`);
      await memOpen('mem-compact', '&compactms=6000'); await panelOpen(); await run(`${btnText('Compact now')}.click()`); await sleep(350); await shot(`14-mem-confirm-${w}`);
      await run(`${btnText('Compact this chat')}.click()`); await sleep(2600); await shot(`14-mem-compacting-${w}`);
      await sleep(4600); await shot(`14-mem-compacted-${w}`);
      await memOpen('mem-compact-fail'); await panelOpen(); await run(`${btnText('Compact now')}.click()`); await sleep(250); await run(`${btnText('Compact this chat')}.click()`); await sleep(1300); await shot(`14-mem-failed-${w}`);
      await memOpen('mem-switch'); await run(`document.querySelector('.am-answering').click()`); await sleep(700);
      await run(`[...document.querySelectorAll('button, [role=radio], [role=option], label')].find((x) => /^Free only/.test(x.textContent.trim()))?.click()`); await sleep(1500);
      await key('Escape', 'Escape', 27); await sleep(300); await shot(`14-mem-model-switch-${w}`);
      await memOpen('mem-info'); await panelOpen(); await shot(`14-mem-panel-filling-${w}`);
      await memOpen('mem-switch'); await run(`document.querySelector('.am-answering').click()`); await sleep(700); await run(`[...document.querySelectorAll('button, [role=radio], [role=option], label')].find((x) => /^Free only/.test(x.textContent.trim()))?.click()`); await sleep(1500); await key('Escape', 'Escape', 27); await sleep(300); await panelOpen(); await shot(`14-mem-panel-model-switch-${w}`);
      await memOpen('mem-compact', '&compactms=6000'); await panelOpen(); await run(`${btnText('Compact now')}.click()`); await sleep(300); await run(`${btnText('Compact this chat')}.click()`); await sleep(1500); await panelOpen(); await shot(`14-mem-panel-compacting-${w}`);
      await memOpen('mem-warn'); await key('Shift', 'ShiftLeft', 16); await run(`document.querySelector('.am-answering').focus()`); await key('Tab', 'Tab', 9); await sleep(200); await shot(`14-mem-keyboard-focus-${w}`);
      await run(`document.querySelector('.composer-bar .cc-mem').click()`); await sleep(400); await key('Tab', 'Tab', 9); await sleep(200); await shot(`14-mem-keyboard-focus-panel-${w}`);
    }
  }
}
