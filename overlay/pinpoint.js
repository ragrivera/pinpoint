// pinpoint.js — the pinpoint overlay: drag/click-to-annotate a running app (or a static page).
// Served by src/server.ts as /pinpoint.js; the Vite plugin (or a <script> tag) adds it to the page.
// The review panel is a FloatingPanel twin (same chrome, drag, resize, collapse-to-
// pill) so it behaves exactly like the artifact's tweaks panel. Press R (or the
// ● annotate toggle in its header) to enter annotate mode; drag a box or click an
// element, write a comment, repeat. "Send to Claude" POSTs the batch to the server.
(function () {
  if (window.__designReview) return;
  // Brand: which server this overlay is serving. Loaded bare it is a generic "Review"
  // overlay posting to /api/feedback (defaults below); pinpoint's server prepends
  // `window.__reviewBrand` so the same code shows as PINPOINT and posts to its own API.
  const BRAND = Object.assign({ name: 'Review', key: 'design-review', api: '/api/feedback', server: 'design-review', port: 4990 }, window.__reviewBrand || {});
  // Where a Send from the panel goes when the reviewer has not picked a target: a headless worker when the
  // project dispatches to workers, and also when the server offers chat but the project was never installed
  // (no required handler session). The drawer is worker-first, so the panel is too; an installed project that
  // chose "dispatch": "session" keeps that choice.
  const AUTO_WORKER = BRAND.dispatch === 'worker' || (Boolean(BRAND.chat) && !BRAND.requiredSession);
  // With a worker target, a Send from the panel CONTINUES the page's current conversation when one is warm
  // (same route, last activity inside the worker's idle window, or whatever the drawer has selected on this
  // route) and starts a new one otherwise. The To line says which before sending; "start new" / "continue"
  // flips it for the next Send only.
  // Which Claude the worker runs. The server sends the list it accepts (BRAND.models) and its
  // default; the pick is this browser's, kept per project, and is what the next Send uses — for a
  // new conversation and for one being continued alike. Selecting a conversation in the drawer
  // adopts ITS model here, so the pill always names the model you are actually working with.
  const MODELS = Array.isArray(BRAND.models) && BRAND.models.length ? BRAND.models : [];
  const MODEL_KEY = BRAND.key + ':model';
  const DEFAULT_NOTE = (MODELS.find((m) => !m.id) || {}).note || '';
  const modelPref = () => { let v = null; try { v = localStorage.getItem(MODEL_KEY); } catch (e) {} return v !== null && MODELS.some((m) => m.id === v) ? v : (BRAND.model || ''); };
  const setModelPref = (v) => { try { localStorage.setItem(MODEL_KEY, v); } catch (e) {} };
  const modelLabel = (v) => { const m = MODELS.find((x) => x.id === (v || '')); return m ? m.label : (v || 'Default'); };
  // "Default" names a setting, not a model. The worker's "ready" event carries the id the claude
  // binary actually resolved to, so the pill can name it instead of the word Default.
  let liveModel = '';
  const prettyModel = (id) => { const s = String(id || '').trim(); const m = MODELS.find((x) => x.id && x.id === s); return m ? m.label : s.replace(/^claude-/, '').replace(/-\d{8}\b/, '').replace(/^([a-z]+)-/, '$1 ').replace(/-(?=\d)/g, '.').replace(/-/g, ' ').trim(); };
  const modelInUse = (v) => (v ? modelLabel(v) : prettyModel(liveModel) || modelLabel(''));
  // How hard the worker thinks (claude --effort). Same shape as the model pick — this browser's
  // choice, per project, used by the next Send — except the CLI never reports the effort it settled
  // on, so an unset pill says "effort" rather than naming a default it cannot know.
  const EFFORTS = Array.isArray(BRAND.efforts) && BRAND.efforts.length ? BRAND.efforts : [];
  const EFFORT_KEY = BRAND.key + ':effort';
  const effortPref = () => { let v = null; try { v = localStorage.getItem(EFFORT_KEY); } catch (e) {} return v !== null && EFFORTS.some((x) => x.id === v) ? v : (BRAND.effort || ''); };
  const setEffortPref = (v) => { try { localStorage.setItem(EFFORT_KEY, v); } catch (e) {} };
  const effortLabel = (v) => { const m = EFFORTS.find((x) => x.id === (v || '')); return v && m ? m.label : 'effort'; };
  let modelLine = null; // the panel's "Model:" line, re-synced when the drawer's pill moves
  const CONTINUE_MS = 30 * 60 * 1000;
  let convoTarget = null, convoForceNew = false, convoLine = null;
  const samePath = (page) => { try { return new URL(page).pathname === location.pathname; } catch (e) { return false; } };
  const warmConvo = (c) => Boolean(c) && samePath(c.page) && c.state !== 'error' && Date.now() - Date.parse(c.lastAt || c.startedAt || 0) < CONTINUE_MS;
  const pickConvo = (list) => { const sel = chatUi && chatUi.cur ? list.find((c) => c.id === chatUi.cur) : null; if (sel && samePath(sel.page) && sel.state !== 'error') return sel; return list.find(warmConvo) || null; };
  async function refreshConvoTarget() {
    if (!AUTO_WORKER) return;
    try { const r = await fetch(API + BRAND.chat); convoTarget = r.ok ? pickConvo(await r.json()) : null; } catch (e) { convoTarget = null; }
    if (convoLine) convoLine();
  }
  // While the To line is showing, follow SPA route changes at once and re-check warmth now and then.
  if (AUTO_WORKER) { let lastPath = location.pathname, lastAt = 0; setInterval(() => { if (!convoLine) return; const moved = location.pathname !== lastPath; if (moved || Date.now() - lastAt > 20000) { lastPath = location.pathname; lastAt = Date.now(); refreshConvoTarget(); } }, 1000); }
  const API = (document.currentScript && document.currentScript.src ? new URL(document.currentScript.src).origin : 'http://127.0.0.1:' + BRAND.port);
  const KEY = BRAND.key + ':' + location.pathname;
  const TYPES = ['bug', 'layout', 'copy', 'idea', 'question'];
  const state = { on: false, pins: [], general: '', drag: null, editing: null, panelPos: null, collapsed: true, size: { w: 296, h: null }, popSize: { w: 320, h: null }, hintOpen: false };
  // pinpoint chat drawer (module near the end): while open, the floating panel yields to it
  let chatOpen = false, chatW = 420, chatEl = null, chatScale = 1, chatSlashKey = null, chatLb = null, chatMenuClose = null, chatRenameKey = null;
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s) { state.pins = s.pins || []; state.general = s.general || ''; state.panelPos = s.panelPos || null; state.collapsed = s.collapsed !== false; state.size = s.size || state.size; state.popSize = s.popSize || state.popSize; state.hintOpen = s.hintOpen === true; }
  } catch (e) {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ pins: state.pins, general: state.general, panelPos: state.panelPos, collapsed: state.collapsed, size: state.size, popSize: state.popSize, hintOpen: state.hintOpen })); } catch (e) {} };

  const css = `
  :host{--dr-g:16,20,26;--dr-w:255,255,255;--dr-fg:#eef3f7;--dr-fg2:#aeb7c2;--dr-fg3:#6f7783;--dr-fg3b:#8a94a0;--dr-on-bg:#dfe6ec;--dr-on-fg:#0c1116}
  .dr-canvas{position:fixed;inset:0;z-index:2147483590;cursor:crosshair;display:none}
  .dr-canvas.on{display:block}
  .dr-hover{position:fixed;pointer-events:none;border:2px dashed #ff5a5f;background:rgba(255,90,95,.08);border-radius:4px;z-index:2147483591;display:none}
  .dr-rect{position:fixed;pointer-events:none;border:2px solid #ff5a5f;background:rgba(255,90,95,.10);border-radius:4px;z-index:2147483591}
  .dr-pin{position:fixed;z-index:2147483592;width:24px;height:24px;border-radius:99px;background:#ff5a5f;color:#fff;font:700 12px/24px system-ui,sans-serif;text-align:center;box-shadow:0 4px 12px rgba(0,0,0,.3);cursor:pointer;transform:translate(-50%,-50%)}
  .dr-pin.done{background:#39d98a}
  .dr-pop{position:fixed;z-index:2147483599;width:320px;box-sizing:border-box;background:rgba(var(--dr-g),.85);-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);border:1px solid rgba(var(--dr-w),.1);color:var(--dr-fg);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.5);padding:14px;font:13px/1.45 system-ui,-apple-system,sans-serif;display:flex;flex-direction:column;gap:10px;max-height:calc(100vh - 24px);overflow:hidden;transition:opacity .15s}
  .dr-pop .h{display:flex;justify-content:space-between;align-items:center;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg2);user-select:none;flex:none}
  .dr-pop .el{font:11px/1.4 ui-monospace,Menlo,monospace;color:var(--dr-fg2);background:rgba(var(--dr-w),.05);border:1px solid rgba(var(--dr-w),.07);border-radius:6px;padding:6px 8px;max-height:52px;overflow:hidden;word-break:break-all;flex:none}
  .dr-pop textarea{width:100%;box-sizing:border-box;background:rgba(var(--dr-w),.05);border:1px solid rgba(var(--dr-w),.12);border-radius:8px;color:var(--dr-fg);padding:8px 10px;font:13px/1.4 system-ui,sans-serif;resize:vertical;min-height:64px}
  .dr-pop textarea::placeholder{color:var(--dr-fg3b)}
  .dr-pop textarea:focus{outline:none;border-color:rgba(var(--dr-w),.3)}
  .dr-pop textarea.c{flex:1 1 64px;resize:none;min-height:64px}
  .dr-pop textarea.fix{min-height:44px;flex:none}
  .dr-pop textarea::-webkit-scrollbar{width:8px;height:8px}.dr-pop textarea::-webkit-scrollbar-track{background:transparent}.dr-pop textarea::-webkit-scrollbar-thumb{background:rgba(var(--dr-w),.18);border-radius:4px}
  .dr-pop textarea{scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-types{display:flex;gap:6px;flex-wrap:wrap;flex:none}
  .dr-types button{border:1px solid rgba(var(--dr-w),.12);background:rgba(var(--dr-w),.05);border-radius:999px;padding:4px 10px;font:600 11px system-ui,sans-serif;cursor:pointer;color:var(--dr-fg2)}
  .dr-types button:hover{border-color:rgba(var(--dr-w),.25);color:var(--dr-fg)}
  .dr-types button.on{background:var(--dr-on-bg);color:var(--dr-on-fg);border-color:var(--dr-on-bg)}
  .dr-pop .row{display:flex;gap:8px;justify-content:flex-end;flex:none;padding-right:8px}
  .dr-pop .row button{border:0;border-radius:8px;padding:8px 14px;font:600 13px system-ui,sans-serif;cursor:pointer}
  .dr-pop .row .ok{background:var(--dr-on-bg);color:var(--dr-on-fg)}.dr-pop .row .del{background:rgba(255,90,95,.16);color:#ff5a5f}.dr-pop .row .x{background:rgba(var(--dr-w),.06);color:var(--dr-fg)}
  .dr-pop .row .ok:hover{filter:brightness(1.08)}.dr-pop .row .x:hover{background:rgba(var(--dr-w),.12)}.dr-pop .row .del:hover{background:rgba(255,90,95,.26)}

  /* ── the review panel: a FloatingPanel twin (same chrome as the tweaks panel) ── */
  .dr-fp{position:fixed;right:16px;bottom:16px;z-index:2147483598;width:296px;background:rgba(var(--dr-g),.85);-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);border:1px solid rgba(var(--dr-w),.1);border-radius:16px;box-shadow:0 24px 70px rgba(0,0,0,.5);color:#e8edf2;font:13px/1.45 system-ui,-apple-system,sans-serif;display:flex;flex-direction:column;max-height:calc(100vh - 40px);overflow:hidden;transition:opacity .15s}
  .dr-fp-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 10px 11px 14px;cursor:grab;user-select:none;border-bottom:1px solid rgba(var(--dr-w),.07)}
  .dr-fp-hd:active{cursor:grabbing}
  .dr-fp-hd b,.dr-fp.pill b{font:600 11px/1 ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--dr-fg);display:flex;align-items:center;gap:8px}
  .dr-fp-hd .r{display:flex;align-items:center;gap:6px}
  .dr-grip{color:#5f6d7a;letter-spacing:-2px}
  .dr-cnt{background:rgba(255,255,255,.14);border-radius:99px;padding:2px 7px;font-size:11px}
  .dr-dot{width:8px;height:8px;border-radius:99px;background:#ff5a5f;box-shadow:0 0 0 3px rgba(255,90,95,.25);flex:none}
  .dr-dot.on{background:#39d98a;box-shadow:0 0 0 3px rgba(57,217,138,.25)}
  .dr-ann{display:flex;align-items:center;gap:7px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.05);color:#aeb8c2;border-radius:999px;padding:4px 10px 4px 8px;font:600 10px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;cursor:pointer;white-space:nowrap}
  .dr-ann.on{border-color:rgba(57,217,138,.45);color:#eef3f7;background:rgba(57,217,138,.1)}
  .dr-fp-min{width:24px;height:24px;border-radius:7px;border:0;background:rgba(var(--dr-w),.06);color:#aeb8c2;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:15px;line-height:1;flex:none;padding:0}
  .dr-fp-min:hover{background:rgba(var(--dr-w),.14);color:#fff}
  .dr-fp-min svg{display:block}
  .dr-fp-bd textarea,.dr-pop textarea,.dr-pop input{cursor:text}
  .dr-fp-bd{padding:14px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;min-height:0;flex:1 1 auto}
  .dr-fp-bd::-webkit-scrollbar,.dr-fp-bd textarea::-webkit-scrollbar{width:8px;height:8px}
  .dr-fp-bd::-webkit-scrollbar-track,.dr-fp-bd textarea::-webkit-scrollbar-track{background:transparent}
  .dr-fp-bd::-webkit-scrollbar-thumb,.dr-fp-bd textarea::-webkit-scrollbar-thumb{background:rgba(var(--dr-w),.18);border-radius:4px}
  .dr-fp-bd,.dr-fp-bd textarea{scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-fp-rz{position:absolute;right:2px;bottom:2px;width:16px;height:16px;cursor:se-resize;touch-action:none}
  .dr-fp-rz::after{content:'';position:absolute;right:3px;bottom:3px;width:7px;height:7px;border-right:2px solid rgba(var(--dr-w),.32);border-bottom:2px solid rgba(var(--dr-w),.32);border-bottom-right-radius:3px}
  .dr-fp.pill{width:auto;max-height:none;flex-direction:row;align-items:center;gap:8px;padding:9px 9px 9px 15px;border-radius:999px;cursor:grab;background:rgba(var(--dr-g),.9);border-color:rgba(var(--dr-w),.12);box-shadow:0 14px 40px rgba(0,0,0,.45)}
  .dr-fp.pill:active{cursor:grabbing}
  .dr-fp-bd .t{font:600 11px ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--dr-fg3b)}
  .dr-fp-bd .it{display:flex;gap:10px;align-items:flex-start;padding:8px 10px;border-radius:10px;background:rgba(var(--dr-w),.04);border:1px solid rgba(var(--dr-w),.07);cursor:pointer}
  .dr-fp-bd .it:hover{border-color:rgba(var(--dr-w),.22)}
  .dr-fp-bd .it .n{flex:none;width:20px;height:20px;border-radius:99px;background:#ff5a5f;color:#fff;font:700 11px/20px system-ui;text-align:center}
  .dr-fp-bd .it .c{flex:1;min-width:0;font-size:12px;color:var(--dr-fg2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dr-fp-bd .it .rm{flex:none;width:20px;height:20px;border:0;border-radius:6px;background:transparent;color:var(--dr-fg3b);font:16px/20px system-ui,sans-serif;cursor:pointer;padding:0;opacity:0;align-self:center}
  .dr-fp-bd .it:hover .rm{opacity:1}
  .dr-fp-bd .it .rm:hover{background:rgba(255,90,95,.18);color:#ff5a5f}
  .dr-fp-bd .it .k{font-size:10px;color:var(--dr-fg3b);text-transform:uppercase;letter-spacing:.06em}
  .dr-fp-bd textarea.gen{flex:1 1 56px;resize:none}
  .dr-fp-bd textarea{width:100%;box-sizing:border-box;background:rgba(var(--dr-w),.05);border:1px solid rgba(var(--dr-w),.12);border-radius:8px;color:var(--dr-fg);padding:8px 10px;font:12px/1.4 system-ui,sans-serif;min-height:56px;resize:vertical}
  .dr-fp-bd .send{border:0;border-radius:10px;padding:11px;font:700 13px system-ui,sans-serif;background:#39d98a;color:var(--dr-on-fg);cursor:pointer}
  .dr-fp-bd .send:disabled{opacity:.4;cursor:not-allowed}
  .dr-fp-bd .hint{font-size:11px;color:var(--dr-fg3b);line-height:1.5}
  .dr-fp-bd .hint .dr-fp-tg{display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;padding:2px 0;margin:0;color:var(--dr-fg3);font:600 10px/1 ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;cursor:pointer}
  .dr-fp-bd .hint .dr-fp-tg:hover{color:var(--dr-fg2)}
  .dr-fp-bd .hint .chev{display:inline-block;width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(-2px) rotate(45deg);transition:transform .22s cubic-bezier(.22,.61,.36,1)}
  .dr-fp-bd .hint.off .chev{transform:translateY(0) rotate(-45deg)}
  .dr-fp-fold{display:grid;grid-template-rows:1fr;opacity:1;transition:grid-template-rows .22s cubic-bezier(.22,.61,.36,1),opacity .18s ease}
  .dr-fp-fold>div{overflow:hidden;min-height:0;padding-top:4px}
  .dr-fp-bd .hint.off>.dr-fp-fold{grid-template-rows:0fr;opacity:0}
  @media (prefers-reduced-motion:reduce){.dr-fp-fold,.dr-fp-bd .hint .chev{transition:none}}
  .dr-fp-bd .dr-to{margin:-4px 0 8px;padding:4px;border-radius:10px;background:rgba(var(--dr-g),.55);border:1px solid rgba(var(--dr-w),.1);display:flex;flex-direction:column;gap:1px}
  .dr-fp-bd .dr-to .op{display:grid;grid-template-columns:12px 1fr;gap:8px;align-items:center;width:100%;padding:6px 8px;border:0;border-radius:6px;background:none;color:var(--dr-fg);font:12px/1.4 ui-monospace,Menlo,monospace;text-align:left;cursor:pointer}
  .dr-fp-bd .dr-to .op:hover,.dr-fp-bd .dr-to .op:focus-visible{background:rgba(var(--dr-w),.08);outline:none}
  .dr-fp-bd .dr-to .op .ck{color:#39d98a;font-size:11px;text-align:center}
  .dr-fp-bd .dr-to .op .lb{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dr-fp-bd .dr-to .op .d{color:var(--dr-fg3b);font-size:11px}
  .dr-fp-bd kbd{font:10px ui-monospace,Menlo,monospace;background:rgba(var(--dr-w),.08);border:1px solid rgba(var(--dr-w),.14);border-radius:4px;padding:1px 5px}

  /* ── overlay dock: one strip, a chip per overlay. click = cycle Open→Pill→Hidden, drag across = opacity ── */
  .dr-dock{transition:opacity .15s;box-sizing:border-box;position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:4px;padding:5px 6px;background:rgba(var(--dr-g),.9);-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);border:1px solid rgba(var(--dr-w),.08);border-radius:999px;box-shadow:0 18px 50px rgba(0,0,0,.5);color:var(--dr-fg);font:13px/1.4 system-ui,-apple-system,sans-serif;white-space:nowrap;user-select:none;max-width:60vw}
  .dr-dock.placed{transform:none}
  /* collapse/expand: the shell glides between the two measured sizes (JS sets the
     endpoints) so the strip shrinks into the ◐ instead of snapping to a dot */
  .dr-dock.anim{overflow:hidden;transition:width .26s cubic-bezier(.22,.61,.36,1),height .26s cubic-bezier(.22,.61,.36,1),padding .26s cubic-bezier(.22,.61,.36,1)}
  @media (prefers-reduced-motion:reduce){.dr-dock.anim{transition:none}}
  .dr-dock.vert{flex-direction:column;border-radius:22px;padding:6px 5px;max-width:none;max-height:80vh}
  .dr-dock.side:not(.placed){left:auto;right:18px;top:50%;bottom:auto;transform:translateY(-50%)}
  .dr-dock.side.left:not(.placed){right:auto;left:18px}
  .dr-dock.vert .chip{width:34px;padding:0;justify-content:center}
  .dr-dock.vert .chip .nm,.dr-dock.vert .chip .pct{display:none}
  .dr-dock.vert .chip .fill{top:auto;width:100%!important;height:var(--op)}
  .dr-dock.vert .sep{width:18px;height:1px;margin:4px 0}
  .dr-dock.ghost{opacity:.55;box-shadow:0 0 0 2px #4a90c2,0 18px 50px rgba(0,0,0,.5)}
  .dr-dock.all-hidden{border-color:rgba(255,180,87,.45)}
  .dr-dock .h{position:relative;width:30px;height:30px;flex:none;display:grid;place-items:center;font-size:15px;color:var(--dr-fg3);cursor:grab;border-radius:99px}
  .dr-dock .h:hover{background:rgba(var(--dr-w),.05);color:var(--dr-fg)}
  .dr-dock .h:active{cursor:grabbing}
  .dr-dock .h .n{position:absolute;top:-3px;right:-3px;min-width:15px;height:15px;border-radius:99px;background:#4a90c2;color:#fff;font:700 9.5px/15px ui-monospace,Menlo,monospace;text-align:center;padding:0 4px;display:none}
  .dr-dock.mini{padding:5px}
  .dr-dock.mini > :not(.h){display:none}
  .dr-dock.mini .h{width:32px;height:32px;color:var(--dr-fg)}
  .dr-dock.mini .h .n{display:block}
  .dr-dock .chip{position:relative;height:30px;padding:0 12px 0 10px;border-radius:999px;border:1px solid rgba(var(--dr-w),.08);background:rgba(var(--dr-w),.05);display:flex;align-items:center;gap:7px;font-size:12.5px;overflow:hidden;cursor:pointer;color:var(--dr-fg);flex:none;max-width:150px;touch-action:none;--op:100%}
  .dr-dock .chip:hover{border-color:rgba(var(--dr-w),.15)}
  .dr-dock .chip .fill{position:absolute;left:0;top:0;bottom:0;width:var(--op);background:rgba(var(--dr-w),.08);pointer-events:none}
  .dr-dock .chip.scrub .fill{background:rgba(74,144,194,.35)}
  .dr-dock .chip .dot{width:7px;height:7px;border-radius:99px;background:var(--dr-fg);flex:none;position:relative}
  .dr-dock .chip.pill .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--dr-fg2)}
  .dr-dock .chip.hidden{color:var(--dr-fg3);background:transparent}
  .dr-dock .chip.hidden .dot{background:transparent;box-shadow:inset 0 0 0 1.5px var(--dr-fg3)}
  .dr-dock .chip.hidden .fill{display:none}
  .dr-dock .chip .nm{position:relative;overflow:hidden;text-overflow:ellipsis}
  .dr-dock .chip .pct{position:relative;font:10.5px ui-monospace,Menlo,monospace;color:var(--dr-fg3)}
  .dr-dock .chip.focus{box-shadow:0 0 0 2px #4a90c2}
  .dr-dock .chip.new{animation:dr-pop .3s cubic-bezier(.2,.9,.3,1.3)}
  @keyframes dr-pop{from{transform:scale(.6);opacity:0}}
  .dr-dock .sep{width:1px;height:18px;background:rgba(var(--dr-w),.15);margin:0 4px;flex:none}
  .dr-dock .ic{width:30px;height:30px;border:0;border-radius:99px;background:transparent;color:var(--dr-fg2);display:grid;place-items:center;padding:0;cursor:pointer;flex:none}
  .dr-dock .ic:hover{background:rgba(var(--dr-w),.05);color:var(--dr-fg)}
  .dr-dock .ic.on{background:rgba(var(--dr-w),.09);color:var(--dr-fg)}
  .dr-dock .ic.hot{background:#4a90c2;color:#fff}
  .dr-dock .ic.warn{color:#ffb457}
  .dr-dock .ic svg{width:15px;height:15px}
  .dr-dock-tip{position:fixed;z-index:2147483647;font:11px ui-monospace,Menlo,monospace;color:#fff;background:rgba(var(--dr-g),.9);padding:5px 9px;border-radius:7px;border:1px solid rgba(var(--dr-w),.08);white-space:nowrap;pointer-events:none;transform:translate(-50%,-100%);display:none}
  .dr-dock-fly{position:fixed;z-index:2147483647;width:292px;padding:10px 12px;border-radius:12px;background:rgba(var(--dr-g),.9);-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);border:1px solid rgba(var(--dr-w),.08);box-shadow:0 18px 50px rgba(0,0,0,.5);display:none;gap:9px;color:var(--dr-fg);font:13px/1.4 system-ui,-apple-system,sans-serif}
  .dr-dock-fly.on{display:grid}
  .dr-dock-fly .t{display:flex;justify-content:space-between;align-items:center;font:600 10px ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--dr-fg3)}
  .dr-dock-fly .t button{border:0;background:none;color:var(--dr-fg3);font:11px system-ui,sans-serif;cursor:pointer;text-decoration:underline dotted;padding:0}
  .dr-dock-fly .t button.hot,.dr-dock-fly .t button:hover{color:var(--dr-fg2)}
  .dr-dock-fly .r{display:grid;grid-template-columns:34px 1fr 34px;align-items:center;gap:8px;font-size:11.5px;color:var(--dr-fg3)}
  .dr-dock-fly .r.dk{grid-template-columns:34px 1fr}
  .dr-dock-fly .v{text-align:right;font:11px ui-monospace,Menlo,monospace;color:var(--dr-fg2)}
  .dr-dock-fly .v.hot{color:#4a90c2}
  .dr-dock-fly input[type=range]{-webkit-appearance:none;appearance:none;width:100%;min-width:0;height:24px;background:transparent;margin:0;cursor:pointer;--p:50%}
  .dr-dock-fly input[type=range]::-webkit-slider-runnable-track{height:3px;border-radius:2px;background:linear-gradient(to right,var(--dr-fg2) var(--p),rgba(var(--dr-w),.09) var(--p))}
  .dr-dock-fly input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:11px;height:11px;border-radius:99px;background:var(--dr-fg);margin-top:-4px;box-shadow:0 1px 3px rgba(0,0,0,.5)}
  .dr-dock-fly input[type=range]::-moz-range-track{height:3px;border-radius:2px;background:rgba(var(--dr-w),.09)}
  .dr-dock-fly input[type=range]::-moz-range-progress{height:3px;border-radius:2px;background:var(--dr-fg2)}
  .dr-dock-fly input[type=range]::-moz-range-thumb{width:11px;height:11px;border:0;border-radius:99px;background:var(--dr-fg)}
  .dr-dock-fly .seg{display:flex;gap:2px;padding:2px;border-radius:7px;background:rgba(var(--dr-w),.05);height:22px;box-sizing:border-box}
  .dr-dock-fly .seg button{flex:1;border:0;border-radius:5px;font:600 10.5px/18px system-ui,sans-serif;text-align:center;color:var(--dr-fg3);background:transparent;cursor:pointer;padding:0}
  .dr-dock-fly .seg button.on{background:var(--dr-on-bg);color:var(--dr-on-fg)}
  .dr-dock-fly .tints{display:flex;gap:8px;align-items:center;min-width:0}
  .dr-dock-fly .tints input[type=color]{-webkit-appearance:none;appearance:none;width:26px;height:26px;border:1px solid rgba(var(--dr-w),.25);border-radius:8px;padding:0;background:none;cursor:pointer;flex:none}
  .dr-dock-fly .tints input[type=color]::-webkit-color-swatch-wrapper{padding:2px}
  .dr-dock-fly .tints input[type=color]::-webkit-color-swatch{border:0;border-radius:5px}
  .dr-dock-fly .tints .hex{width:68px;height:26px;border:1px solid rgba(var(--dr-w),.15);border-radius:7px;background:rgba(var(--dr-w),.05);color:var(--dr-fg);font:11px ui-monospace,Menlo,monospace;padding:0 7px;box-sizing:border-box}
  .dr-dock-fly .tints .quick{display:flex;gap:5px;margin-left:auto}
  .dr-dock-fly .tints .quick button{width:16px;height:16px;border-radius:99px;border:1px solid rgba(var(--dr-w),.3);cursor:pointer;padding:0;box-shadow:0 0 0 1px rgba(0,0,0,.35)}
  .dr-dock-fly .tints .quick button.on{outline:2px solid #4a90c2;outline-offset:1px}
  .dr-dock-fly .hint{font-size:11px;color:var(--dr-fg3);line-height:1.6}
  .dr-dock-fly kbd{font:10px ui-monospace,Menlo,monospace;background:rgba(var(--dr-w),.08);border:1px solid rgba(var(--dr-w),.14);border-radius:4px;padding:1px 5px}
  /* ── sonner: one container (glass, draggable header, collapses to a pill) holding a tile per sent batch ── */
  .dr-sn{position:fixed;right:16px;bottom:16px;z-index:2147483601;box-sizing:border-box;width:320px;max-width:calc(100vw - 32px);max-height:calc(100vh - 32px);display:flex;flex-direction:column;background:rgba(var(--dr-g),.85);-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);border:1px solid rgba(var(--dr-w),.1);border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.5);color:var(--dr-fg);font:13px/1.4 system-ui,-apple-system,sans-serif;overflow:hidden;transition:opacity .15s}
  .dr-sn.empty{display:none}
  .dr-sn .hd{display:flex;align-items:center;gap:8px;padding:9px 8px 9px 12px;cursor:grab;user-select:none;touch-action:none;border-bottom:1px solid rgba(var(--dr-w),.07);flex:none;min-width:0}
  .dr-sn .hd b{font:700 10.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg2);flex:none}
  .dr-sn .hd .sum{font-size:12px;color:var(--dr-fg2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1 1 auto;min-width:0}
  .dr-sn .hd .sum em{font-style:normal;color:var(--dr-fg)}
  .dr-sn .hd .ic{width:22px;height:22px;border:0;border-radius:6px;background:transparent;color:var(--dr-fg3b);font:15px/22px system-ui,sans-serif;cursor:pointer;padding:0;flex:none}
  .dr-sn .hd .ic:hover{background:rgba(var(--dr-w),.08);color:var(--dr-fg)}
  .dr-sn .ls{display:flex;flex-direction:column;gap:6px;padding:8px;overflow:auto;min-height:0}
  .dr-sn .ls::-webkit-scrollbar{width:8px}.dr-sn .ls::-webkit-scrollbar-thumb{background:rgba(var(--dr-w),.18);border-radius:4px}.dr-sn .ls{scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-sn.pill{width:auto;border-radius:999px}.dr-sn.pill .hd{border-bottom:0;padding:7px 8px 7px 14px}.dr-sn.pill .ls{display:none}
  .dr-sn .t{position:relative;box-sizing:border-box;background:rgba(var(--dr-w),.04);border:1px solid rgba(var(--dr-w),.07);border-radius:10px;padding:9px 11px;display:flex;flex-direction:column;gap:6px;animation:dr-sn-in .22s cubic-bezier(.2,.8,.2,1)}
  .dr-sn .t.out{animation:dr-sn-out .18s ease-in forwards}
  @keyframes dr-sn-in{from{transform:translateY(8px);opacity:0}}
  @keyframes dr-sn-out{to{transform:translateY(6px);opacity:0}}
  @media(prefers-reduced-motion:reduce){.dr-sn .t,.dr-sn .t.out{animation:none}}
  .dr-sn .t .tt{display:flex;align-items:center;gap:8px;font-weight:600;min-width:0;cursor:pointer;user-select:none}
  .dr-sn .t .tt span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dr-sn .t .tt .sp{flex:1}
  .dr-sn .t .tt .mini{display:none;font:600 11px ui-monospace,Menlo,monospace;color:var(--dr-fg2);flex:none}
  .dr-sn .t.min .st,.dr-sn .t.min .pins{display:none}.dr-sn .t.min .tt .mini{display:block}
  .dr-sn .t .st{font-size:12px;color:var(--dr-fg2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dr-sn .t .bar{height:4px;border-radius:99px;background:rgba(var(--dr-w),.09);overflow:hidden}
  .dr-sn .t .bar i{display:block;height:100%;width:var(--p,0%);background:#39d98a;border-radius:99px;transition:width .3s}
  .dr-sn .t.wait .bar i{background:rgba(var(--dr-w),.25);width:30%;animation:dr-sn-scan 1.4s ease-in-out infinite}
  @keyframes dr-sn-scan{0%{transform:translateX(-100%)}100%{transform:translateX(340%)}}
  @media(prefers-reduced-motion:reduce){.dr-sn .t.wait .bar i{animation:none;width:100%}}
  .dr-sn .t .pins{display:flex;gap:4px;flex-wrap:wrap}
  .dr-sn .t .pins i{box-sizing:border-box;width:20px;height:20px;padding:0;border-radius:99px;display:inline-flex;align-items:center;justify-content:center;font:700 10px/1 ui-monospace,Menlo,monospace;font-style:normal;background:rgba(var(--dr-w),.08);color:var(--dr-fg3b);border:1px solid rgba(var(--dr-w),.1);cursor:default}
  .dr-sn .t .pins i.working{border-color:#ffb457;color:#ffb457;animation:dr-sn-pulse 1.2s ease-in-out infinite}
  .dr-sn .t .pins i.done{background:#39d98a;border-color:#39d98a;color:#0c1116}
  .dr-sn .t .pins i.skipped{background:rgba(255,180,87,.25);border-color:#ffb457;color:#ffb457}
  .dr-sn .t .pins i.question{background:rgba(74,144,194,.3);border-color:#4a90c2;color:#cfe4f5}
  .dr-sn .t .fb{display:flex;flex-direction:column;gap:5px;max-height:180px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-sn .t .fb::-webkit-scrollbar{width:6px}.dr-sn .t .fb::-webkit-scrollbar-thumb{background:rgba(var(--dr-w),.18);border-radius:3px}
  .dr-sn .t.min .fb{display:none}
  .dr-sn .t .fb .fh{font:700 9.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3);flex:none}
  .dr-sn .t .fb .fi{border-left:2px solid rgba(var(--dr-w),.16);padding-left:8px;font-size:12px;line-height:1.45;color:var(--dr-fg2);white-space:pre-wrap;overflow-wrap:anywhere}
  .dr-sn .t .fb .fi b{display:block;font:700 9.5px/1.4 ui-monospace,Menlo,monospace;color:var(--dr-fg3b)}
  .dr-sn .t .fb .fi.done{border-left-color:#39d98a}
  .dr-sn .t .fb .fi.skipped{border-left-color:#ffb457}
  .dr-sn .t .fb .fi.working{border-left-color:#ffb457;opacity:.8}
  .dr-sn .t .fb .fi.question{border-left-color:#4a90c2;background:rgba(74,144,194,.14);border-radius:0 7px 7px 0;padding:5px 8px;color:#dceaf6}
  .dr-sn .t .fb .fi.question b{color:#4a90c2}
  .dr-sn .t .dm,.dr-sn .t .mn{flex:none;width:22px;height:22px;border:0;border-radius:6px;background:transparent;color:var(--dr-fg3b);cursor:pointer;padding:0;display:inline-flex;align-items:center;justify-content:center}
  .dr-sn .t .dm{display:none}.dr-sn .t .dm svg,.dr-sn .t .mn svg{display:block}
  .dr-sn .t .dm:hover{background:rgba(var(--dr-w),.08);color:var(--dr-fg)}
  .dr-sn .t.ok .dm,.dr-sn .t.err .dm{display:inline-flex}
  @keyframes dr-sn-pulse{50%{box-shadow:0 0 0 3px rgba(255,180,87,.25)}}
  @media(prefers-reduced-motion:reduce){.dr-sn .t .pins i.working{animation:none}}
  .dr-sn .t .mn:hover{background:rgba(var(--dr-w),.08);color:var(--dr-fg)}
  .dr-sn .t.err{border-color:rgba(255,90,95,.45)}.dr-sn .t.ok .bar i{width:100%}
  .dr-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483601;background:#1d2229;color:#fff;padding:10px 16px;border-radius:999px;font:600 13px system-ui,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.35)}
  /* Form-control guard. The shadow root below already keeps page rules out; these stay as a second line in case
     the overlay is ever mounted without one. OrgSpace's body:not(:has(.hal-app)) :is(input,select,textarea) sets
     min-height:44px + font-size:16px at (0,4,2); :not(#_pp) adds id weight (1,x,x) so each control re-asserts its own box + type. */
  .dr-pop textarea:not(#_pp){font:13px/1.4 system-ui,sans-serif;letter-spacing:normal;text-transform:none;padding:8px 10px;min-height:64px;height:auto;max-height:none}
  .dr-pop textarea.fix:not(#_pp){min-height:44px}
  .dr-fp-bd textarea:not(#_pp){font:12px/1.4 system-ui,sans-serif;letter-spacing:normal;text-transform:none;padding:8px 10px;min-height:56px;height:auto;max-height:none}
  .dr-dock-fly input[type=range]:not(#_pp){padding:0;margin:0;min-height:auto;height:24px;max-height:none}
  .dr-dock-fly .tints input[type=color]:not(#_pp){padding:0;width:26px;min-height:auto;height:26px;max-height:none}
  .dr-dock-fly .tints .hex:not(#_pp){font:11px ui-monospace,Menlo,monospace;letter-spacing:normal;text-transform:none;padding:0 7px;width:68px;min-height:auto;height:26px;max-height:none}`;
  // Everything the overlay draws lives in one shadow root, so no page rule (a global `button{}`, a utility `.on{}`)
  // can reach it. The host element is a custom tag no page selector names, reset with all:initial !important inline
  // so inherited page styles (font, color, letter-spacing) stop at the boundary, and fixed at 0×0 so it never takes
  // part in the page's layout. Events from inside the root reach window/document listeners retargeted to the host,
  // so those listeners read the real target with evTarget().
  const host = document.createElement('pinpoint-overlay');
  host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;top:0!important;left:0!important;width:0!important;height:0!important;margin:0!important;padding:0!important;border:0!important;overflow:visible!important;z-index:2147483647!important;pointer-events:auto!important;visibility:visible!important;opacity:1!important;transform:none!important;filter:none!important;contain:none!important;font:13px/1.45 system-ui,-apple-system,sans-serif!important;color:#e8edf2!important;text-align:left!important;direction:ltr!important';
  const root = host.attachShadow({ mode: 'open' });
  const evTarget = (e) => { const p = e.composedPath ? e.composedPath() : null; return p && p.length ? p[0] : e.target; };
  const st = document.createElement('style'); st.textContent = css; root.appendChild(st);
  document.body.appendChild(host);

  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const ico = (d, w) => `<svg viewBox="0 0 24 24" width="${w || 13}" height="${w || 13}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const ICO = { plus: ico('M12 5v14M5 12h14', 12), minus: ico('M5 12h14', 12), x: ico('M6 6l12 12M18 6L6 18', 12) };
  const canvas = el('div', 'dr-canvas');
  const hover = el('div', 'dr-hover');
  const layer = el('div'); // pins + rects live here (fixed-position children)
  const panel = el('div', 'dr-fp');
  root.append(canvas, hover, layer, panel);

  // ── helpers ──
  const cssPath = (node) => {
    const parts = [];
    while (node && node.nodeType === 1 && node !== document.body) {
      let s = node.tagName.toLowerCase();
      if (node.id) { parts.unshift(s + '#' + node.id); break; }
      const cls = [...node.classList].filter((c) => !c.startsWith('dr-')).slice(0, 2);
      if (cls.length) s += '.' + cls.join('.');
      const sib = [...node.parentNode.children].filter((c) => c.tagName === node.tagName);
      if (sib.length > 1) s += `:nth-of-type(${sib.indexOf(node) + 1})`;
      parts.unshift(s); node = node.parentNode;
    }
    return parts.join(' > ');
  };
  const under = (x, y) => { canvas.style.pointerEvents = 'none'; const n = document.elementFromPoint(x, y); canvas.style.pointerEvents = ''; return n && n !== host ? n : null; }; // any overlay node hit-tests as the host
  const appState = () => { try { return typeof window.__designReviewState === 'function' ? window.__designReviewState() : window.__designReviewState || null; } catch (e) { return null; } };
  // ── sonner: ONE container at the bottom-right — a draggable header (PROGRESS · n active · x/y)
  // that folds the whole stack to a pill, holding a tile per sent batch. Each tile polls
  // (terminal states persist — a finished card stays green until dismissed via its own minimise/✕;
  // snDrop only stops it from resurrecting on reload)
  // GET <api>/<id> for claim + per-pin progress and minimises on its own (remembered per batch).
  // × hides the container; the dock's "Progress" chip (or sending new pins) brings it back.
  // Batches persist in localStorage — finished ones too, so the feedback notes stay readable
  // across a reload until dismissed (the 8 most recent are kept).
  const SNKEY = BRAND.key + ':batches', SNUI = BRAND.key + ':sn';
  let snUi = { pos: null, collapsed: false };
  try { Object.assign(snUi, JSON.parse(localStorage.getItem(SNUI) || '{}')); } catch (e) {}
  const snUiSave = () => { try { localStorage.setItem(SNUI, JSON.stringify(snUi)); } catch (e) {} };
  const sn = el('div', 'dr-sn empty'), snHd = el('div', 'hd'), snLs = el('div', 'ls');
  const snSum = el('span', 'sum'), snMn = el('button', 'ic', '–'), snX = el('button', 'ic', '×');
  snX.title = 'Hide progress (bring it back from the dock, or by sending new pins)';
  snHd.append(el('span', 'dr-grip', '⋮⋮'), el('b', '', 'Progress'), snSum, snMn, snX); sn.append(snHd, snLs); root.appendChild(sn);
  let snHover = false, snReady = false, snOpacity = 1, snHoverOpacity = 1, snHidden = false; // driven by the dock chip via the overlay registry
  sn.addEventListener('pointerenter', () => { snHover = true; snApply(); });
  sn.addEventListener('pointerleave', () => { snHover = false; snApply(); });
  const snApply = () => { // opacity / hidden from its own dock chip; blur + size from the global Look
    if (!snReady) return;
    sn.style.opacity = snHover ? snHoverOpacity : snOpacity; sn.style.display = snHidden || chatOpen ? 'none' : ''; // yields to the drawer, like the panel
    sn.classList.toggle('empty', !snLs.children.length); sn.classList.toggle('pill', snUi.collapsed);
    snMn.textContent = snUi.collapsed ? '+' : '–'; snMn.title = snUi.collapsed ? 'Expand' : 'Collapse to a pill';
    const lk = (typeof ovSettings === 'object' && ovSettings && ovSettings.look) || { size: 1, blur: 22 };
    sn.style.backdropFilter = sn.style.webkitBackdropFilter = `blur(${lk.blur}px) saturate(150%)`;
    sn.style.transform = lk.size === 1 ? '' : `scale(${lk.size})`;
    snPlace();
  };
  const snPlace = () => {
    sn.style.transformOrigin = snUi.pos ? 'top left' : 'bottom right';
    if (snUi.pos) { // dragged somewhere: keep it there (re-clamped to the viewport)
      const p = clampTo(sn, snUi.pos.x, snUi.pos.y);
      Object.assign(sn.style, { left: p.x + 'px', top: p.y + 'px', right: 'auto', bottom: 'auto' }); return;
    }
    let bottom = 16; // default corner: stay clear of the review panel when it sits there too
    if (panel.style.display !== 'none') { const r = panel.getBoundingClientRect(); if (r.width && r.right > window.innerWidth - 360 && r.bottom > window.innerHeight - 200) bottom = Math.max(16, window.innerHeight - r.top + 8); }
    Object.assign(sn.style, { left: '', top: '', right: (chatOpen ? chatW * chatScale + 16 : 16) + 'px', bottom: bottom + 'px' });
  };
  const ovCfgSafe = (id) => { try { return ovCfg(id); } catch (e) { return null; } };
  const snSetHidden = (v) => { snHidden = v; const c = window.__overlayRegistry && ovCfgSafe('progress'); if (c) c.hidden = v; if (typeof ovSave === 'function') ovSave(); snApply(); if (typeof renderHub === 'function') renderHub(); };
  const snSetCollapsed = (v) => { // whole container ↔ pill (this is the dock chip's "Pill" state)
    snUi.collapsed = v; snUiSave();
    const c = window.__overlayRegistry && ovCfgSafe('progress'); if (c && !c.hidden && (c.mode === 'pill') !== v) { c.mode = v ? 'pill' : 'open'; if (typeof ovSave === 'function') ovSave(); if (typeof renderHub === 'function') renderHub(); }
    snApply();
  };
  snMn.onclick = () => snSetCollapsed(!snUi.collapsed); snX.onclick = () => snSetHidden(true);
  snHd.title = 'Drag to move · click to collapse/expand'; // drag wiring happens at init (dragOrClick is declared later)
  const snRemove = (t) => { if (!t.isConnected) return; t.classList.add('out'); setTimeout(() => { t.remove(); snHeader(); snApply(); }, 200); };
  const snNotice = (m, kind, ttl) => { const t = el('div', 't ' + (kind || '')); t.append(el('div', 'st', m)); const x = el('button', 'mn', '×'); x.onclick = () => snRemove(t); t.append(x); snLs.appendChild(t); snHeader(); snApply(); if (ttl !== 0) setTimeout(() => snRemove(t), ttl || 3200); return t; };
  const toast = (m) => snNotice(m, '', 2600);
  let snBatches = [];
  try { snBatches = JSON.parse(localStorage.getItem(SNKEY) || '[]'); } catch (e) {}
  const snSave = () => { try { localStorage.setItem(SNKEY, JSON.stringify(snBatches)); } catch (e) {} };
  const snDrop = (id) => { snBatches = snBatches.filter((b) => b.id !== id); snSave(); };
  const snHeader = () => { // aggregate line: n active · resolved/total (+ waiting)
    const ts = [...snLs.querySelectorAll('.t[data-id]')];
    let res = 0, tot = 0, waiting = 0, working = 0;
    ts.forEach((t) => { res += Number(t.dataset.res || 0); tot += Number(t.dataset.tot || 0); if (t.dataset.wait === '1') waiting++; working += Number(t.dataset.working || 0); });
    if (!ts.length) { snSum.textContent = ''; return; }
    snSum.innerHTML = `<em>${ts.length}</em> batch${ts.length === 1 ? '' : 'es'} · <em>${res}/${tot}</em> resolved${working ? ` · ${working} in progress` : ''}${waiting ? ` · ${waiting} waiting` : ''}`;
  };
  function snTrack(b) { // b: { id, total, page, at, min? }
    const t = el('div', 't wait' + (b.min ? ' min' : '')); t.dataset.id = b.id; t.dataset.tot = b.total || 1;
    const keys = b.total ? Array.from({ length: b.total }, (_, i) => String(i + 1)) : ['0']; // '0' = the general note (note-only batch)
    const tt = el('div', 'tt'), mini = el('span', 'mini', `0/${keys.length}`); tt.append(el('span', '', b.total ? `${b.total} pin${b.total === 1 ? '' : 's'} sent` : 'General note sent'), mini);
    const setMin = (v) => { b.min = v; snSave(); t.classList.toggle('min', v); mn.innerHTML = v ? ICO.plus : ICO.minus; mn.title = v ? 'Expand' : 'Minimise'; };
    const mn = el('button', 'mn', b.min ? ICO.plus : ICO.minus); mn.title = b.min ? 'Expand' : 'Minimise'; mn.setAttribute('aria-label', 'Minimise'); mn.onclick = (e) => { e.stopPropagation(); setMin(!b.min); };
    tt.onclick = () => setMin(!b.min); tt.title = 'Click to minimise/expand';
    if (BRAND.chat) { const cb = el('button', '', 'chat'); cb.style.cssText = 'cursor:pointer;border:0;background:rgba(255,255,255,.12);color:inherit;font:600 10px/1 ui-monospace,Menlo,monospace;letter-spacing:.06em;text-transform:uppercase;border-radius:99px;padding:3px 8px;margin-left:6px'; cb.title = 'Open the chat with this batch\'s worker'; cb.onclick = (e) => { e.stopPropagation(); openChat(b.id); }; tt.append(cb); }
    const st = el('div', 'st', 'Waiting for a session to pick it up…');
    const bar = el('div', 'bar'); bar.append(el('i'));
    const pins = el('div', 'pins'); keys.forEach((k) => { const d = el('i', '', k === '0' ? '✎' : k); d.title = `${k === '0' ? 'General note (no pins in this batch)' : 'Pin ' + k} · pending`; pins.append(d); });
    // Notes the working session writes with report-pin render here, so a question asked
    // through a pin is answered on the page instead of only in that session's terminal.
    const fb = el('div', 'fb'); fb.style.display = 'none';
    const dm = el('button', 'dm', ICO.x); dm.title = 'Dismiss'; dm.setAttribute('aria-label', 'Dismiss'); dm.onclick = (e) => { e.stopPropagation(); stop(); snDrop(b.id); snRemove(t); };
    tt.append(el('span', 'sp'), mini, mn, dm); t.append(tt, st, bar, pins, fb); snLs.appendChild(t); snHeader(); snApply();
    let timer = null, misses = 0, doneAt = 0;
    const stop = () => { if (timer) clearTimeout(timer); timer = null; };
    t._stop = stop; // snRetrack ends a card's polling before replacing it with a grown one
    const paint = (s) => {
      const claimed = !!s.claimedBy, who = s.claimedLabel || (claimed ? s.claimedBy.slice(0, 8) : '');
      const n = keys.length;
      // A finished batch is never 'waiting', even when nothing ever claimed it (a CLI-driven
      // session resolves pins without a claim) — otherwise the bar keeps its scanning animation.
      const settled = claimed || s.complete;
      t.classList.toggle('wait', !settled); t.classList.toggle('ok', s.complete);
      bar.firstChild.style.setProperty('--p', Math.round((s.resolved / Math.max(1, n)) * 100) + '%');
      mini.textContent = settled ? `${s.resolved}/${n}` : `0/${n} · waiting`;
      const counts = { done: 0, skipped: 0, question: 0, working: 0 };
      pins.querySelectorAll('i').forEach((d, i) => { const k = keys[i], p = s.progress[k]; d.className = p ? p.status : ''; if (p) counts[p.status]++; d.title = `${k === '0' ? 'General note (no pins in this batch)' : 'Pin ' + k} · ${p ? p.status : 'pending'}${p && p.note ? ' — ' + p.note : ''}`; });
      const notes = keys.map((k) => [k, s.progress[k]]).filter(([, p]) => p && p.note);
      fb.innerHTML = ''; fb.style.display = notes.length ? '' : 'none';
      if (notes.length) {
        fb.append(el('div', 'fh', `Feedback from ${BRAND.name}`));
        notes.forEach(([k, p]) => { const i = el('div', 'fi ' + p.status); i.append(el('b', '', `${k === '0' ? 'General note' : 'Pin ' + k}${p.status === 'question' ? ' · needs you' : ''}`), document.createTextNode(p.note)); fb.append(i); });
      }
      if (s.complete) st.textContent = `Done — ${counts.done} fixed${counts.skipped ? `, ${counts.skipped} skipped` : ''}${counts.question ? `, ${counts.question} answered` : ''}${notes.length ? '' : ` · see the reply in ${who || 'the session'}`}`;
      else if (claimed) st.textContent = `${who} is on it · ${s.resolved}/${n} resolved${counts.working ? ` · working on ${keys[0] === '0' ? 'the note' : 'pin ' + [...pins.querySelectorAll('i.working')].map((d) => d.textContent).join(', ')}` : ''}`;
      else st.textContent = s.to && s.to !== 'any' ? 'Waiting for the addressed session…' : 'Waiting for a session to pick it up…';
      Object.assign(t.dataset, { res: s.resolved, tot: n, wait: settled ? '0' : '1', working: counts.working }); snHeader();
    };
    const tick = async () => {
      timer = null;
      try {
        const r = await fetch(API + BRAND.api + '/' + encodeURIComponent(b.id));
        if (r.status === 404) { misses++; if (misses > 3) { st.textContent = 'Batch no longer on the server'; snDrop(b.id); return; } }
        else if (r.ok) { misses = 0; const s = await r.json(); paint(s); if (s.complete) { if (!doneAt) doneAt = Date.now(); if (!b.done) { b.done = true; snSave(); } return; } }
      } catch (e) { misses++; st.textContent = 'Server unreachable — retrying…'; }
      if (Date.now() - b.at > 6 * 3600 * 1000) { snDrop(b.id); snRemove(t); return; } // stale
      timer = setTimeout(tick, misses ? Math.min(10000, 2000 * (misses + 1)) : 2000);
    };
    tick();
  }
  // Pins sent from the chat drawer into an existing worker conversation grow that batch:
  // restart its progress card with the new total (the old card may already have stopped polling).
  function snRetrack(id, total) {
    const old = snLs.querySelector('.t[data-id="' + CSS.escape(id) + '"]'); if (old) { if (old._stop) old._stop(); old.remove(); snHeader(); }
    let b = snBatches.find((x) => x.id === id);
    if (!b) { b = { id, page: location.pathname }; snBatches.push(b); }
    b.total = total; b.done = false; b.at = Date.now(); snSave(); if (snHidden) snSetHidden(false); snTrack(b);
  }
  // /clear also empties the batch's pins on the server (the next ones start at #1 again): drop the
  // progress card that counted the forgotten ones. Only a card tracked before the reset goes — the
  // event replays on reload, and a card re-tracked by pins sent after the clear must survive it.
  function snForget(id, at) {
    const b = id ? snBatches.find((x) => x.id === id) : null; if (!b || (at && b.at > at)) return;
    const t = snLs.querySelector('.t[data-id="' + CSS.escape(id) + '"]'); if (t) { if (t._stop) t._stop(); snRemove(t); }
    snDrop(id);
  }
  snBatches = snBatches.filter((b) => Date.now() - b.at < 6 * 3600 * 1000);
  { const fin = snBatches.filter((b) => b.done); if (fin.length > 8) { const cut = new Set(fin.sort((x, y) => x.at - y.at).slice(0, fin.length - 8).map((b) => b.id)); snBatches = snBatches.filter((b) => !cut.has(b.id)); } } // keep the 8 most recent finished cards
  snSave();
  const clampTo = (node, x, y) => {
    const b = node.getBoundingClientRect(); // rendered size — honours a scale transform
    return {
      x: Math.max(8, Math.min(window.innerWidth - b.width - 8, x)),
      y: Math.max(8, Math.min(window.innerHeight - b.height - 8, y)),
    };
  };
  // drag by `handle`; a press with no travel counts as a click
  const dragOrClick = (handle, node, onMove, onClick) => {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target instanceof Element && e.target !== handle && e.target.closest('button,input,textarea'))) return;
      const sx = e.clientX, sy = e.clientY, r = node.getBoundingClientRect(), ox = sx - r.left, oy = sy - r.top;
      let moved = false;
      const move = (ev) => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        moved = true; const p = clampTo(node, ev.clientX - ox, ev.clientY - oy); onMove(p.x, p.y);
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (!moved && onClick) onClick(); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
  };

  // ── the panel chrome (open ↔ pill), same anatomy as FloatingPanel ──
  // Default corner: pinpoint (live app) docks top-right; the bare review brand keeps
  // bottom-right because a mockup's tweaks panel usually owns top-right.
  const CORNER_TOP = BRAND.key === 'pinpoint';
  const cornerOrigin = CORNER_TOP ? 'top right' : 'bottom right';
  const cornerStyle = CORNER_TOP
    ? { left: '', top: '16px', right: '16px', bottom: 'auto' }
    : { left: '', top: '', right: '16px', bottom: '16px' };
  const placePanel = () => {
    // the Look scale origin must follow the anchor: a corner-anchored panel scales toward its corner,
    // a positioned one scales from its top-left so left/top stay equal to the rendered rect
    panel.style.transformOrigin = state.panelPos ? 'top left' : cornerOrigin;
    if (!state.panelPos) { Object.assign(panel.style, cornerStyle); return; }
    const p = clampTo(panel, state.panelPos.x, state.panelPos.y);
    Object.assign(panel.style, { left: p.x + 'px', top: p.y + 'px', right: 'auto', bottom: 'auto' });
  };
  const setCollapsed = (c) => { state.collapsed = c; save(); buildPanel(); render(); if (typeof snPlace === 'function') snPlace(); };
  let body = null, hdCount = null, annBtn = null, dot = null;
  function buildPanel() {
    panel.innerHTML = ''; panel.classList.toggle('pill', state.collapsed);
    if (state.collapsed) {
      Object.assign(panel.style, { width: '', height: '' });
      dot = el('i', 'dr-dot');
      const b = el('b'); b.append(dot, document.createTextNode(BRAND.name)); hdCount = el('span', 'dr-cnt', '0'); b.append(hdCount);
      const x = el('button', 'dr-fp-min', '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>'); x.setAttribute('aria-label', 'Expand'); x.onclick = () => setCollapsed(false);
      panel.append(el('span', 'dr-grip', '⋮⋮'), b, ...(BRAND.chat ? [chatBtn()] : []), x);
      body = null; annBtn = null; convoLine = null;
      dragOrClick(panel, panel, (x2, y2) => { state.panelPos = { x: x2, y: y2 }; placePanel(); save(); }, () => setCollapsed(false));
    } else {
      Object.assign(panel.style, { width: state.size.w + 'px', height: state.size.h ? state.size.h + 'px' : '' });
      const hd = el('div', 'dr-fp-hd');
      const b = el('b'); b.append(el('span', 'dr-grip', '⋮⋮'), document.createTextNode(BRAND.name)); hdCount = el('span', 'dr-cnt', '0'); b.append(hdCount);
      const r = el('div', 'r');
      dot = el('i', 'dr-dot'); annBtn = el('button', 'dr-ann'); annBtn.append(dot, document.createTextNode('annotate')); annBtn.title = 'Toggle annotate mode (R)'; annBtn.onclick = toggle;
      const m = el('button', 'dr-fp-min', '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg>'); m.setAttribute('aria-label', 'Collapse'); m.onclick = () => setCollapsed(true);
      r.append(annBtn, ...(BRAND.chat ? [chatBtn()] : []), m); hd.append(b, r);
      body = el('div', 'dr-fp-bd');
      const rz = el('div', 'dr-fp-rz'); rz.setAttribute('aria-label', 'Resize');
      rz.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        // work in the panel's own (unscaled) px: Look size scales the rendered rect, so pointer
        // deltas are divided by the scale and the base size comes from offsetWidth/Height, not the rect
        // pin a corner-anchored panel to its current rect first so it grows toward the cursor, not away from it
        if (!state.panelPos) { const r0 = panel.getBoundingClientRect(); state.panelPos = { x: r0.left, y: r0.top }; placePanel(); }
        const sx = e.clientX, sy = e.clientY, rr = panel.getBoundingClientRect(), sz = rr.width / (panel.offsetWidth || rr.width) || 1, w0 = panel.offsetWidth, h0 = panel.offsetHeight;
        const move = (ev) => {
          state.size = { w: Math.max(248, Math.min((window.innerWidth - rr.left - 8) / sz, w0 + (ev.clientX - sx) / sz)), h: Math.max(200, Math.min((window.innerHeight - rr.top - 8) / sz, h0 + (ev.clientY - sy) / sz)) };
          Object.assign(panel.style, { width: state.size.w + 'px', height: state.size.h + 'px' });
        };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); save(); };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      });
      panel.append(hd, body, rz);
      dragOrClick(hd, panel, (x2, y2) => { state.panelPos = { x: x2, y: y2 }; placePanel(); save(); }, null);
    }
    placePanel();
  }

  // ── render ──
  function render() {
    canvas.classList.toggle('on', state.on);
    if (!state.on) hover.style.display = 'none'; // send() and friends turn annotate off without a pointer event
    if (dot) dot.classList.toggle('on', state.on);
    if (annBtn) annBtn.classList.toggle('on', state.on);
    if (chatEl && chatEl._dot) { chatEl._dot.classList.toggle('on', state.on); chatEl._ann.classList.toggle('on', state.on); }
    if (hdCount) hdCount.textContent = state.pins.length;
    if (chatEl && chatEl._pins) renderChatPins(); // the drawer mirrors this list while it hides the panel
    layer.innerHTML = '';
    state.pins.forEach((p, i) => {
      const r = el('div', 'dr-rect'); Object.assign(r.style, { left: p.rect.x + 'px', top: p.rect.y + 'px', width: p.rect.w + 'px', height: p.rect.h + 'px' });
      const b = el('div', 'dr-pin' + (p.comment ? ' done' : ''), String(i + 1)); Object.assign(b.style, { left: p.rect.x + 'px', top: p.rect.y + 'px' });
      b.onclick = (e) => { e.stopPropagation(); openPop(i); };
      layer.append(r, b);
    });
    if (!body) return;
    body.innerHTML = '';
    if (!state.on) body.append(el('div', 'hint', 'Annotate mode is off — turn it on to pin feedback. Pins you already placed stay listed below.'));
    if (state.on && !state.pins.length) body.append(el('div', 'hint', 'Drag a box over any region, or click an element, then write what is wrong.<br>Rects are viewport-relative — keep the page at the scroll position you annotated.'));
    state.pins.forEach((p, i) => {
      const it = el('div', 'it', `<span class="n">${i + 1}</span><div style="flex:1;min-width:0"><div class="k">${p.type || 'note'}${p.element ? ' · ' + p.element.tag : ''}</div><div class="c">${p.comment || '<i style="color:#8a94a0">no comment yet</i>'}</div></div>`);
      const rm = el('button', 'rm', '×'); rm.title = 'Remove pin';
      rm.onclick = (e) => { e.stopPropagation(); state.pins.splice(i, 1); save(); closePop(); };
      it.append(rm); it.onclick = () => openPop(i); body.append(it);
    });
    body.append(el('div', 't', 'General note'));
    const g = el('textarea', 'gen'); g.placeholder = 'Anything not tied to a pin…'; g.value = state.general; g.oninput = () => { state.general = g.value; save(); sendBtn.disabled = !canSend(); }; body.append(g);

    if (BRAND.sessions) {
      // Multi-session addressing (pinpoint). Collapsed by default to one quiet line
      // ("To: Auto · change"); the picker only appears when the user asks for it.
      let cur = localStorage.getItem(BRAND.key + ':to') || '';
      const line = el('div', 'hint'); line.style.cssText = 'display:flex;gap:6px;align-items:center;margin:2px 0 8px';
      const autoLabel = AUTO_WORKER ? 'Auto (worker)' : 'Auto';
      const who = el('span'); who.textContent = 'To: ' + (cur ? (cur === 'worker' ? 'Headless worker' : cur) : autoLabel);
      const chg = el('button'); chg.type = 'button'; chg.textContent = 'change'; chg.style.cssText = 'background:none;border:0;padding:0;color:inherit;text-decoration:underline;cursor:pointer;font:inherit';
      const alt = el('button'); alt.type = 'button'; alt.style.cssText = chg.style.cssText; alt.style.display = 'none'; alt.title = 'Flip for the next Send only';
      alt.onclick = () => { convoForceNew = !convoForceNew; if (convoLine) convoLine(); };
      line.append(who, alt, chg); body.append(line);
      // Themed in-flow list (a native <select> is off-theme and Chromium dismisses its popup
      // whenever the panel re-lays out). "change" toggles it; picking an option closes it.
      const menu = el('div', 'dr-to'); menu.style.display = 'none'; menu.setAttribute('role', 'listbox');
      let known = [];
      const nameOf = (v, list) => v === 'worker' ? 'Headless worker' : v ? ((list.find((x) => x.id === v) || {}).label || v) : autoLabel;
      const fill = (list, fetched) => {
        known = list;
        if (fetched && cur && cur !== 'worker' && !list.some((x) => x.id === cur)) { cur = ''; localStorage.removeItem(BRAND.key + ':to'); } // the chosen session is gone: back to Auto, never send a stale id
        const items = [{ v: '', t: 'Auto', d: AUTO_WORKER ? 'headless worker, chat in the drawer' : 'a session named *' + BRAND.server + '*, else first to pick it up' }];
        if (BRAND.chat && !AUTO_WORKER) items.push({ v: 'worker', t: 'Headless worker', d: 'always spawn one for this batch' });
        list.forEach((x) => items.push({ v: x.id, t: x.label, d: x.cwd ? x.cwd.split('/').pop() : '' }));
        menu.innerHTML = '';
        items.forEach((i) => {
          const op = el('button', 'op' + (i.v === cur ? ' on' : '')); op.type = 'button'; op.setAttribute('role', 'option'); op.setAttribute('aria-selected', String(i.v === cur));
          op.innerHTML = '<span class="ck">' + (i.v === cur ? '&#10003;' : '') + '</span><span class="lb">' + esc(i.t) + (i.d ? ' <span class="d">' + esc(i.d) + '</span>' : '') + '</span>';
          op.onclick = () => { cur = i.v; if (cur) localStorage.setItem(BRAND.key + ':to', cur); else localStorage.removeItem(BRAND.key + ':to'); fill(known, true); menu.style.display = 'none'; };
          menu.append(op);
        });
        convoLine();
      };
      const convoTitle = (c) => { let path = c.page; try { path = new URL(c.page).pathname; } catch (e) {} const t = new Date(c.startedAt || c.lastAt); const hh = isNaN(t) ? '' : t.toTimeString().slice(0, 5); return hh + ' ' + path + (c.pins ? ' \u00b7 ' + c.pins + ' pin' + (c.pins === 1 ? '' : 's') : ''); };
      convoLine = () => {
        if (!AUTO_WORKER || cur) { who.textContent = 'To: ' + nameOf(cur, known); alt.style.display = 'none'; return; }
        const cont = Boolean(convoTarget) && !convoForceNew;
        who.textContent = cont ? 'Continuing ' + convoTitle(convoTarget) : 'New conversation';
        alt.textContent = cont ? 'start new' : 'continue'; alt.style.display = convoTarget ? '' : 'none';
      };
      fill([], false);
      chg.onclick = () => {
        if (menu.style.display !== 'none') { menu.style.display = 'none'; return; }
        fetch(API + BRAND.sessions).then((r) => r.json()).then((l) => fill(l, true)).catch(() => {}).finally(() => { menu.style.display = ''; });
      };
      body.append(menu);
      if (AUTO_WORKER) refreshConvoTarget();
      if (cur) fetch(API + BRAND.sessions).then((r) => r.json()).then((l) => fill(l, true)).catch(() => {});
    }
    if (BRAND.chat && MODELS.length > 1) {
      // Same collapsed shape as the To: line: one quiet "Model: Opus · change" until asked.
      const line = el('div', 'hint'); line.style.cssText = 'display:flex;gap:6px;align-items:center;margin:-4px 0 8px';
      const who = el('span');
      const chg = el('button'); chg.type = 'button'; chg.textContent = 'change'; chg.style.cssText = 'background:none;border:0;padding:0;color:inherit;text-decoration:underline;cursor:pointer;font:inherit';
      const menu = el('div', 'dr-to'); menu.style.display = 'none'; menu.setAttribute('role', 'listbox');
      modelLine = () => {
        const cur = modelPref();
        who.textContent = 'Model: ' + modelInUse(cur);
        menu.innerHTML = '';
        MODELS.forEach((m) => {
          const on = m.id === cur;
          const op = el('button', 'op' + (on ? ' on' : '')); op.type = 'button'; op.setAttribute('role', 'option'); op.setAttribute('aria-selected', String(on));
          op.innerHTML = '<span class="ck">' + (on ? '&#10003;' : '') + '</span><span class="lb">' + esc(m.label) + (m.note ? ' <span class="d">' + esc(m.note) + '</span>' : '') + '</span>';
          op.onclick = () => { menu.style.display = 'none'; pickModel(m.id); };
          menu.append(op);
        });
      };
      modelLine();
      chg.onclick = () => { menu.style.display = menu.style.display === 'none' ? '' : 'none'; };
      line.append(who, chg); body.append(line, menu);
    }
    const sendBtn = el('button', 'send', 'Send to Claude →'); sendBtn.disabled = !canSend(); sendBtn.onclick = send; body.append(sendBtn);
    // Shortcuts fold: closed by default (it is reference, not workflow), remembered per page.
    const hint = el('div', 'hint' + (state.hintOpen ? '' : ' off'));
    const hintTg = el('button', 'dr-fp-tg'); hintTg.type = 'button'; hintTg.title = 'Show / hide the shortcuts'; hintTg.setAttribute('aria-expanded', String(!!state.hintOpen)); hintTg.innerHTML = '<i class="chev"></i>shortcuts';
    hintTg.onclick = () => { const off = hint.classList.toggle('off'); hintTg.setAttribute('aria-expanded', String(!off)); state.hintOpen = !off; save(); };
    const hintFd = el('div', 'dr-fp-fold'); const hintIn = el('div'); hintIn.innerHTML = '<kbd>R</kbd> annotate on/off · <kbd>Esc</kbd> close popover · <kbd>⌘↵</kbd> send · <kbd>⌥↵</kbd> save · drag the header to move · pins persist in this browser until sent'; hintFd.append(hintIn); hint.append(hintTg, hintFd); body.append(hint);
  }
  const canSend = () => state.pins.some((p) => p.comment) || state.general.trim().length > 0;

  // ── popover ──
  let pop = null, popHover = false;
  // Mirrors pApply for the panel: idle/hover opacity from the review overlay's config, blur + scale from the Look.
  const popApply = () => {
    if (!pop) return;
    pop.style.opacity = popHover ? pHoverOpacity : pOpacity;
    pop.style.display = pHidden ? 'none' : '';
    const lk = (typeof ovSettings === 'object' && ovSettings && ovSettings.look) || { size: 1, blur: 22 };
    pop.style.backdropFilter = pop.style.webkitBackdropFilter = `blur(${lk.blur}px) saturate(150%)`;
    pop.style.transform = lk.size === 1 ? '' : `scale(${lk.size})`; pop.style.transformOrigin = 'top left';
  };
  function closePop() { if (pop) { pop.remove(); pop = null; } state.editing = null; render(); }
  function openPop(i) {
    closePop(); const p = state.pins[i]; state.editing = i;
    pop = el('div', 'dr-pop');
    pop.innerHTML = `<div class="h"><span>Pin ${i + 1}${p.element ? ' · element' : ' · region'}</span><span>${Math.round(p.rect.w)}×${Math.round(p.rect.h)} · ⌘↵ send · ⌥↵ save</span></div>
      ${p.element ? `<div class="el">${p.element.path}${p.element.text ? '<br>“' + p.element.text.slice(0, 80) + '”' : ''}</div>` : ''}
      <div class="dr-types">${TYPES.map((t) => `<button data-t="${t}" class="${p.type === t ? 'on' : ''}">${t}</button>`).join('')}</div>
      <textarea class="c" placeholder="What's wrong / what you notice">${p.comment || ''}</textarea>
      <textarea class="fix" placeholder="What you'd do instead (optional)">${p.fix || ''}</textarea>
      <div class="row"><button class="del">Delete</button><button class="x">Close</button><button class="ok">Save</button></div>`;
    // Place beside the selection: right → left → below → above, using the popover's REAL size
    // (measured after mount, visibility hidden). A fixed guess pinned it into the corner whenever
    // the selection touched the viewport edge — and on top of the very thing being annotated.
    pop.style.visibility = 'hidden'; root.appendChild(pop);
    // The popover is part of the review overlay: it takes the panel's opacity / hover-full
    // behaviour and the global Look (size, blur, tint via the --dr-* tokens) — see popApply.
    Object.assign(pop.style, { width: state.popSize.w + 'px', height: state.popSize.h ? state.popSize.h + 'px' : '' });
    pop.addEventListener('pointerenter', () => { popHover = true; popApply(); });
    pop.addEventListener('pointerleave', () => { popHover = false; popApply(); });
    popApply();
    const sz = (typeof ovSettings === 'object' && ovSettings && ovSettings.look.size) || 1; // same Look size as every other overlay
    const W = pop.offsetWidth * sz, H = pop.offsetHeight * sz, vw = window.innerWidth, vh = window.innerHeight, G = 12, r = p.rect;
    const cands = [
      { x: r.x + r.w + G, y: r.y },                 // right
      { x: r.x - W - G, y: r.y },                   // left
      { x: r.x, y: r.y + r.h + G },                 // below
      { x: r.x, y: r.y - H - G },                   // above
    ];
    const fits = (c) => c.x >= G && c.y >= G && c.x + W <= vw - G && c.y + H <= vh - G;
    let c = cands.find(fits);
    if (!c) { // nothing fits (selection spans the screen): overlay near the selection's centre, clamped
      c = { x: r.x + r.w / 2 - W / 2, y: r.y + r.h / 2 - H / 2 };
    }
    c.x = Math.max(G, Math.min(vw - W - G, c.x)); c.y = Math.max(G, Math.min(vh - H - G, c.y));
    Object.assign(pop.style, { left: c.x + 'px', top: c.y + 'px', visibility: '' });
    // Draggable by its header, so the reviewer can always move it off what they're looking at.
    const hd = pop.querySelector('.h'); hd.style.cursor = 'grab';
    hd.onpointerdown = (e) => {
      const sx = e.clientX - pop.offsetLeft, sy = e.clientY - pop.offsetTop;
      const mv = (ev) => Object.assign(pop.style, { left: Math.max(G, Math.min(vw - W - G, ev.clientX - sx)) + 'px', top: Math.max(G, Math.min(vh - H - G, ev.clientY - sy)) + 'px' });
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    };
    // Resize from the corner, same maths as the panel: work in unscaled px, clamp to the viewport.
    const rz = el('div', 'dr-fp-rz'); rz.setAttribute('aria-label', 'Resize'); pop.appendChild(rz);
    rz.addEventListener('pointerdown', (e) => {
      e.stopPropagation(); e.preventDefault();
      const sx = e.clientX, sy = e.clientY, rr = pop.getBoundingClientRect(), s2 = rr.width / (pop.offsetWidth || rr.width) || 1, w0 = pop.offsetWidth, h0 = pop.offsetHeight;
      const move = (ev) => {
        state.popSize = { w: Math.max(280, Math.min((window.innerWidth - rr.left - G) / s2, w0 + (ev.clientX - sx) / s2)), h: Math.max(260, Math.min((window.innerHeight - rr.top - G) / s2, h0 + (ev.clientY - sy) / s2)) };
        Object.assign(pop.style, { width: state.popSize.w + 'px', height: state.popSize.h + 'px' });
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); save(); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    pop.querySelectorAll('.dr-types button').forEach((b) => b.onclick = () => { p.type = b.dataset.t; pop.querySelectorAll('.dr-types button').forEach((o) => o.classList.toggle('on', o === b)); save(); });
    const commitPop = () => { p.comment = pop.querySelector('.c').value.trim(); p.fix = pop.querySelector('.fix').value.trim(); save(); };
    pop.querySelector('.ok').onclick = () => { commitPop(); closePop(); };

    pop.querySelector('.x').onclick = closePop;
    pop.querySelector('.del').onclick = () => { state.pins.splice(i, 1); save(); closePop(); };
    pop.querySelector('.c').focus();
  }

  // ── pointer: drag box or click element ──
  canvas.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; state.drag = { x: e.clientX, y: e.clientY, live: null }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (state.drag) {
      const d = state.drag; const x = Math.min(d.x, e.clientX), y = Math.min(d.y, e.clientY), w = Math.abs(e.clientX - d.x), h = Math.abs(e.clientY - d.y);
      if (!d.live) { d.live = el('div', 'dr-rect'); layer.appendChild(d.live); }
      Object.assign(d.live.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
      hover.style.display = 'none'; return;
    }
    const n = under(e.clientX, e.clientY);
    if (n) { const r = n.getBoundingClientRect(); Object.assign(hover.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }); } else hover.style.display = 'none';
  });
  canvas.addEventListener('pointerup', (e) => {
    const d = state.drag; if (!d) return; state.drag = null; if (d.live) d.live.remove();
    const w = Math.abs(e.clientX - d.x), h = Math.abs(e.clientY - d.y);
    let pin;
    if (w < 6 && h < 6) {
      const n = under(e.clientX, e.clientY); if (!n) return; const r = n.getBoundingClientRect();
      pin = { rect: { x: r.left, y: r.top, w: r.width, h: r.height }, element: { tag: n.tagName.toLowerCase(), path: cssPath(n), text: (n.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 200) } };
    } else {
      pin = { rect: { x: Math.min(d.x, e.clientX), y: Math.min(d.y, e.clientY), w, h }, element: null };
      const n = under(pin.rect.x + pin.rect.w / 2, pin.rect.y + pin.rect.h / 2);
      if (n) pin.near = { path: cssPath(n), text: (n.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 120) };
    }
    pin.type = ''; pin.comment = ''; pin.fix = ''; pin.state = appState(); pin.scrollY = window.scrollY; pin.at = new Date().toISOString();
    state.pins.push(pin); save(); render(); openPop(state.pins.length - 1);
  });

  // ── send ──
  async function send() {
    const chosen = BRAND.sessions ? (localStorage.getItem(BRAND.key + ':to') || '') : '';
    const cont = AUTO_WORKER && !chosen && convoTarget && !convoForceNew ? convoTarget : null;
    const body = { page: location.href, title: document.title, viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }, state: appState(), general: state.general, pins: state.pins, to: BRAND.sessions ? (chosen || (AUTO_WORKER ? 'worker' : '')) : undefined, model: modelPref(), effort: effortPref() };
    try {
      if (cont) {
        // Continue the page's conversation: the drawer's own path (pins are appended to its batch, numbered on).
        const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(cont.id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: state.general, pins: state.pins, model: modelPref(), effort: effortPref() }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error([j.error, j.hint].filter(Boolean).join(' \u2014 ') || String(r.status));
        if (state.pins.length) { if (Number(j.total) > 0) { if (snHidden) snSetHidden(false); snRetrack(cont.id, Number(j.total)); } else snNotice('Sent, but this pinpoint server ignored the pins \u2014 restart it.', 'err', 8000); }
        state.pins = []; state.general = ''; save(); state.on = false; closePop();
        if (BRAND.chat) openChat(cont.id);
        refreshConvoTarget();
        return;
      }
      const r = await fetch(API + BRAND.api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) { let m = ''; try { const j = await r.json(); m = [j.error, j.hint].filter(Boolean).join(' — '); } catch (_) {} throw new Error(m || String(r.status)); }
      const j = await r.json();
      const b = { id: j.id, total: state.pins.length, page: location.pathname, at: Date.now() };
      snBatches.push(b); snSave(); if (snHidden) snSetHidden(false); snTrack(b);
      state.pins = []; state.general = ''; save(); state.on = false; closePop();
      if (BRAND.chat && j.worker) openChat(j.id);
      convoForceNew = false; refreshConvoTarget(); // the new conversation is what the next Send continues
    } catch (e) {
      // A refusal from the server (e.g. no pinpoint_<project> session is live) carries its
      // own hint; anything else (network, non-JSON) is almost always "server not running".
      const m = e && e.message && !/^\d+$/.test(e.message) && !/fetch/i.test(e.message) ? e.message : '';
      snNotice(m || ('Send failed — is the ' + BRAND.server + ' server running on ' + API + '?'), 'err', m ? 10000 : 5000);
    }
  }

  // ── annotate toggle + keys ──
  function toggle() {
    state.on = !state.on; hover.style.display = 'none';
    if (!state.on) closePop();
    if (state.on && state.collapsed) { setCollapsed(false); return; } // setCollapsed renders
    render();
  }
  // Shortcuts yield only to text entry (typing "r" in a comment must not toggle
  // annotate); sliders, buttons and checkboxes inside the overlays still let R / H
  // / Esc through. Everything runs in the capture phase so it works even when focus
  // is inside an overlay, and keystrokes born inside overlay UI never reach the
  // page's own handlers (artifacts bind single letters on window).
  const isTextTarget = (t) => t instanceof Element && (t.matches('textarea, input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=button])') || t.isContentEditable);
  const inOverlay = (t) => t instanceof Element && !!t.closest('.dr-fp, .dr-pop, .dr-dock, .dr-dock-fly, .dr-chat');
  window.addEventListener('keydown', (e) => {
    // ⌘↵ / ^↵ = save + send the batch, ⌥↵ = save only — from the pin popover's
    // textareas or the panel's general note. Handled HERE because this capture
    // listener stopPropagation()s overlay keystrokes before they can reach any
    // handler on the textareas themselves.
    const t = evTarget(e);
    if (chatRenameKey && chatRenameKey(e)) return; // an inline conversation rename owns Enter / Esc
    if (chatMenuClose && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); chatMenuClose(); return; } // the conversation menu closes before anything else reacts to Esc
    if (chatLb) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); chatLb(); } return; } // the image lightbox owns the keyboard while it is up
    if (chatOpen && t instanceof Element && t.closest('.dr-chat')) {
      if (chatSlashKey && chatSlashKey(e)) return; // the "/" picker owns ↑ ↓ Enter Tab Esc while it is open
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeChat(); return; }
      if (e.key === 'Enter' && !e.shiftKey && t.classList.contains('dr-chat-ta')) { e.preventDefault(); e.stopPropagation(); chatSubmit(); return; }
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || e.altKey) && isTextTarget(t) && inOverlay(t)) {
      const inPop = pop && t.closest('.dr-pop');
      const isGen = t.classList.contains('gen');
      if (inPop || isGen) {
        e.preventDefault(); e.stopPropagation();
        if (inPop && state.editing != null && state.pins[state.editing]) {
          const p = state.pins[state.editing];
          p.comment = pop.querySelector('.c').value.trim(); p.fix = pop.querySelector('.fix').value.trim(); save();
          closePop();
        }
        if (isGen) { state.general = t.value; save(); }
        if (e.altKey && !e.metaKey && !e.ctrlKey) { if (isGen) t.blur(); }
        else if (canSend()) send();
        return;
      }
    }
    // Modifier combos belong to the browser/OS — Cmd/Ctrl+R reloads, Cmd+1-9 switches
    // tabs. Every overlay shortcut is a bare key, so anything held with a modifier
    // passes straight through instead of being preventDefault()ed away.
    if (!isTextTarget(t) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === 'r' || e.key === 'R') { e.preventDefault(); toggle(); }
      else if ((e.key === 'c' || e.key === 'C') && BRAND.chat) { e.preventDefault(); toggleChat(); }
      else if (e.key === 'h' || e.key === 'H') { e.preventDefault(); ovHideAll(); }
      else if (e.key === 'Escape') { if (chatOpen && !pop) closeChat(); else closePop(); }
      else if (/^[1-9]$/.test(e.key) && overlays[+e.key - 1]) { e.preventDefault(); flashChip(overlays[+e.key - 1]); cycle(overlays[+e.key - 1]); }
    }
    if (inOverlay(t)) e.stopPropagation();
  }, true);
  ['keypress', 'keyup'].forEach((t) => window.addEventListener(t, (e) => { if (inOverlay(evTarget(e))) e.stopPropagation(); }, true));

  // ── overlay dock: one draggable strip with a chip per floating panel ──
  // Every overlay registers { id, name, getEl, place, setOpacity(idle, hover),
  // setHidden, setCollapsed?, setLook({ size, blur }) }. Because the review panel
  // is now a FloatingPanel twin, both overlays have the same capabilities, so the
  // hub is one uniform block per overlay — State (open / pill / hidden), Opacity,
  // On hover — plus an "all overlays" block with the global look. Settings persist
  // globally so a reviewer's setup follows them between artifacts.
  const OVKEY = 'design-review:overlays';
  const OV_DEFAULT = { opacity: 1, mode: 'open', hidden: false };
  let ovSettings = { btn: null, hoverFull: true, lookOpen: false, look: { size: 1, blur: 22 }, items: {} };
  const ovLoad = (j) => {
    if (!j || typeof j !== 'object') return;
    if (j.btn !== undefined) ovSettings.btn = j.btn || null; // a partial blob must not move this origin's button
    Object.assign(ovSettings.look, j.look || {}); Object.assign(ovSettings.items, j.items || {}); if (j.dock) ovSettings.dock = j.dock;
    if (typeof j.hoverFull === 'boolean') ovSettings.hoverFull = j.hoverFull; if (typeof j.lookOpen === 'boolean') ovSettings.lookOpen = j.lookOpen;
    Object.values(ovSettings.items).forEach((it) => { if (it.mode === 'hidden') { it.mode = 'open'; it.hidden = true; } }); // older schema
  };
  let ovHadLocal = false;
  try { const raw = localStorage.getItem(OVKEY); if (raw) { ovHadLocal = true; ovLoad(JSON.parse(raw)); } } catch (e) {}
  // localStorage is per ORIGIN, so every app of a project (:4403, :4404, …) would open with its
  // own Look. The server keeps the last saved copy for the whole project and ships it with BRAND,
  // so it wins over this origin's cache; localStorage stays the offline fallback.
  ovLoad(BRAND.look);
  let lookPut = null;
  const ovSave = () => {
    try { localStorage.setItem(OVKEY, JSON.stringify(ovSettings)); } catch (e) {}
    clearTimeout(lookPut); // dragging a slider fires this on every step — write the project copy once
    lookPut = setTimeout(() => { try { fetch(API + '/api/look', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ovSettings) }).catch(() => {}); } catch (e) {} }, 400);
  };
  if (ovHadLocal && !BRAND.look) ovSave(); // nothing saved project-wide yet: seed it from the first app that opens
  // One persistent config object per overlay — created once, defaults filled in place —
  // so a control's handler can safely hold a reference across re-renders and saves.
  const ovCfg = (id, o) => {
    const it = ovSettings.items[id] || (ovSettings.items[id] = {});
    const base = Object.assign({}, OV_DEFAULT, o && o.defaultMode ? { mode: o.defaultMode } : {});
    for (const k in base) if (!(k in it)) it[k] = base[k];
    return it;
  };
  const overlays = [];
  // dock elements are created up front so register()/renderHub() can run before the
  // dock logic below is wired
  const dock = el('div', 'dr-dock'), dockTip = el('div', 'dr-dock-tip'), dockFly = el('div', 'dr-dock-fly');
  root.append(dock, dockTip, dockFly);
  if (!ovSettings.dock) ovSettings.dock = { edge: 'bottom', pos: null, mini: false, opacity: 1 };
  if (ovSettings.dock.opacity == null) ovSettings.dock.opacity = 1;
  let flyOpen = false, dockReady = false;

  const ovApply = (o) => {
    const c = ovCfg(o.id, o);
    o.setOpacity(c.opacity, ovSettings.hoverFull ? 1 : c.opacity);
    o.setHidden(c.hidden);
    if (o.setCollapsed && !c.hidden) o.setCollapsed(c.mode === 'pill');
    if (o.setLook) o.setLook(ovSettings.look);
  };
  const ovApplyAll = () => overlays.forEach(ovApply);
  const ovHideAll = () => {
    const allHidden = overlays.length && overlays.every((o) => ovCfg(o.id).hidden);
    overlays.forEach((o) => { ovCfg(o.id).hidden = !allHidden; });
    ovApplyAll(); ovSave(); renderHub();
  };
  const prior = window.__overlayRegistry;
  window.__overlayRegistry = {
    register(o) {
      overlays.push(o); ovApply(o); renderHub();
      o._off = () => { const i = overlays.indexOf(o); if (i >= 0) overlays.splice(i, 1); renderHub(); };
      // Overlays must not load on top of each other. The review panel remembers where
      // it was left, but if that spot now collides with another overlay's home (the
      // tweaks panel opens top-right), it gives way and returns to its own corner.
      if (o.id !== 'review' && o.id !== 'progress') requestAnimationFrame(() => {
        const other = o.getEl && o.getEl(); if (!other || !state.panelPos) return;
        const a = panel.getBoundingClientRect(), b = other.getBoundingClientRect();
        const hit = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        if (hit) { state.panelPos = null; save(); placePanel(); }
      });
      return o._off;
    },
  };
  if (prior && Array.isArray(prior.q)) prior.q.forEach((o) => window.__overlayRegistry.register(o));

  // the review panel registers exactly like the tweaks panel does
  let pHidden = false, pHover = false, pOpacity = 1, pHoverOpacity = 1;
  const pApply = () => { panel.style.opacity = pHover ? pHoverOpacity : pOpacity; panel.style.display = pHidden || chatOpen ? 'none' : ''; popApply(); snApply(); };
  panel.addEventListener('pointerenter', () => { pHover = true; pApply(); });
  panel.addEventListener('pointerleave', () => { pHover = false; pApply(); });
  window.__overlayRegistry.register({
    id: 'review', name: BRAND.name, defaultMode: 'pill',
    getEl: () => panel,
    place: (x, y) => { state.panelPos = { x, y }; placePanel(); save(); },
    setOpacity: (idle, hov) => { pOpacity = idle; pHoverOpacity = hov; pApply(); },
    setHidden: (h) => { pHidden = h; pApply(); },
    setCollapsed: (c) => { if (c !== state.collapsed) setCollapsed(c); },
    setLook: ({ size, blur }) => { panel.style.transform = size === 1 ? '' : `scale(${size})`; panel.style.transformOrigin = state.panelPos ? 'top left' : cornerOrigin; panel.style.backdropFilter = panel.style.webkitBackdropFilter = `blur(${blur}px) saturate(150%)`; placePanel(); popApply(); },
  });
  // the progress stack is an overlay of its own: dock chip cycles Open → Pill (collapsed cards) → Hidden
  window.__overlayRegistry.register({
    id: 'progress', name: 'Progress', defaultMode: 'open',
    getEl: () => sn,
    place: (x, y) => { snUi.pos = { x, y }; snUiSave(); snPlace(); },
    setOpacity: (idle, hov) => { snOpacity = idle; snHoverOpacity = hov; snApply(); },
    setHidden: (h) => { snHidden = h; snApply(); },
    setCollapsed: (c) => { if (c !== snUi.collapsed) snSetCollapsed(c); },
    setLook: () => snApply(),
  });

  // ── the dock ──
  // ◐ handle: drag to move (drop near a side edge → vertical, elsewhere → horizontal),
  // click → collapse to a single button with a count badge. One chip per overlay:
  // click cycles Open → Pill → Hidden (Pill skipped when the overlay can't collapse),
  // drag across scrubs opacity (fill = value), ⌥-click resets to 100. Right cluster:
  // hover-full toggle · Look flyout (size / blur / dock edge / reset) · hide all.
  const EYE_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3l18 18M10.6 10.6A3 3 0 0 0 13.4 13.4M6.7 6.7C4 8.5 2 12 2 12s3.5 7 10 7c1.6 0 3-.4 4.3-1M9.9 5.2A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.6 3.5"/></svg>';
  const IC_EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
  const IC_COLLAPSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/></svg>';
  const IC_LOOK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>';
  const LOOK_DEFAULT = { size: 1, blur: 22, tint: '#10141a' };
  // overlay colour: any hex the reviewer picks; text/line colours are derived from its luminance
  const DARK_FG = { fg: '#eef3f7', fg2: '#aeb7c2', fg3: '#6f7783', fg3b: '#8a94a0', onBg: '#dfe6ec', onFg: '#0c1116', w: '255,255,255' };
  const LIGHT_FG = { fg: '#1d2229', fg2: '#3e4a57', fg3: '#7a8593', fg3b: '#6a7582', onBg: '#1d2229', onFg: '#ffffff', w: '0,0,0' };
  const hexRgb = (h) => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const applyTint = () => {
    const rgb = hexRgb(ovSettings.look.tint) || [16, 20, 26];
    const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
    const t = lum > 0.55 ? LIGHT_FG : DARK_FG, r = host.style;
    r.setProperty('--dr-g', rgb.join(',')); r.setProperty('--dr-w', t.w); r.setProperty('--dr-fg', t.fg); r.setProperty('--dr-fg2', t.fg2); r.setProperty('--dr-fg3', t.fg3); r.setProperty('--dr-fg3b', t.fg3b); r.setProperty('--dr-on-bg', t.onBg); r.setProperty('--dr-on-fg', t.onFg);
  };
  if (!hexRgb(ovSettings.look.tint)) ovSettings.look.tint = '#10141a';
  applyTint();
  const dk = () => ovSettings.dock;
  const isVert = () => (dk().orient ? dk().orient === 'vertical' : dk().edge !== 'bottom');

  let dockHover = false;
  const applyDockOpacity = () => { dock.style.opacity = dockHover && ovSettings.hoverFull ? 1 : dk().opacity; };
  dock.addEventListener('pointerenter', () => { dockHover = true; applyDockOpacity(); });
  dock.addEventListener('pointerleave', () => { dockHover = false; applyDockOpacity(); });
  const placeDock = () => {
    dock.classList.toggle('vert', isVert()); dock.classList.toggle('side', dk().edge !== 'bottom'); dock.classList.toggle('left', dk().edge === 'left'); dock.classList.toggle('mini', !!dk().mini);
    const p = dk().pos;
    dock.classList.toggle('placed', !!p);
    if (p) { const c = clampTo(dock, p.x, p.y); Object.assign(dock.style, { left: c.x + 'px', top: c.y + 'px', right: 'auto', bottom: 'auto' }); }
    else dock.removeAttribute('style');
    applyDockOpacity(); // after the style reset, or it would be wiped on load
    placeFly();
  };
  const placeFly = () => {
    if (!flyOpen) return;
    const d = dock.getBoundingClientRect(), W = dockFly.offsetWidth, H = dockFly.offsetHeight, G = 10;
    let x, y;
    if (isVert()) { y = d.top + d.height / 2 - H / 2; x = dk().edge === 'left' || d.left + d.width + G + W < window.innerWidth ? d.right + G : d.left - W - G; }
    else { x = d.right - W; y = d.top - H - G; if (y < 8) y = d.bottom + G; }
    x = Math.max(8, Math.min(window.innerWidth - W - 8, x)); y = Math.max(8, Math.min(window.innerHeight - H - 8, y));
    Object.assign(dockFly.style, { left: x + 'px', top: y + 'px' });
  };
  // Edge snapping is decided by where the POINTER is released, not by the dock's box:
  // the user grabs the ◐ at one end of a 400px strip, so box-based zones snap early on
  // one side and late on the other. Pointer-based zones feel the same left and right.
  const snapEdge = (px) => {
    const E = 96;
    return px < E ? 'left' : px > window.innerWidth - E ? 'right' : 'bottom';
  };
  const cycleOrder = (o) => (o.setCollapsed ? ['open', 'pill', 'hidden'] : ['open', 'hidden']);
  const chipState = (c) => (c.hidden ? 'hidden' : c.mode);
  const setChipState = (o, c, s) => { c.hidden = s === 'hidden'; if (s !== 'hidden') c.mode = s; };
  const cycle = (o) => {
    const c = ovCfg(o.id, o), ord = cycleOrder(o), next = ord[(ord.indexOf(chipState(c)) + 1) % ord.length];
    setChipState(o, c, next); ovApply(o); ovSave(); renderHub();
  };
  const flashChip = (o) => { const ch = dock.querySelector(`.chip[data-id="${o.id}"]`); if (ch) { ch.classList.add('focus'); setTimeout(() => ch.classList.remove('focus'), 400); } };

  const chip = (o) => {
    const c = ovCfg(o.id, o), st = chipState(c);
    const ch = el('div', 'chip ' + st, `<span class="fill"></span><span class="dot"></span><span class="nm"></span><span class="pct"></span>`);
    ch.dataset.id = o.id; ch.querySelector('.nm').textContent = o.name;
    ch.title = `${o.name} · ${st}${st === 'hidden' ? '' : ' · ' + Math.round(c.opacity * 100) + '%'} — click cycles, drag scrubs opacity, ⌥click resets`;
    const paint = () => {
      const op = Math.round(c.opacity * 100), s = chipState(c);
      ch.style.setProperty('--op', op + '%'); ch.className = 'chip ' + s + (ch.classList.contains('scrub') ? ' scrub' : '');
      ch.querySelector('.pct').textContent = s === 'pill' ? 'pill' : s === 'open' && op < 100 ? op : '';
    };
    paint();
    let sx = null, sop = 0, moved = false, pid = null;
    ch.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (e.altKey) { c.opacity = 1; ovApply(o); ovSave(); paint(); return; }
      sx = isVert() ? e.clientY : e.clientX; sop = c.opacity * 100; moved = false; pid = e.pointerId; ch.setPointerCapture(pid);
    });
    ch.addEventListener('pointermove', (e) => {
      if (sx == null) return;
      const d = (isVert() ? -(e.clientY - sx) : e.clientX - sx);
      if (!moved && Math.abs(d) < 4) return;
      moved = true; ch.classList.add('scrub');
      if (c.hidden) c.hidden = false;
      c.opacity = Math.max(5, Math.min(100, Math.round(sop + d / 1.4))) / 100; ovApply(o); paint();
      const r = ch.getBoundingClientRect();
      dockTip.style.display = 'block'; dockTip.textContent = `${Math.round(c.opacity * 100)}%`;
      dockTip.style.left = (r.left + r.width / 2) + 'px'; dockTip.style.top = (r.top - 8) + 'px';
    });
    const end = () => {
      if (sx == null) return;
      if (!moved) cycle(o); else { ovSave(); renderHub(); }
      sx = null; ch.classList.remove('scrub'); dockTip.style.display = 'none';
    };
    ch.addEventListener('pointerup', end); ch.addEventListener('pointercancel', end);
    return ch;
  };
  const icBtn = (svg, title, cls, onClick) => { const b = el('button', 'ic' + (cls ? ' ' + cls : ''), svg); b.title = title; b.onclick = (e) => { e.stopPropagation(); onClick(); }; b.addEventListener('pointerdown', (e) => e.stopPropagation()); return b; };

  function renderHub() {
    if (!dockReady) return;
    dock.innerHTML = '';
    const allHidden = overlays.length > 0 && overlays.every((o) => ovCfg(o.id, o).hidden);
    dock.classList.toggle('all-hidden', allHidden);
    const h = el('span', 'h', `◐<span class="n">${overlays.length}</span>`); h.title = 'drag to move · click to collapse'; dock.append(h);
    overlays.forEach((o) => dock.append(chip(o)));
    dock.append(el('span', 'sep'));
    const collapsible = overlays.filter((o) => o.setCollapsed);
    const allOpen = collapsible.length > 0 && collapsible.every((o) => { const c = ovCfg(o.id, o); return !c.hidden && c.mode === 'open'; });
    const allPill = collapsible.length > 0 && collapsible.every((o) => { const c = ovCfg(o.id, o); return !c.hidden && c.mode === 'pill'; });
    dock.append(
      // open all / collapse all act on every collapsible overlay (and un-hide it)
      icBtn(IC_EXPAND, 'Open all panels', allOpen ? 'on' : '', () => { collapsible.forEach((o) => { const c = ovCfg(o.id, o); c.hidden = false; c.mode = 'open'; }); ovApplyAll(); ovSave(); renderHub(); }),
      icBtn(IC_COLLAPSE, 'Collapse all to pills', allPill ? 'on' : '', () => { collapsible.forEach((o) => { const c = ovCfg(o.id, o); c.hidden = false; c.mode = 'pill'; }); ovApplyAll(); ovSave(); renderHub(); }),
      el('span', 'sep'),
      // eye = show all (undo any hidden overlay); its twin, the crossed eye, hides all.
      // The hover behaviour lives in the Look flyout — an eye icon reads as show/hide.
      icBtn(EYE_ON, 'Show all', allHidden || overlays.some((o) => ovCfg(o.id, o).hidden) ? '' : 'on', () => { overlays.forEach((o) => { ovCfg(o.id, o).hidden = false; }); ovApplyAll(); ovSave(); renderHub(); }),
      icBtn(IC_LOOK, 'Look — size, blur, dock edge', flyOpen ? 'hot' : '', () => { flyOpen = !flyOpen; renderFly(); }),
      icBtn(EYE_OFF, 'Hide all (H)', allHidden ? 'on warn' : '', ovHideAll),
    );
    placeDock(); renderFly();
  }

  const rng = (value, min, max, unit, onInput) => {
    const w = el('div', 'r'); const i = document.createElement('input'); i.type = 'range'; i.min = min; i.max = max; i.step = 1; const v = el('span', 'v');
    const paint = () => { i.style.setProperty('--p', ((i.value - min) / (max - min) * 100) + '%'); v.textContent = i.value + unit; };
    i.value = Math.round(value); paint();
    i.oninput = () => { paint(); onInput(Number(i.value)); };
    i.addEventListener('pointerdown', (e) => e.stopPropagation());
    w.append(i, v); return { w, i, v };
  };
  function renderFly() {
    dockFly.classList.toggle('on', flyOpen);
    if (!flyOpen) return;
    dockFly.innerHTML = '';
    const look = ovSettings.look;
    const dirty = () => look.size !== 1 || look.blur !== 22 || look.tint !== '#10141a' || dk().opacity !== 1 || overlays.some((o) => ovCfg(o.id, o).opacity !== 1);
    const reLook = () => { ovSave(); overlays.forEach((o) => o.setLook && o.setLook(look)); };
    const t = el('div', 't', 'Look'); const reset = el('button', dirty() ? 'hot' : '', 'reset');
    reset.onclick = () => { Object.assign(look, LOOK_DEFAULT); applyTint(); dk().opacity = 1; applyDockOpacity(); overlays.forEach((o) => { ovCfg(o.id, o).opacity = 1; }); ovApplyAll(); reLook(); renderHub(); };
    t.append(reset);
    const s = rng(look.size * 100, 60, 140, '%', (v) => { look.size = v / 100; reLook(); s.v.classList.toggle('hot', v !== 100); reset.classList.toggle('hot', dirty()); });
    s.w.prepend('Size'); s.v.classList.toggle('hot', look.size !== 1);
    const b = rng(look.blur, 0, 40, 'px', (v) => { look.blur = v; reLook(); b.v.classList.toggle('hot', v !== 22); reset.classList.toggle('hot', dirty()); });
    b.w.prepend('Blur'); b.v.classList.toggle('hot', look.blur !== 22);
    // one slider for everything: every overlay's opacity AND the dock's
    const allOp = () => { const cs = overlays.map((o2) => ovCfg(o2.id, o2).opacity).concat(dk().opacity); return cs.reduce((a, c) => a + c, 0) / cs.length; };
    const o = rng(allOp() * 100, 10, 100, '%', (v) => { dk().opacity = v / 100; overlays.forEach((o2) => { ovCfg(o2.id, o2).opacity = v / 100; }); ovApplyAll(); ovSave(); applyDockOpacity(); dock.querySelectorAll('.chip').forEach((ch) => ch.style.setProperty('--op', v + '%')); o.v.classList.toggle('hot', v !== 100); reset.classList.toggle('hot', dirty()); });
    o.w.prepend('Opacity'); o.v.classList.toggle('hot', allOp() !== 1);
    const hv = el('div', 'r dk', 'Hover'); const hseg = el('div', 'seg');
    [[true, 'Full opacity'], [false, 'Stays dim']].forEach(([v, l]) => {
      const bt = el('button', v === ovSettings.hoverFull ? 'on' : '', l);
      bt.onclick = () => { ovSettings.hoverFull = v; ovApplyAll(); ovSave(); renderHub(); };
      hseg.append(bt);
    });
    hv.append(hseg);
    const lo = el('div', 'r dk', 'Layout'); const lseg = el('div', 'seg');
    const orient = dk().orient || 'auto';
    [['horizontal', 'Horizontal'], ['vertical', 'Vertical'], ['auto', 'Auto']].forEach(([v, l]) => {
      const bt = el('button', v === orient ? 'on' : '', l); bt.title = v === 'auto' ? 'Follows the dock edge: bottom → horizontal, sides → vertical' : '';
      bt.onclick = () => { dk().orient = v === 'auto' ? null : v; ovSave(); renderHub(); };
      lseg.append(bt);
    });
    lo.append(lseg);
    const d = el('div', 'r dk', 'Dock'); const seg = el('div', 'seg');
    [['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right']].forEach(([v, l]) => {
      const bt = el('button', v === dk().edge ? 'on' : '', l);
      bt.onclick = () => { dk().edge = v; dk().pos = null; ovSave(); renderHub(); };
      seg.append(bt);
    });
    d.append(seg);
    const tr = el('div', 'r dk', 'Colour'); const tints = el('div', 'tints');
    const pick = document.createElement('input'); pick.type = 'color'; pick.value = look.tint; pick.title = 'Pick any colour';
    const hex = document.createElement('input'); hex.type = 'text'; hex.value = look.tint; hex.maxLength = 7; hex.spellcheck = false; hex.className = 'hex';
    const setTint = (h) => { if (!hexRgb(h)) return; look.tint = h.toLowerCase(); pick.value = look.tint; hex.value = look.tint; applyTint(); reLook(); reset.classList.toggle('hot', dirty()); };
    pick.oninput = () => setTint(pick.value); hex.onchange = () => setTint(hex.value.startsWith('#') ? hex.value : '#' + hex.value);
    [pick, hex].forEach((i) => i.addEventListener('pointerdown', (e) => e.stopPropagation()));
    const quick = el('div', 'quick');
    ['#10141a', '#0b162c', '#1e1024', '#0c1c16', '#f6f8fa'].forEach((h) => { const bt = el('button', h === look.tint ? 'on' : ''); bt.style.background = h; bt.title = h; bt.onclick = () => { setTint(h); renderFly(); }; quick.append(bt); });
    tints.append(pick, hex, quick); tr.append(tints);
    dockFly.append(t, s.w, b.w, o.w, hv, lo, d, tr, el('div', 'hint', '<kbd>H</kbd> hide all · <kbd>1–9</kbd> cycle chip · ⌥click = 100%'));
    placeFly();
  }

  // Collapse/expand keeps the ◐ handle where it is on screen. The dock is centred
  // by CSS until it has been dragged (transform: translateX(-50%)), so without this
  // the 36px collapsed button re-centres and jumps away from the handle the user
  // just clicked. Measure the handle, apply the width change, then set an explicit
  // pos that puts the handle back on the same pixel.
  const DOCK_ANIM = 260;
  let dockAnimT = 0;
  const noMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion:reduce)').matches;
  const setMini = (v) => {
    const h = dock.querySelector('.h');
    const before = h && h.getBoundingClientRect();
    const from = dock.getBoundingClientRect();
    dk().mini = v;
    placeDock();
    if (h && before) {
      // Pin the handle's CENTRE, not its corner: the ◐ grows 30→36px on collapse, so
      // corner-pinning would slide the glyph 3px while the user watches it.
      const after = h.getBoundingClientRect(), d = dock.getBoundingClientRect();
      const mid = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      const b0 = mid(before), a0 = mid(after);
      dk().pos = { x: d.left + (b0.x - a0.x), y: d.top + (b0.y - a0.y) };
      placeDock();
    }
    // The handle is pinned, so animating the shell from its old size to its new one
    // reads as the strip folding into the button (and unfurling back out of it).
    if (!noMotion()) {
      const to = dock.getBoundingClientRect();
      dock.style.width = from.width + 'px'; dock.style.height = from.height + 'px';
      void dock.offsetWidth; // flush the start frame so the transition has somewhere to come from
      dock.classList.add('anim');
      dock.style.width = to.width + 'px'; dock.style.height = to.height + 'px';
      clearTimeout(dockAnimT);
      dockAnimT = setTimeout(() => { dock.classList.remove('anim'); dock.style.width = ''; dock.style.height = ''; }, DOCK_ANIM + 40);
    }
    ovSave();
  };

  // handle: drag the whole dock; drop position decides the edge; a plain click collapses
  // One decision per press (a separate `click` listener used to re-collapse the dock
  // right after the press expanded it): collapsed → any press expands; expanded → a
  // press that started on the ◐ handle collapses; presses on chips/buttons do nothing here.
  let dockDownTarget = null;
  dock.addEventListener('pointerdown', (e) => { dockDownTarget = e.target; }, true);
  dragOrClick(dock, dock, (x, y) => {
    // While dragging only the position moves. Snapping the edge live re-orients the
    // dock (Auto: row ↔ column), which changes its size, which changes the snap —
    // a flicker loop near the screen sides. The edge settles on drop instead.
    dock.classList.add('ghost'); dk().pos = { x, y }; placeDock();
  }, () => {
    if (dk().mini) { setMini(false); return; }
    if (dockDownTarget instanceof Element && dockDownTarget.closest('.h')) { flyOpen = false; setMini(true); renderHub(); }
  });
  window.addEventListener('pointerup', (e) => {
    if (!dock.classList.contains('ghost')) return;
    dock.classList.remove('ghost');
    if (dk().pos) {
      dk().edge = snapEdge(e.clientX);
      placeDock();                                   // may re-orient (Auto) …
      const c = clampTo(dock, dk().pos.x, dk().pos.y); // … so re-clamp the new box to the viewport
      dk().pos = c; placeDock();
    }
    ovSave();
  });
  document.addEventListener('pointerdown', (e) => {
    const t = evTarget(e);
    if (flyOpen && t instanceof Element && !t.closest('.dr-dock,.dr-dock-fly')) { flyOpen = false; renderHub(); }
    if (chatMenuClose && t instanceof Element && !t.closest('.dr-chat-sel,.dr-chat-mw')) chatMenuClose();
  }, true);
  window.addEventListener('resize', () => { placeDock(); placePanel(); snPlace(); });
  dockReady = true; renderHub();

  // ── chat drawer (pinpoint only): talk to the headless worker that owns a batch ──
  // One conversation per worker batch, streamed from GET /api/chat/:id/events (the
  // server replays the transcript, then follows the worker's stdout). The drawer takes
  // precedence over the floating panel: while it is open the panel is hidden (pApply),
  // the progress stack moves left of it (snPlace); R and the pins keep working.
  const CHATKEY = BRAND.key + ':chat';
  let chatUi = { cur: null, w: 420 };
  try { Object.assign(chatUi, JSON.parse(localStorage.getItem(CHATKEY) || '{}')); } catch (e) {}
  chatW = Math.max(340, Math.min(720, Number(chatUi.w) || 420));
  const chatSave = () => { try { localStorage.setItem(CHATKEY, JSON.stringify({ cur: chatUi.cur, w: chatW, taH: chatUi.taH, hintOpen: chatUi.hintOpen, stage: chatUi.stage, names: chatUi.names, side: chatUi.side })); } catch (e) {} };
  // Registered overlay like the panel and the progress stack: the dock's Look (size, blur,
  // tint via the --dr-* tokens), per-overlay opacity, hover-full and the chip's Open/Hidden
  // all apply here. Chip Hidden == drawer closed, so C / × / Esc and the chip stay in sync.
  let chatHover = false, chatOpacity = 1, chatHoverOpacity = 1, chatBlur = 22;
  // Which edge the drawer hugs (header toggle, remembered). Closed, it parks just past that edge.
  const chatSide = () => (chatUi.side === 'left' ? 'left' : 'right');
  const chatClosedTx = (sc) => (chatSide() === 'left' ? 'translateX(calc(-100% - 30px)) ' : 'translateX(calc(100% + 30px)) ') + sc;
  let chatMoving = false; // mid side-switch: keep it parked off-screen until it re-enters from the other edge
  let chatHoldT = null; // after a side switch the drawer keeps its hovered (full) look for ~1.5s, so it is easy to find on the new edge
  const chatApply = () => {
    if (!chatEl) return;
    chatEl.style.opacity = chatHover || chatLb || chatHoldT ? chatHoverOpacity : chatOpacity; // an open lightbox keeps the hovered look: the pointer is on the lightbox, not the drawer
    chatEl.style.backdropFilter = chatEl.style.webkitBackdropFilter = `blur(${chatBlur}px) saturate(150%)`;
    const sc = chatScale === 1 ? '' : `scale(${chatScale})`;
    chatEl.classList.toggle('left', chatSide() === 'left');
    chatEl.style.transform = chatOpen && !chatMoving ? sc || 'none' : chatClosedTx(sc); // 'none' beats the stylesheet's closed-state translate at size 1
    chatEl.style.height = chatScale === 1 ? '' : (100 / chatScale) + 'vh';
    chatEl.style.width = chatW + 'px';
    snPlace();
  };
  const chatSyncCfg = (hidden) => { const c = ovCfg('chat'); if (c.hidden !== hidden) { c.hidden = hidden; ovSave(); renderHub(); } };
  const chatCss = `
  .dr-chat{position:fixed;top:0;right:0;height:100vh;width:420px;box-sizing:border-box;z-index:2147483597;display:flex;flex-direction:column;background:rgba(var(--dr-g),.85);-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);border-left:1px solid rgba(var(--dr-w),.1);box-shadow:-24px 0 70px rgba(0,0,0,.45);color:var(--dr-fg);font:13px/1.45 system-ui,-apple-system,sans-serif;transform:translateX(calc(100% + 30px));transform-origin:top right;transition:transform .22s cubic-bezier(.22,.61,.36,1),opacity .15s;pointer-events:none}
  .dr-chat.on{pointer-events:auto}
  .dr-chat.left{right:auto;left:0;border-left:0;border-right:1px solid rgba(var(--dr-w),.1);box-shadow:24px 0 70px rgba(0,0,0,.45);transform:translateX(calc(-100% - 30px));transform-origin:top left}
  .dr-chat.left .dr-chat-rz{left:auto;right:-3px}
  @media (prefers-reduced-motion:reduce){.dr-chat{transition:none}}
  .dr-chat-rz{position:absolute;left:-3px;top:0;bottom:0;width:7px;cursor:ew-resize}
  .dr-chat-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 12px 12px 16px;border-bottom:1px solid rgba(var(--dr-w),.07);user-select:none}
  .dr-chat-hd b{font:600 11px/1 ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--dr-fg);display:flex;align-items:center;gap:8px}
  .dr-chat-hd b .sub{color:var(--dr-fg3b);font-weight:500}
  .dr-chat-updw{position:relative;z-index:2;height:0;display:flex;justify-content:center;pointer-events:none}
  .dr-chat-upd{pointer-events:auto;position:absolute;top:12px;display:inline-flex;align-items:center;gap:2px;max-width:calc(100% - 24px);box-sizing:border-box;padding:3px 4px 3px 12px;border-radius:999px;border:1px solid rgba(255,180,87,.55);background:rgba(var(--dr-g),.97);color:var(--dr-fg);box-shadow:0 8px 24px rgba(0,0,0,.45);white-space:nowrap}
  .dr-chat-upd:hover{border-color:rgba(255,180,87,.9)}
  .dr-chat-updgo{display:inline-flex;align-items:center;gap:8px;min-width:0;margin:0;padding:3px 8px 5px 0;border:0;background:transparent;color:inherit;font:13px/1.4 system-ui,sans-serif;cursor:pointer}
  .dr-chat-updgo i{font-style:normal;font-weight:700;color:#ffb457}
  .dr-chat-updgo span{min-width:0;overflow:hidden;text-overflow:ellipsis}
  .dr-chat-updx{flex:none;width:20px;height:20px;display:grid;place-items:center;padding:0;border:1px solid rgba(var(--dr-w),.14);background:rgba(var(--dr-w),.06);border-radius:999px;color:var(--dr-fg3b);font:700 11px/1 ui-monospace,Menlo,monospace;cursor:pointer}
  .dr-chat-updx:hover{background:rgba(var(--dr-w),.14);color:var(--dr-fg)}
  .dr-chat-hd .r{display:flex;align-items:center;gap:6px}
  .dr-chat-bar{display:flex;gap:6px;align-items:center;padding:8px 12px;border-bottom:1px solid rgba(var(--dr-w),.07)}
  .dr-chat-sel{flex:1;min-width:0;position:relative}
  .dr-chat-sel .tg{width:100%;display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;border:1px solid rgba(var(--dr-w),.12);background:rgba(var(--dr-w),.05);color:var(--dr-fg);font:12px/1.4 ui-monospace,Menlo,monospace;cursor:pointer;text-align:left}
  .dr-chat-sel .tg:hover,.dr-chat-sel.open .tg{background:rgba(var(--dr-w),.09)}
  .dr-chat-sel .lb{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  /* Every row is its own grid, so auto columns size per row and never line up across rows: the state
     and the countdown get fixed widths instead. 50px fits STARTING, the longest state. */
  .dr-chat-sel .st{width:50px;flex:none;font:600 9px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3b);text-align:right}
  .dr-chat-sel .st.working,.dr-chat-sel .st.starting{color:#ffb457}.dr-chat-sel .st.idle{color:#39d98a}.dr-chat-sel .st.error{color:#ff8a8e}
  .dr-chat-sel .cd{width:30px;flex:none;text-align:right;font:600 9px/1 ui-monospace,Menlo,monospace;letter-spacing:.06em;color:var(--dr-fg3)}
  .dr-chat-sel .tg .cd:empty{width:0} /* the trigger is a single row: nothing to align, so no dead gap */
  .dr-chat-sel .chev{flex:none;display:inline-block;width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(-2px) rotate(45deg);color:var(--dr-fg3);transition:transform .22s cubic-bezier(.22,.61,.36,1)}
  .dr-chat-sel.open .chev{transform:translateY(1px) rotate(225deg)}
  .dr-chat-sel .menu{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:2;max-height:280px;overflow-y:auto;background:rgba(var(--dr-g),.97);border:1px solid rgba(var(--dr-w),.12);border-radius:10px;box-shadow:0 12px 30px rgba(0,0,0,.4);padding:4px;scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-chat-sel .it{display:grid;grid-template-columns:12px 1fr auto auto auto auto;gap:8px;align-items:center;padding:6px 8px;border-radius:6px;cursor:pointer;color:var(--dr-fg);font:12px/1.4 ui-monospace,Menlo,monospace}
  .dr-chat-sel .it:hover{background:rgba(var(--dr-w),.08)}.dr-chat-sel .it.new{color:var(--dr-fg3b)}.dr-chat-sel .it.dis{opacity:.6;cursor:default}
  .dr-chat-sel .it .ck{color:#39d98a;font-size:11px;text-align:center}
  .dr-chat-sel .it .rn,.dr-chat-sel .it .cl{width:20px;height:20px;display:grid;place-items:center;border:0;border-radius:5px;background:transparent;color:var(--dr-fg3b);font-size:12px;line-height:1;padding:0;cursor:pointer;opacity:0}
  .dr-chat-sel .it:hover .rn,.dr-chat-sel .it .rn:focus-visible,.dr-chat-sel .it:hover .cl,.dr-chat-sel .it .cl:focus-visible,.dr-chat-sel .it .cl.arm{opacity:1}.dr-chat-sel .it .rn:hover,.dr-chat-sel .it .cl:hover{background:rgba(var(--dr-w),.1);color:var(--dr-fg)}
  .dr-chat-sel .it .cl{font-size:14px}.dr-chat-sel .it .cl.arm,.dr-chat-sel .it .cl.arm:hover{width:auto;padding:0 6px;color:#ff8a8e;font:600 9px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase}
  .dr-chat-sel .rn-in{width:100%;box-sizing:border-box;margin:0;padding:1px 6px;border-radius:5px;border:1px solid rgba(var(--dr-w),.22);background:rgba(0,0,0,.28);color:var(--dr-fg);font:inherit;outline:0}
  @media (prefers-reduced-motion:reduce){.dr-chat-sel .chev{transition:none}}
  .dr-chat-stop{flex:none;width:28px;height:28px;display:grid;place-items:center;border:1px solid rgba(255,90,95,.35);background:rgba(255,90,95,.1);border-radius:999px;padding:0;cursor:pointer}
  .dr-chat-stop::before{content:'';width:9px;height:9px;border-radius:2px;background:#ff8a8e}
  .dr-chat-stop:hover{background:rgba(255,90,95,.22)}
  /* Clicked: the square turns into a ring that spins until the worker has exited. It stays clickable — a second click kills it outright. */
  .dr-chat-stop.stopping{background:rgba(255,90,95,.2);border-color:rgba(255,90,95,.6);box-shadow:inset 0 1px 3px rgba(0,0,0,.35);cursor:progress}
  .dr-chat-stop.stopping::before{width:10px;height:10px;border-radius:50%;background:transparent;border:2px solid rgba(255,138,142,.35);border-top-color:#ff8a8e;animation:dr-stop-spin .8s linear infinite}
  @keyframes dr-stop-spin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){.dr-chat-stop.stopping::before{animation:none;border-color:#ff8a8e;border-top-color:transparent}}
  .dr-chat-mw{flex:none;position:relative}
  .dr-chat-lt,.dr-chat-rt{display:flex;align-items:center;gap:6px;min-width:0}
  .dr-chat-rt .dr-chat-send{margin-left:5px}
  .dr-chat-mw .tg{height:21px;padding:0 7px;display:flex;align-items:center;gap:5px;border:1px solid rgba(var(--dr-w),.12);background:transparent;border-radius:999px;cursor:pointer;color:var(--dr-fg3);font:700 9px/1 ui-monospace,Menlo,monospace;letter-spacing:.05em;text-transform:uppercase;white-space:nowrap}
  .dr-chat-mw .tg:hover,.dr-chat-mw.open .tg{background:rgba(var(--dr-w),.12);color:var(--dr-fg)}
  .dr-chat-mw.set .tg{color:var(--dr-fg2);border-color:rgba(var(--dr-w),.2)}
  .dr-chat-mw .chev{flex:none;display:inline-block;width:4px;height:4px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(1px) rotate(225deg);color:var(--dr-fg3);transition:transform .22s cubic-bezier(.22,.61,.36,1)}
  .dr-chat-mw.open .chev{transform:translateY(-2px) rotate(45deg)}
  .dr-chat-mw .menu{position:absolute;left:0;top:auto;bottom:calc(100% + 6px);z-index:3;min-width:210px;background:rgba(var(--dr-g),.97);border:1px solid rgba(var(--dr-w),.12);border-radius:10px;box-shadow:0 12px 30px rgba(0,0,0,.4);padding:4px}
  .dr-chat-mw .it{display:grid;grid-template-columns:12px 1fr;gap:8px;align-items:baseline;padding:6px 8px;border-radius:6px;cursor:pointer;color:var(--dr-fg);font:12px/1.4 ui-monospace,Menlo,monospace}
  .dr-chat-mw .it:hover{background:rgba(var(--dr-w),.08)}
  .dr-chat-mw .it .ck{color:#39d98a;font-size:11px;text-align:center}
  .dr-chat-mw .it .d{grid-column:2;color:var(--dr-fg3b);font-size:10px}
  @media (prefers-reduced-motion:reduce){.dr-chat-mw .chev{transition:none}}
  .dr-chat-term{flex:none;width:28px;height:28px;padding:0;display:grid;place-items:center;border:1px solid rgba(var(--dr-w),.14);background:rgba(var(--dr-w),.06);border-radius:999px;cursor:pointer;color:var(--dr-fg3);font:700 10px/1 ui-monospace,Menlo,monospace;letter-spacing:.04em}
  .dr-chat-term:hover{background:rgba(var(--dr-w),.12);color:var(--dr-fg)}.dr-chat-term:disabled{opacity:.5;cursor:default}
  .dr-chat-ls{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px 14px 10px;display:flex;flex-direction:column;gap:2px;background:rgba(0,0,0,.16);font:12px/1.55 ui-monospace,Menlo,SFMono-Regular,monospace;scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-chat-ls::-webkit-scrollbar{width:8px}.dr-chat-ls::-webkit-scrollbar-thumb{background:rgba(var(--dr-w),.18);border-radius:4px}
  .dr-chat .m{flex:none;position:relative;align-self:stretch;max-width:100%;padding:2px 0 2px 18px;word-break:break-word;white-space:normal;font-size:12px}
  .dr-chat .m::before{position:absolute;left:0;top:2px;color:var(--dr-fg3);font:inherit}
  .dr-chat .m[data-at]:hover::after{content:attr(data-at);position:absolute;right:4px;top:2px;padding:1px 5px;border-radius:4px;background:rgba(var(--dr-g),.92);color:var(--dr-fg3);font:10px/1.4 ui-monospace,Menlo,monospace;pointer-events:none}
  .dr-chat .m.user[data-at]:hover::after{right:8px;top:6px}
  .dr-chat .m.user{margin:10px 0 6px;padding:6px 10px 6px 26px;border-radius:4px;background:rgba(var(--dr-w),.07);color:var(--dr-fg)}
  .dr-chat .m.user::before{content:'>';left:10px;top:6px}
  .dr-chat .m.ai{margin:6px 0;color:var(--dr-fg)}
  .dr-chat .m.ai::before{content:'⏺';color:var(--dr-fg2)}
  .dr-chat .m pre{margin:6px 0;padding:8px;border-radius:8px;background:rgba(0,0,0,.35);font:11px/1.45 ui-monospace,Menlo,monospace;overflow:hidden;max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere}
  .dr-chat .m code{font:11px ui-monospace,Menlo,monospace;background:rgba(var(--dr-w),.1);padding:1px 4px;border-radius:4px}
  .dr-chat .m code.pth{cursor:pointer;text-decoration:underline dotted transparent;text-underline-offset:2px;transition:text-decoration-color .15s}.dr-chat .m code.pth:hover,.dr-chat .m code.pth:focus-visible{text-decoration-color:currentColor;color:var(--dr-fg)}.dr-chat .m code.pth.miss{color:#ff8a8a;text-decoration-color:currentColor}
  .dr-chat .m a.lk{color:#7cc0ea;text-decoration:underline;text-decoration-color:rgba(124,192,234,.45);text-underline-offset:2px;overflow-wrap:anywhere}.dr-chat .m a.lk:hover{text-decoration-color:currentColor}
  .dr-chat .m .qa{margin:8px 0 2px;padding:10px;border-radius:10px;background:rgba(var(--dr-w),.05);border:1px solid rgba(var(--dr-w),.1)}
  .dr-chat .m .qnav{display:flex;align-items:center;margin-bottom:8px;font:600 9.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3b)}
  .dr-chat .m .qstep{display:none}.dr-chat .m .qstep.on,.dr-chat .m .qa.answered .qstep{display:block}
  .dr-chat .m .qa.answered .qstep+.qstep{margin-top:10px;padding-top:10px;border-top:1px solid rgba(var(--dr-w),.08)}
  .dr-chat .m .qq{font-weight:600;color:var(--dr-fg);margin-bottom:8px}
  .dr-chat .m .qhint{margin-left:8px;font:600 9.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3b)}
  .dr-chat .m .qo{display:flex;flex-direction:column;gap:6px}
  .dr-chat .m .qb{text-align:left;cursor:pointer;border:1px solid rgba(var(--dr-w),.14);background:rgba(var(--dr-w),.06);color:var(--dr-fg);font:12px/1.4 ui-monospace,Menlo,SFMono-Regular,monospace;border-radius:8px;padding:7px 10px;transition:background .12s,border-color .12s}
  .dr-chat .m .qb:hover,.dr-chat .m .qb:focus-visible{background:rgba(var(--dr-w),.12);border-color:rgba(var(--dr-w),.26);outline:none}
  .dr-chat .m .qb.on{border-color:#39d98a;background:rgba(57,217,138,.14)}
  .dr-chat .m .qa.answered .qb{opacity:.45;cursor:default}.dr-chat .m .qa.answered .qb.on{opacity:1}
  .dr-chat .m .qb.rec{border-color:rgba(var(--dr-w),.26)}
  .dr-chat .m .qb .qrec{float:right;margin:1px 0 2px 10px;font:600 9.5px/1.35 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3b)}
  .dr-chat .m .qb.on .qrec{color:#39d98a}
  /* A recap closes a stretch of work, so it gets a frame in the drawer's own CLI voice: a box drawn in
     dashes with the label notched into its top edge, the way a legend sits in a fieldset. A real legend
     works by painting the page colour over a gap in the border, which is impossible here — the drawer is
     translucent over a blurred backdrop with nothing opaque behind it. So the top edge is drawn by the
     label row itself (a short dash run, the word, then a run to the corner) and the box carries only its
     left, right and bottom edges. Those are painted with repeating gradients rather than a dashed border,
     because border-style:dashed leaves the dash length to the browser and at 1px it picks one too fine to
     read; the gradients make dash and gap exact numbers. */
  .dr-chat .m .rc{--rc-d:4px;--rc-g:3px;--rc-c:rgba(var(--dr-w),.32);
    --rc-dash-h:repeating-linear-gradient(90deg,var(--rc-c) 0 var(--rc-d),transparent var(--rc-d) calc(var(--rc-d) + var(--rc-g)));
    --rc-dash-v:repeating-linear-gradient(180deg,var(--rc-c) 0 var(--rc-d),transparent var(--rc-d) calc(var(--rc-d) + var(--rc-g)));
    margin:12px 0 3px;padding:0 8px 8px;color:var(--dr-fg2);font:8.5px/1.45 ui-monospace,Menlo,SFMono-Regular,monospace;
    background-image:var(--rc-dash-h),var(--rc-dash-v),var(--rc-dash-v);background-size:100% 1px,1px 100%,1px 100%;
    background-position:left bottom,left top,right top;background-repeat:repeat-x,repeat-y,repeat-y}
  .dr-chat .m .rc .rl{position:relative;top:-5px;display:flex;align-items:center;gap:6px;margin:0 -8px 0;font:600 9.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.11em;text-transform:uppercase;color:var(--dr-fg3b)}
  .dr-chat .m .rc .rl::before{content:'';flex:none;width:12px;height:1px;background-image:var(--rc-dash-h)}
  .dr-chat .m .rc .rl::after{content:'';flex:1;height:1px;background-image:var(--rc-dash-h)}
  .dr-chat .m .rc.old,.dr-chat .m.rc-only{display:none} /* a superseded recap, and a message that was nothing else */
  .dr-chat .m.ai.rc-solo{padding-left:0}.dr-chat .m.ai.rc-solo::before{content:none} /* an assistant message that is nothing but a recap: the frame marks it, so no bullet and no gutter. Scoped to .ai so a reviewer who types a literal "recap:" line keeps their '>' and bubble padding. */
  .dr-chat .m .qf{display:flex;gap:6px;margin-top:6px}
  .dr-chat .m .qi{flex:1;min-width:0;box-sizing:border-box;background:rgba(var(--dr-w),.05);border:1px solid rgba(var(--dr-w),.14);border-radius:8px;color:var(--dr-fg);font:12px/1.4 ui-monospace,Menlo,SFMono-Regular,monospace;padding:7px 10px;outline:none;cursor:text}
  .dr-chat .m .qi::placeholder{color:var(--dr-fg3b)}.dr-chat .m .qi:focus{border-color:rgba(var(--dr-w),.3)}
  .dr-chat .m .qact{display:flex;align-items:center;gap:6px;margin-top:10px}.dr-chat .m .qact .sp{flex:1}
  .dr-chat .m .qact button{cursor:pointer;border:1px solid rgba(var(--dr-w),.14);background:rgba(var(--dr-w),.06);color:var(--dr-fg);font:600 11px/1 ui-monospace,Menlo,SFMono-Regular,monospace;letter-spacing:.04em;border-radius:8px;padding:8px 12px;transition:background .12s,border-color .12s}
  .dr-chat .m .qact button:hover{background:rgba(var(--dr-w),.12);border-color:rgba(var(--dr-w),.26)}
  .dr-chat .m .qact .qsub{background:#39d98a;border-color:#39d98a;color:#0c1116}.dr-chat .m .qact .qsub:hover{background:#4fe39a;border-color:#4fe39a}
  .dr-chat .m .qa.answered .qact,.dr-chat .m .qa.answered .qnav{display:none}
  .dr-chat .m .qa.answered .qf{opacity:.45;pointer-events:none}.dr-chat .m .qa.answered .qf.on{opacity:1}.dr-chat .m .qa.answered .qf.on .qi{border-color:#39d98a;background:rgba(57,217,138,.14)}
  .dr-chat .m .cb{position:relative;display:block;width:auto;height:auto;border:0;border-radius:0;background:none;place-items:normal;cursor:auto;flex:0 1 auto}.dr-chat .m .cb pre{padding-right:58px}
  .dr-chat .m .cp{position:absolute;top:6px;right:6px;cursor:pointer;border:1px solid rgba(var(--dr-w),.14);background:rgba(var(--dr-g),.92);color:var(--dr-fg3);font:600 9px/1 ui-monospace,Menlo,monospace;letter-spacing:.06em;text-transform:uppercase;border-radius:6px;padding:4px 6px;opacity:.55;transition:opacity .12s,color .12s}
  .dr-chat .m .cb:hover .cp,.dr-chat .m .cp:focus-visible{opacity:1}.dr-chat .m .cp.on{opacity:1;color:var(--dr-fg)}
  .dr-chat .m table{border-collapse:collapse;margin:6px 0;font-size:11px;display:block;max-width:100%;overflow-x:auto} /* block + overflow-x: a genuinely wide table scrolls inside the panel instead of pushing it wider */
  .dr-chat .m th,.dr-chat .m td{border:1px solid rgba(var(--dr-w),.12);padding:3px 8px;text-align:left;vertical-align:top;font-weight:400;word-break:normal;overflow-wrap:normal} /* the .m word-break:break-word is overflow-wrap:anywhere, which zeroes a cell's min-content and lets auto layout crush short columns to ~4 chars; cells keep words whole, only code breaks */
  .dr-chat .m td code,.dr-chat .m th code{overflow-wrap:anywhere}
  .dr-chat .m th{color:var(--dr-fg2);font-weight:600;background:rgba(var(--dr-w),.05)}
  .dr-chat .m.tool{padding:1px 0 1px 18px;font-size:11px;line-height:1.5;color:var(--dr-fg3b);word-break:break-all}
  .dr-chat .m.tool::before{content:'⏺';top:1px;color:#39d98a}
  .dr-chat .m.tool.failed::before{color:#ff8a8e}
  .dr-chat .m.tool .tn{color:var(--dr-fg);font-weight:600}
  .dr-chat .m.tool.err{padding-left:34px;color:#ff8a8e}
  .dr-chat .m.tool.err::before{content:'⎿';left:18px;color:#ff8a8e}
  .dr-chat .m.status{font-size:11px;color:var(--dr-fg3b)}
  .dr-chat .m.status.err{color:#ff8a8e}
  .dr-chat .m.status.qd{margin:-2px 0 4px;color:#39d98a;font:600 9.5px/1.4 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;opacity:.8} /* a card answer: the card above holds the picks */
  .dr-chat .m.status.handoff{display:grid;grid-template-columns:auto 1fr;column-gap:10px;align-items:start;margin:6px 0 6px 18px;padding:9px 12px 10px 10px;border-radius:10px;background:rgba(var(--dr-w),.05);border:1px solid rgba(var(--dr-w),.1)}
  .dr-chat .m.status.handoff .hi{grid-row:1/3;width:26px;height:26px;display:grid;place-items:center;border-radius:7px;background:rgba(var(--dr-w),.08);color:var(--dr-fg);font:700 11px/1 ui-monospace,Menlo,monospace}
  .dr-chat .m.status.handoff b{color:var(--dr-fg);font-weight:600;font-size:12px;line-height:1.3}
  .dr-chat .m.status.handoff .sub{display:block;margin-top:3px;color:var(--dr-fg3b);line-height:1.5}
  .dr-chat .m.result{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--dr-fg3);margin-bottom:6px}
  .dr-chat .m.result.err{color:#ff8a8e;text-transform:none}
  .dr-chat .m kbd{font:10px ui-monospace,Menlo,monospace;background:rgba(var(--dr-w),.08);border:1px solid rgba(var(--dr-w),.14);border-radius:4px;padding:1px 5px}
  .dr-chat-st{padding:8px 16px 4px;font:10px ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3b);min-height:14px}
  .dr-chat-st.working,.dr-chat-st.starting{color:#ffb457}.dr-chat-st.stopping{color:#ff8a8e}.dr-chat-st.idle{color:#39d98a}.dr-chat-st.error,.dr-chat-st.disconnected{color:#ff8a8e}
  .dr-chat-in{position:relative;padding:10px 12px 6px;border-top:1px solid rgba(var(--dr-w),.07)}
  .dr-chat-slash{position:absolute;left:12px;right:12px;bottom:calc(100% + 4px);z-index:1;max-height:280px;overflow-y:auto;background:rgba(var(--dr-g),.97);border:1px solid rgba(var(--dr-w),.12);border-radius:10px;box-shadow:0 12px 30px rgba(0,0,0,.4);padding:4px;scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-chat-slash .it{display:grid;grid-template-columns:auto 1fr auto;gap:8px;align-items:baseline;padding:6px 8px;border-radius:6px;cursor:pointer}
  .dr-chat-slash .it.on{background:rgba(var(--dr-w),.08)}
  .dr-chat-slash .it b{color:var(--dr-fg);font:600 12px/1.4 ui-monospace,Menlo,monospace;white-space:nowrap}
  .dr-chat-slash .it .d{color:var(--dr-fg3b);font:11px/1.4 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dr-chat-slash .it .k{font:9px/1.4 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3);font-style:normal}
  .dr-chat-slash .e{padding:6px 8px;color:var(--dr-fg3b);font:11px/1.4 system-ui,sans-serif}
  .dr-chat-grip{position:absolute;left:0;right:0;top:-6px;height:12px;cursor:ns-resize;display:flex;align-items:center;justify-content:center;touch-action:none}
  .dr-chat-grip::before{content:'';width:36px;height:3px;border-radius:2px;background:rgba(var(--dr-w),.16);transition:background .15s}
  .dr-chat-grip:hover::before,.dr-chat-grip.on::before{background:rgba(var(--dr-w),.4)}
  .dr-chat-box{display:flex;flex-direction:column;background:rgba(var(--dr-w),.05);border:1px solid rgba(var(--dr-w),.12);border-radius:12px}
  .dr-chat-box:focus-within{border-color:rgba(var(--dr-w),.3)}
  .dr-chat-tools{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 6px 7px}
  .dr-chat-ta{display:block;width:100%;box-sizing:border-box;resize:none;min-height:44px;max-height:50vh;height:72px;overflow-y:auto;background:transparent;border:0;border-radius:12px 12px 0 0;color:var(--dr-fg);padding:9px 11px 4px;font:13px/1.4 system-ui,sans-serif;cursor:text;scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-chat-ta::-webkit-scrollbar{width:8px}.dr-chat-ta::-webkit-scrollbar-track{background:transparent}.dr-chat-ta::-webkit-scrollbar-thumb{background:rgba(var(--dr-w),.18);border-radius:4px}
  .dr-chat-hint{position:relative;padding:2px 14px 18px;font-size:11px;color:var(--dr-fg3b);line-height:1.6}
  .dr-chat-ver{position:absolute;right:14px;top:7px;margin:0;padding:0;border:0;background:transparent;font:600 10px/1 ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--dr-fg3b);user-select:none;cursor:pointer} /* the version at the drawer's foot, on the shortcuts row so it costs no height; a click checks for updates */
  .dr-chat-ver:hover,.dr-chat-ver:focus-visible{color:var(--dr-fg)}.dr-chat-ver:focus-visible{outline:1px solid rgba(var(--dr-w),.3);outline-offset:3px;border-radius:3px}
  .dr-chat-tg{display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;padding:2px 0;margin:0;color:var(--dr-fg3);font:600 10px/1 ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;cursor:pointer}
  .dr-chat-tg:hover{color:var(--dr-fg2)}
  .dr-chat-tg .chev{display:inline-block;width:5px;height:5px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(-2px) rotate(45deg);transition:transform .22s cubic-bezier(.22,.61,.36,1)}
  .dr-chat .off>.dr-chat-tg .chev{transform:translateY(0) rotate(-45deg)}
  .dr-chat-fold{display:grid;grid-template-rows:1fr;opacity:1;transition:grid-template-rows .22s cubic-bezier(.22,.61,.36,1),opacity .18s ease}
  .dr-chat-fold>div{overflow:hidden;min-height:0}
  .dr-chat .off>.dr-chat-fold{grid-template-rows:0fr;opacity:0}
  @media (prefers-reduced-motion:reduce){.dr-chat-fold,.dr-chat-tg .chev{transition:none}}
  .dr-chat-stage{flex:none;padding:8px 16px 16px}
  .dr-chat-stage .dr-chat-tg{color:var(--dr-fg3b)}
  .dr-chat-hint kbd{font:10px ui-monospace,Menlo,monospace;background:rgba(var(--dr-w),.08);border:1px solid rgba(var(--dr-w),.14);border-radius:4px;padding:1px 5px}
  .dr-chat-ta::placeholder{color:var(--dr-fg3b)}.dr-chat-ta:focus{outline:none}
  .dr-chat-send{flex:none;width:28px;height:28px;display:grid;place-items:center;border:0;border-radius:999px;background:#39d98a;color:#0c1116;cursor:pointer;padding:0}
  .dr-chat-send:hover{filter:brightness(1.08)}
  .dr-chat-send:disabled{opacity:.4;cursor:not-allowed;filter:none}
  .dr-chat-send svg,.dr-chat-clip svg{width:15px;height:15px;display:block}
  .dr-chat-btn{font-size:13px}
  .dr-chat-att{flex:none;display:flex;gap:6px;flex-wrap:wrap;padding:10px 0 0}
  .dr-chat-att .a{position:relative;width:56px;height:56px;border-radius:8px;overflow:hidden;border:1px solid rgba(var(--dr-w),.15);background:rgba(0,0,0,.2)}
  /* Not an image: nothing to preview, so the tile is the extension (or a file glyph) over the name, the same square as a thumbnail. */
  .dr-chat-att .a.doc{box-sizing:border-box;padding:6px;display:flex;flex-direction:column;justify-content:space-between;background:rgba(var(--dr-w),.06)}
  .dr-chat .ft-x{font:700 9.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.06em;text-transform:uppercase;color:var(--dr-fg)}.dr-chat .ft-x svg{display:block}
  .dr-chat .ft-n{font:9px/1.25 ui-monospace,Menlo,monospace;color:var(--dr-fg3);word-break:break-all;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
  .dr-chat-att img{width:100%;height:100%;object-fit:cover;display:block}
  .dr-chat-att .x{position:absolute;top:2px;right:2px;width:18px;height:18px;border:0;border-radius:99px;background:rgba(0,0,0,.65);color:#fff;font:12px/18px system-ui,sans-serif;cursor:pointer;padding:0}
  .dr-chat-clip{flex:none;width:28px;height:28px;display:grid;place-items:center;border:0;border-radius:8px;background:transparent;color:var(--dr-fg3b);cursor:pointer;padding:0}
  .dr-chat-clip:hover{background:rgba(var(--dr-w),.08);color:var(--dr-fg)}
  .dr-chat .m .imgs{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
  .dr-chat .m .imgs img{width:64px;height:64px;object-fit:cover;border-radius:8px;cursor:zoom-in;display:block;border:1px solid rgba(0,0,0,.15)}
  .dr-chat .m .imgs .doc{width:64px;height:64px;box-sizing:border-box;padding:7px;display:flex;flex-direction:column;justify-content:space-between;border-radius:8px;border:1px solid rgba(var(--dr-w),.15);background:rgba(var(--dr-w),.06);text-decoration:none;overflow:hidden}
  .dr-chat .m .imgs .doc:hover{color:var(--dr-fg);border-color:rgba(var(--dr-w),.28)}
  .dr-chat.drop::after{content:'Drop screenshots to attach';position:absolute;inset:8px;border:2px dashed #39d98a;border-radius:14px;background:rgba(57,217,138,.08);display:grid;place-items:center;font:600 12px ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:#39d98a;pointer-events:none}
  .dr-chat-pins{flex:none;display:flex;flex-direction:column;gap:6px;padding:10px 0 0;max-height:32vh;overflow-y:auto;scrollbar-width:thin;scrollbar-color:rgba(var(--dr-w),.18) transparent}
  .dr-chat-pins .it{display:flex;gap:10px;align-items:flex-start;padding:6px 10px;border-radius:10px;background:rgba(var(--dr-w),.04);border:1px solid rgba(var(--dr-w),.07);cursor:pointer}
  .dr-chat-pins .it:hover{border-color:rgba(var(--dr-w),.22)}
  .dr-chat-pins .it .n{flex:none;width:20px;height:20px;border-radius:99px;background:#ff5a5f;color:#fff;font:700 11px/20px system-ui;text-align:center}
  .dr-chat-pins .it .k{font-size:10px;color:var(--dr-fg3b);text-transform:uppercase;letter-spacing:.06em}
  .dr-chat-pins .it .c{font-size:12px;color:var(--dr-fg2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .dr-chat-pins .it .rm{flex:none;width:20px;height:20px;border:0;border-radius:6px;background:transparent;color:var(--dr-fg3b);font:16px/20px system-ui,sans-serif;cursor:pointer;padding:0;opacity:0;align-self:center}
  .dr-chat-pins .it:hover .rm{opacity:1}.dr-chat-pins .it .rm:hover{background:rgba(255,90,95,.18);color:#ff5a5f}
  .dr-chat .m .pins{margin-top:6px;font:600 10px ui-monospace,Menlo,monospace;letter-spacing:.06em;text-transform:uppercase;opacity:.75}
  .dr-chat .m .pins:first-child{margin-top:0} /* a pins-only message: the chip sits on the '>' line, not 6px under it */
  .dr-chat .m .pins.x{opacity:1;text-transform:none;letter-spacing:0;font:12px/1.5 ui-monospace,Menlo,SFMono-Regular,monospace}
  .dr-chat .m .pins .ptg{display:inline-flex;align-items:center;gap:6px;margin:0;padding:3px 8px 3px 7px;border:1px solid rgba(var(--dr-w),.12);border-radius:999px;background:rgba(var(--dr-w),.05);color:var(--dr-fg2);font:600 10px/1.3 ui-monospace,Menlo,monospace;letter-spacing:.06em;text-transform:uppercase;cursor:pointer}
  .dr-chat .m .pins .ptg:hover,.dr-chat .m .pins .ptg[aria-expanded="true"]{background:rgba(var(--dr-w),.1);color:var(--dr-fg)}.dr-chat .m .pins .ptg:focus-visible{outline:1px solid rgba(var(--dr-w),.4);outline-offset:2px}
  .dr-chat .m .pins .ptg .chev{display:inline-block;width:4px;height:4px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:translateY(-1px) rotate(-45deg);transition:transform .18s cubic-bezier(.22,.61,.36,1)}
  .dr-chat .m .pins .ptg[aria-expanded="true"] .chev{transform:translateY(-2px) rotate(45deg)}
  .dr-chat .m .pins .pbd{margin-top:6px;padding:8px 10px;border-radius:10px;background:rgba(0,0,0,.22);border:1px solid rgba(var(--dr-w),.1)}
  .dr-chat .m .pins .pbd[hidden]{display:none}
  .dr-chat .m .pins .pg{margin-bottom:6px;color:var(--dr-fg3b);font-size:10.5px;overflow-wrap:anywhere}
  .dr-chat .m .pins ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
  .dr-chat .m .pins li{display:flex;gap:8px;align-items:flex-start}.dr-chat .m .pins li+li{padding-top:8px;border-top:1px solid rgba(var(--dr-w),.07)}
  .dr-chat .m .pins li .n{flex:none;min-width:20px;height:20px;padding:0 4px;box-sizing:border-box;border-radius:99px;background:#ff5a5f;color:#fff;font:700 10px/20px system-ui;text-align:center}
  .dr-chat .m .pins li .pb{flex:1;min-width:0}
  .dr-chat .m .pins .pk{font:600 9.5px/1.4 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--dr-fg3b)}
  .dr-chat .m .pins .pc{margin:1px 0 4px;color:var(--dr-fg);white-space:pre-wrap;overflow-wrap:anywhere}.dr-chat .m .pins .pc i{color:var(--dr-fg3b)}
  .dr-chat .m .pins dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:2px 10px;font-size:11px}
  .dr-chat .m .pins dt{color:var(--dr-fg3b)}.dr-chat .m .pins dd{margin:0;min-width:0;color:var(--dr-fg2);overflow-wrap:anywhere}
  @media (prefers-reduced-motion:reduce){.dr-chat .m .pins .ptg .chev{transition:none}}
  .dr-lb{position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:32px;box-sizing:border-box;background:rgba(0,0,0,.78);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);cursor:zoom-out;opacity:0;transition:opacity .18s ease}.dr-lb.on{opacity:1}
  .dr-lb img{max-width:100%;max-height:calc(100% - 34px);width:auto;height:auto;object-fit:contain;border-radius:10px;box-shadow:0 30px 80px rgba(0,0,0,.6);transition:transform .28s cubic-bezier(.22,.61,.36,1)}.dr-lb:not(.on) img{transform:scale(.96)}
  .dr-lb .cap{display:flex;gap:14px;align-items:center;font:11px ui-monospace,Menlo,monospace;color:rgba(255,255,255,.7);cursor:default}
  .dr-lb .cap a{color:#fff;text-decoration:none;padding:3px 9px;border-radius:999px;background:rgba(255,255,255,.12)}.dr-lb .cap a:hover{background:rgba(255,255,255,.22)}
  @media (prefers-reduced-motion:reduce){.dr-lb,.dr-lb img{transition:none}}
  /* Host form-control guard: same reason and :not(#_pp) booster as the one closing the main css. */
  .dr-chat-sel .rn-in:not(#_pp){font:inherit;letter-spacing:normal;text-transform:none;padding:1px 6px;margin:0;min-height:auto;height:auto;max-height:none}
  .dr-chat .m .qi:not(#_pp){font:12px/1.4 ui-monospace,Menlo,SFMono-Regular,monospace;letter-spacing:normal;text-transform:none;padding:7px 10px;min-height:auto;height:auto;max-height:none}
  .dr-chat-ta:not(#_pp){font:13px/1.4 system-ui,sans-serif;letter-spacing:normal;text-transform:none;padding:9px 11px 4px;min-height:44px;height:72px;max-height:50vh}`;
  let chatLs = null, chatTa = null, chatSel = null, chatSt = null, chatSendBtn = null, chatStopBtn = null, chatTermBtn = null, chatModel = null, chatEffort = null, chatEs = null, chatConvos = [], chatPoll = null, chatAtBottom = true;
  let chatAtt = null, chatFiles = []; // pending attachments: { name, type, data (base64), img, preview?, w?, h?, size? }
  const IMG_MAX_EDGE = 1600, IMG_MAX = 6, FILE_MAX_BYTES = 6_000_000;
  const kb = (n) => (n < 1024 ? n + ' B' : n < 1024 * 1024 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
  // A file tile's face: the extension on top (a file glyph when there is none), the name under it clamped to two lines
  const fileTileHtml = (name) => { const s = String(name || 'file'), i = s.lastIndexOf('.'), ext = i > 0 && /^[a-z0-9]{1,5}$/i.test(s.slice(i + 1)) ? s.slice(i + 1) : ''; return `<span class="ft-x">${ext ? esc(ext) : ico('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5', 14)}</span><span class="ft-n">${esc(ext ? s.slice(0, i) : s)}</span>`; };
  const imgsHtml = (imgs) => Array.isArray(imgs) && imgs.length ? `<div class="imgs">${imgs.map((i) => (i.img === false
    ? `<a class="doc" href="${esc(API + i.url)}" target="_blank" rel="noopener" title="${esc(i.name || '')}">${fileTileHtml(i.name)}</a>`
    : `<img src="${esc(API + i.url)}" alt="${esc(i.name || '')}" title="${esc(i.name || '')}">`)).join('')}</div>` : '';
  // A pin chip that carries its pins (rows, from 0.9.0 servers — and filled in on replay for older lines) is a toggle that
  // opens to what each pin held: the note, the fix, what it was pinned on, where. A count-only chip stays a plain label.
  let pinsSeq = 0;
  const pinRowHtml = (r) => {
    const kv = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : ''), e = r.element, nr = r.near, rc = r.rect, sr = r.source;
    const on = e ? `<code>${esc(e.tag || '')}</code> ${esc(e.path || '')}` : nr ? `an area near ${esc(nr.path || '')}` : rc ? 'a drawn area' : '';
    const txt = (e && e.text) || (nr && nr.text) || '';
    return `<li><span class="n">${esc(r.n)}</span><div class="pb"><div class="pk">${esc(r.type || 'note')}${e ? ' · ' + esc(e.tag || '') : nr ? ' · area' : ''}</div><div class="pc">${r.comment ? esc(r.comment) : '<i>no comment</i>'}</div><dl>`
      + kv('fix', r.fix ? esc(r.fix) : '') + kv('on', on) + kv('text', txt ? '\u201c' + esc(txt) + '\u201d' : '')
      + kv('source', sr && sr.file ? pathHtml(sr.file + (sr.line ? ':' + sr.line + (sr.column ? ':' + sr.column : '') : '')) : '') + kv('widget', r.widget ? esc(r.widget) : '')
      + kv('box', rc ? esc(Math.round(rc.w) + '\u00d7' + Math.round(rc.h) + ' at ' + Math.round(rc.x) + ',' + Math.round(rc.y)) + (r.scrollY ? ' \u00b7 scrolled ' + esc(Math.round(r.scrollY)) + 'px' : '') : '')
      + kv('state', r.state ? `<code>${esc(r.state)}</code>` : '') + '</dl></div></li>';
  };
  const pinsHtml = (p) => {
    if (!p || !p.count) return '';
    const label = `📌 ${p.count} pin${p.count === 1 ? '' : 's'} · #${p.first}${p.count > 1 ? '–#' + (p.first + p.count - 1) : ''}`;
    if (!Array.isArray(p.rows) || !p.rows.length) return `<div class="pins">${label}</div>`;
    let pg = p.page || ''; try { if (pg) { const u = new URL(pg); pg = u.pathname + u.search + u.hash; } } catch (e) {}
    const id = 'dr-pins-' + ++pinsSeq;
    return `<div class="pins x"><button type="button" class="ptg" aria-expanded="false" aria-controls="${id}" title="Show what these pins hold"><i class="chev" aria-hidden="true"></i>${label}</button><div class="pbd" id="${id}" hidden>${pg ? `<div class="pg">sent from ${esc(pg)}</div>` : ''}<ol>${p.rows.map(pinRowHtml).join('')}</ol></div></div>`;
  };
  // Any file can ride along. An image is downscaled and sent inline, because that is the only way the
  // model can see it; everything else is sent as-is and lands as a path the worker can Read.
  function addFile(file) {
    if (!file) return;
    if (chatFiles.length >= IMG_MAX) { chatAppend({ t: 'error', text: `Up to ${IMG_MAX} attachments per message.`, at: new Date().toISOString() }); return; }
    if (!/^image\//.test(file.type)) {
      if (file.size > FILE_MAX_BYTES) { chatAppend({ t: 'error', text: `${file.name || 'That file'} is ${kb(file.size)} — the limit is ${kb(FILE_MAX_BYTES)}.`, at: new Date().toISOString() }); return; }
      const fr = new FileReader();
      fr.onload = () => { const d = String(fr.result || ''); chatFiles.push({ name: file.name || 'attachment', type: file.type || 'application/octet-stream', data: d.slice(d.indexOf(',') + 1), img: false, size: file.size }); renderAtt(); };
      fr.onerror = () => chatAppend({ t: 'error', text: `Could not read ${file.name || 'that file'}.`, at: new Date().toISOString() });
      fr.readAsDataURL(file);
      return;
    }
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      // Downscale to what the model can use (long edge ≤ 1600px); PNG keeps UI text crisp, JPEG only when PNG gets heavy.
      const sc = Math.min(1, IMG_MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * sc)); c.height = Math.max(1, Math.round(img.naturalHeight * sc));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      let type = 'image/png', durl = c.toDataURL(type);
      if (durl.length > 3500000) { type = 'image/jpeg'; durl = c.toDataURL(type, 0.85); }
      chatFiles.push({ name: file.name || 'screenshot.png', type, data: durl.slice(durl.indexOf(',') + 1), preview: durl, w: c.width, h: c.height, img: true });
      renderAtt();
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }
  function renderAtt() {
    if (!chatAtt) return;
    chatAtt.innerHTML = ''; chatAtt.style.display = chatFiles.length ? '' : 'none'; renderStage();
    chatFiles.forEach((f, i) => {
      const a = el('div', 'a' + (f.img === false ? ' doc' : ''));
      const x = el('button', 'x', '×'); x.title = 'Remove'; x.onclick = () => { chatFiles.splice(i, 1); renderAtt(); };
      if (f.img === false) {
        a.innerHTML = fileTileHtml(f.name); a.title = `${f.name} · ${kb(f.size || 0)}`; a.append(x);
      } else {
        const im = document.createElement('img'); im.src = f.preview; im.title = `${f.name} · ${f.w}×${f.h}`; a.append(im, x);
      }
      chatAtt.append(a);
    });
  }
  // Mirror of the panel's pin list: the panel hides while the drawer is open, so pending pins
  // show here and leave with the next message (a new worker's batch, or appended to the open one).
  function renderChatPins() {
    const box = chatEl && chatEl._pins; if (!box) return;
    box.innerHTML = ''; box.style.display = state.pins.length ? '' : 'none'; renderStage();
    if (!state.pins.length) return;
    state.pins.forEach((p, i) => {
      const it = el('div', 'it', `<span class="n">${i + 1}</span><div style="flex:1;min-width:0"><div class="k">${esc(p.type || 'note')}${p.element ? ' · ' + esc(p.element.tag) : ''}</div><div class="c">${p.comment ? esc(p.comment) : '<i style="opacity:.6">no comment yet</i>'}</div></div>`);
      const rm = el('button', 'rm', '×'); rm.title = 'Remove pin';
      rm.onclick = (e) => { e.stopPropagation(); state.pins.splice(i, 1); save(); closePop(); };
      it.append(rm); it.onclick = () => openPop(i); box.append(it);
    });
  }
  // Staging block header ("1 pin · 2 screenshots · go out with your message") and visibility.
  function renderStage() {
    const st = chatEl && chatEl._stage; if (!st) return;
    const np = state.pins.length, nf = chatFiles.length; st.style.display = np || nf ? '' : 'none';
    const shots = chatFiles.filter((f) => f.img !== false).length, docs = nf - shots;
    const parts = []; if (np) parts.push(np + ' pin' + (np === 1 ? '' : 's'));
    if (shots) parts.push(shots + ' screenshot' + (shots === 1 ? '' : 's'));
    if (docs) parts.push(docs + ' file' + (docs === 1 ? '' : 's'));
    st._tg.innerHTML = '<i class="chev"></i>' + parts.join(' · ') + ' · go out with your message';
  }
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function copyText(text, btn) {
    const done = () => { btn.textContent = 'copied'; btn.classList.add('on'); setTimeout(() => { btn.textContent = 'copy'; btn.classList.remove('on'); }, 1200); };
    const fallback = () => { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); try { if (document.execCommand('copy')) done(); } catch (err) {} ta.remove(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
  }
  // A worker may open with the project's mandated *[YYYY-MM-DD HH:MM:SS]* line; the drawer stamps every message itself, so drop it.
  const noStamp = (t) => String(t == null ? '' : t).replace(/^\s*[*_]{0,2}\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\][*_]{0,2}[ \t]*\r?\n?/, '');
  // markdown-lite: fenced code, inline code, bold, line breaks — enough for a worker's numbered reply
  // markdown-lite: fenced code, inline code, bold, pipe tables, recap blocks, line breaks — enough for a worker's numbered reply
  // Links open in a new tab: [label](https://…) and bare http(s) URLs, trailing punctuation left outside. Not inside
  // `code`, and not in a choice button (a link inside a button is two controls in one).
  // A file path is a chip that reveals it in Finder (POST /api/reveal): any `code` span that reads as a path — one
  // token with a slash, no scheme, `/:` ruled out as a route param, an optional :line(:col) — and, in prose, a path
  // under ~, /Users, /private, /tmp or /Volumes. Plain (a choice button) gets neither.
  const LINK_RE = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]*_])|(^|[\s(])((?:~|\/Users|\/private|\/tmp|\/Volumes)\/[^\s<>"'`)]*[^\s<>"'`.,;:!?)\]])/g;
  const PATH_RE = /^(?![@<-])(?!.*:\/\/)(?!.*\/:)[^\s`]*\/[^\s`]*$/;
  const pathHtml = (p) => `<code class="pth" role="button" tabindex="0" title="Reveal in Finder" data-p="${esc(p)}">${esc(p)}</code>`;
  const codeHtml = (c, plain) => (!plain && PATH_RE.test(c) ? pathHtml(c) : '<code>' + esc(c) + '</code>');
  const linkify = (s) => { let out = '', last = 0; s.replace(LINK_RE, (m, label, href, bare, pre, path, at) => { out += esc(s.slice(last, at)) + (path ? esc(pre) + pathHtml(path) : `<a class="lk" href="${esc(href || bare)}" target="_blank" rel="noopener noreferrer">${esc(label || bare)}</a>`); last = at + m.length; return m; }); return out + esc(s.slice(last)); };
  const inline = (t, plain) => String(t == null ? '' : t).split(/(`[^`\n]+`)/).map((s, i) => (i % 2 ? codeHtml(s.slice(1, -1), plain) : plain ? esc(s) : linkify(s))).join('').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  // The chip asks the server to reveal the path (a :line suffix dropped); a miss shows on the chip for a moment.
  async function reveal(c) {
    const path = String(c.dataset.p || '').replace(/:\d+(?::\d+)?$/, ''); if (!path || c.classList.contains('busy')) return;
    c.classList.add('busy');
    try { const r = await fetch(API + '/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status); }
    catch (e) { c.classList.add('miss'); c.title = (e && e.message ? e.message : 'Could not reveal') + ' \u2014 ' + path; setTimeout(() => { c.classList.remove('miss'); c.title = 'Reveal in Finder'; }, 2500); }
    c.classList.remove('busy');
  }
  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l || ''), cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inline(c.trim()));
  // A line that opens with "recap:" (however it is decorated) closes a stretch of work: it gets the
  // progress notes' quiet block — dim caps label, 2px rule — instead of running on inside the reply.
  const RECAP_RE = /^\s*(?:\u2733\s*)?(?:\*\*\s*recap\s*\*\*\s*:|\*\*\s*recap\s*:\s*\*\*|recap\s*:)\s*(.+)$/i;
  const BLOCK_RE = /^<(?:table|div class="rc")/;
  // A ```recap block (its info line is the label: ```recap pinpoint 0.5.0 → 0.6.1) is drawn in the recap frame under
  // that label — the update worker's what's-new arrives this way; the body is ordinary markdown-lite.
  // ```question blocks from a worker (first line(s) the question, each "- " line a choice). All the blocks of one
  // message form ONE stepper: a question at a time with Back / Next, a free-text field on every step, and a single
  // Submit at the end that sends every answer in one message (chatAnswer). A lone block is just its Submit.
  // A ```question multi block lets several choices be picked; they are sent joined with " + ".
  const MULTI_SEP = ' + ';
  // A choice may be marked as the one the worker recommends ("Recommended — ", "[Recommended] ",
  // "**Recommended** — "). The marker is stripped from the label and from the answer that gets sent,
  // and comes back as a badge on the button — the word never sits inside the sentence.
  const REC_RE = /^\s*(?:(?:\[\s*recommended\s*\]|\*\*\s*recommended\s*\*\*)\s*[\u2014\u2013:-]?\s*|recommended\s*[\u2014\u2013:-]\s*)(?=\S)/i;
  const parseQuestion = (body, multi) => {
    const q = [], o = [];
    body.split('\n').forEach((l) => { const m = /^\s*(?:[-*]|\d+[.)])\s+(.+?)\s*$/.exec(l); if (m) { const c = m[1].replace(REC_RE, ''); o.push({ c, rec: c !== m[1] }); } else if (l.trim() && !o.length) q.push(l.trim()); });
    return o.length ? { q: q.join(' '), o, multi: Boolean(multi) } : null;
  };
  const stepperHtml = (qs) => {
    const n = qs.length;
    const steps = qs.map((x, i) => `<div class="qstep${i === 0 ? ' on' : ''}" data-i="${i}" data-q="${esc(x.q)}"${x.multi ? ' data-multi="1"' : ''}>${x.q || x.multi ? '<div class="qq">' + inline(x.q) + (x.multi ? '<span class="qhint">pick any</span>' : '') + '</div>' : ''}<div class="qo">${x.o.map((c) => '<button type="button" class="qb' + (c.rec ? ' rec' : '') + '" data-a="' + esc(c.c) + '">' + (c.rec ? '<span class="qrec">Recommended</span>' : '') + inline(c.c, true) + '</button>').join('')}</div><form class="qf"><input class="qi" type="text" placeholder="Type your own instead\u2026" autocomplete="off" spellcheck="false"></form></div>`).join('');
    const nav = n > 1 ? `<div class="qnav"><span class="qpos">1 of ${n}</span></div>` : '';
    const act = `<div class="qact">${n > 1 ? '<button type="button" class="qback" style="visibility:hidden">Back</button>' : ''}<span class="sp"></span>${n > 1 ? '<button type="button" class="qnext">Next</button>' : ''}<button type="button" class="qsub"${n > 1 ? ' style="display:none"' : ''}>Submit</button></div>`;
    return `<div class="qa" data-n="${n}">${nav}${steps}${act}</div>`;
  };
  const stepClearTyped = (st) => { const inp = st.querySelector('.qi'); if (inp && inp.value) { inp.value = ''; const f = st.querySelector('.qf'); if (f) f.classList.remove('on'); } };
  const stepClearPicks = (st) => st.querySelectorAll('.qb.on').forEach((b) => b.classList.remove('on'));
  const stepAnswer = (st) => { const on = [...st.querySelectorAll('.qb.on')].map((b) => b.dataset.a || b.textContent.trim()), inp = st.querySelector('.qi'); return { choice: st.dataset.multi ? on.join(MULTI_SEP) : on[0] || '', typed: inp ? inp.value.trim() : '' }; };
  function stepSync(qa) {
    const steps = [...qa.querySelectorAll('.qstep')], cur = steps.findIndex((x) => x.classList.contains('on')), last = cur === steps.length - 1;
    const pos = qa.querySelector('.qpos'); if (pos) pos.textContent = (cur + 1) + ' of ' + steps.length;
    const back = qa.querySelector('.qback'), next = qa.querySelector('.qnext'), sub = qa.querySelector('.qsub');
    if (back) back.style.visibility = cur > 0 ? '' : 'hidden';
    if (next) next.style.display = last ? 'none' : '';
    if (sub) sub.style.display = last ? '' : 'none';
  }
  function stepGo(qa, dir) {
    const steps = [...qa.querySelectorAll('.qstep')], cur = steps.findIndex((x) => x.classList.contains('on'));
    if (dir > 0) { const a = stepAnswer(steps[cur]); if (!a.choice && !a.typed) { const inp = steps[cur].querySelector('.qi'); if (inp) inp.focus(); return; } }
    const next = Math.max(0, Math.min(steps.length - 1, cur + dir)); if (next === cur) return;
    steps.forEach((x, i) => x.classList.toggle('on', i === next)); stepSync(qa);
  }
  const md = (v) => { const qs = []; const html = mdParts(v, qs); return html.replace(/(<br>)+$/, '') + (qs.length ? stepperHtml(qs) : ''); };
  const mdParts = (v, qs) => String(v == null ? '' : v).split(/```/).map((part, i) => {
    if (i % 2) { const rm = /^recap(?:[ \t]+([^\r\n]*))?[ \t]*\r?\n([\s\S]*)$/.exec(part); if (rm) return '<div class="rc"><span class="rl">' + esc((rm[1] || '').trim() || 'recap') + '</span>' + mdParts(rm[2].replace(/\n+$/, ''), qs) + '</div>'; const qm = /^question(?:[ \t]+(multi))?[ \t]*\r?\n([\s\S]*)$/.exec(part); if (qm) { const q = parseQuestion(qm[2], qm[1]); if (q) { qs.push(q); return ''; } return `<pre>${esc(qm[2])}</pre>`; } return `<div class="cb"><pre>${esc(part.replace(/^[a-z]*\n/, ''))}</pre><button class="cp" type="button" title="Copy to clipboard">copy</button></div>`; }
    const ls = part.split('\n'), out = [];
    for (let j = 0; j < ls.length; j++) {
      if (isRow(ls[j]) && /^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?\|?\s*$/.test(ls[j + 1] || '')) { // header | separator | rows
        let h = '<table><tr>' + cells(ls[j]).map((c) => '<th>' + c + '</th>').join('') + '</tr>';
        for (j += 2; j < ls.length && isRow(ls[j]); j++) h += '<tr>' + cells(ls[j]).map((c) => '<td>' + c + '</td>').join('') + '</tr>';
        out.push(h + '</table>'); j--; continue;
      }
      const rc = RECAP_RE.exec(ls[j]);
      if (rc) { out.push('<div class="rc"><span class="rl">recap</span>' + inline(rc[1]) + '</div>'); continue; }
      out.push(inline(ls[j]));
    }
    return out.reduce((acc, x, k) => acc + (k && !BLOCK_RE.test(x) && !BLOCK_RE.test(out[k - 1]) ? '<br>' : '') + x, '');
  }).join('');
  function chatBtn() { const b = el('button', 'dr-fp-min dr-chat-btn', '💬'); b.title = 'Chat with the worker (C)'; b.setAttribute('aria-label', 'Chat'); b.onclick = (e) => { e.stopPropagation(); toggleChat(); }; b.addEventListener('pointerdown', (e) => e.stopPropagation()); return b; }
  function buildChat() {
    if (chatEl || !BRAND.chat) return;
    const st2 = document.createElement('style'); st2.textContent = chatCss; root.appendChild(st2);
    chatEl = el('div', 'dr-chat'); chatEl.style.width = chatW + 'px';
    chatEl.addEventListener('pointerenter', () => { chatHover = true; chatApply(); });
    chatEl.addEventListener('pointerleave', () => { chatHover = false; chatApply(); });
    const hd = el('div', 'dr-chat-hd');
    const ttl = el('b'); ttl.append(document.createTextNode(BRAND.name), el('span', 'sub', 'chat'));
    const updw = el('div', 'dr-chat-updw'); updw.style.display = 'none'; chatEl._upd = updw; // "pinpoint X.Y.Z · update" pill floating over the top of the transcript (zero layout height): click starts the update worker (updGo), the x dismisses that version
    const upd = el('div', 'dr-chat-upd'); const updGo = el('button', 'dr-chat-updgo'); updGo.type = 'button'; const updT = el('span'); updGo.append(Object.assign(el('i'), { textContent: '\u2191' }), updT); updw._go = updGo; updw._t = updT;
    const updX = el('button', 'dr-chat-updx'); updX.type = 'button'; updX.title = 'Dismiss for this version'; updX.setAttribute('aria-label', 'Dismiss update notice'); updX.textContent = '\u00d7';
    // Update = start the headless update worker (POST /api/update) and open its conversation; while one runs the pill
    // names it and only opens it. A server from before the updater has no such route (404): copy the command instead.
    updGo.onclick = async () => {
      if (!chatUpdate) return;
      if (chatUpdating) { openChat(chatUpdating); return; }
      updT.textContent = 'starting the update\u2026';
      try {
        const r = await fetch(API + '/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: location.href, title: document.title, model: modelPref(), effort: effortPref() }) });
        if (r.status === 404) { const ok = await clipWrite(chatUpdate.command || ''); updT.textContent = ok ? 'this server predates the updater \u2014 command copied, run it and restart the server' : chatUpdate.command; setTimeout(updSync, 5000); return; }
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error([j.error, j.hint].filter(Boolean).join(' \u2014 ') || 'HTTP ' + r.status);
        chatUpdating = j.id; updSync(); await loadConvos(); openChat(j.id);
      } catch (e) { updT.textContent = 'update failed \u2014 ' + (e && e.message ? e.message : e); setTimeout(updSync, 5000); }
    };
    updX.onclick = () => { if (chatUpdate) { try { localStorage.setItem(UPD_KEY, chatUpdate.latest); } catch (e) {} } updSync(); };
    upd.append(updGo, updX); updw.append(upd);
    updSync();
    const r = el('div', 'r');
    const ann = el('button', 'dr-ann'); const d2 = el('i', 'dr-dot'); ann.append(d2, document.createTextNode('annotate')); ann.title = 'Toggle annotate mode (R)'; ann.onclick = toggle; chatEl._dot = d2; chatEl._ann = ann;
    const nw = el('button', 'dr-fp-min', '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'); nw.setAttribute('aria-label', 'New conversation'); nw.title = 'New conversation — your message starts a fresh worker for this page'; nw.onclick = () => selectConvo(null);
    const x = el('button', 'dr-fp-min', '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'); x.setAttribute('aria-label', 'Close chat'); x.title = 'Close chat (Esc) — the panel comes back'; x.onclick = closeChat;
    const sd = el('button', 'dr-fp-min'); sd.type = 'button';
    const sideSync = () => { const L = chatSide() === 'left'; sd.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M${L ? 15 : 9} 4v16"/></svg>`; sd.title = L ? 'Move the chat to the right edge' : 'Move the chat to the left edge'; sd.setAttribute('aria-label', sd.title); };
    sideSync(); sd.onclick = () => setChatSide(chatSide() === 'left' ? 'right' : 'left'); chatEl._sideSync = sideSync;
    r.append(ann, sd, nw, x); hd.append(ttl, r);
    const bar = el('div', 'dr-chat-bar');
    chatSel = el('div', 'dr-chat-sel');
    const selTg = el('button', 'tg'); selTg.type = 'button'; selTg.title = 'Switch conversation'; selTg.setAttribute('aria-haspopup', 'listbox'); selTg.setAttribute('aria-expanded', 'false');
    const selMenu = el('div', 'menu'); selMenu.setAttribute('role', 'listbox'); selMenu.style.display = 'none';
    const menuClose = () => { selMenu.style.display = 'none'; chatSel.classList.remove('open'); selTg.setAttribute('aria-expanded', 'false'); chatMenuClose = null; };
    selTg.onclick = () => { if (chatMenuClose) { chatMenuClose(); return; } selMenu.style.display = ''; chatSel.classList.add('open'); selTg.setAttribute('aria-expanded', 'true'); chatMenuClose = menuClose; };
    selMenu.addEventListener('click', (e) => { const it = e.target.closest('.it'); if (!it || it.classList.contains('dis') || e.target.closest('.rn-in')) return; if (e.target.closest('.rn')) { renameConvo(it); return; } if (e.target.closest('.cl')) { closeConvo(it, e.target.closest('.cl')); return; } menuClose(); selectConvo(it.dataset.id || null); });
    chatSel.append(selTg, selMenu); chatSel._tg = selTg; chatSel._menu = selMenu; selSync(); // placeholder label until the list loads
    chatStopBtn = el('button', 'dr-chat-stop'); chatStopBtn.type = 'button'; chatStopBtn.setAttribute('aria-label', 'Stop the worker'); chatStopBtn.title = 'Stop — end this worker process now (your next message resumes the same session)';
    chatStopBtn.onclick = stopConvo;
    chatTermBtn = el('button', 'dr-chat-term', '&gt;_'); chatTermBtn.type = 'button'; chatTermBtn.setAttribute('aria-label', 'Continue in a terminal'); chatTermBtn.title = 'Continue in a terminal — copies the claude --resume command for this conversation and ends the worker';
    chatTermBtn.onclick = () => handoffConvo();
    bar.append(chatSel); loadRoot(); // every action lives in the composer row below
    chatLs = el('div', 'dr-chat-ls'); chatLs.addEventListener('scroll', () => { chatAtBottom = chatLs.scrollHeight - chatLs.scrollTop - chatLs.clientHeight < 40; });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { if (chatAtBottom) chatLs.scrollTop = chatLs.scrollHeight; }).observe(chatLs); // stay pinned when the hint / textarea change the pane's height
    chatSt = el('div', 'dr-chat-st', '');
    const inp = el('div', 'dr-chat-in');
    chatTa = el('textarea', 'dr-chat-ta'); chatTa.placeholder = 'Message the worker…';
    // Fixed height, resized by dragging the divider above the box (no native grip, no auto-grow); the choice is remembered.
    if (chatUi.taH) chatTa.style.height = Math.max(44, Math.min(window.innerHeight / 2, Number(chatUi.taH))) + 'px';
    chatTa.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items; if (!items) return;
      let got = false; for (const it of items) if (it.kind === 'file') { addFile(it.getAsFile()); got = true; }
      if (got) e.preventDefault();
    });
    const fi = document.createElement('input'); fi.type = 'file'; fi.multiple = true; fi.style.display = 'none';
    fi.onchange = () => { [...fi.files].forEach(addFile); fi.value = ''; };
    const ICO = { clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>', up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>' };
    const clip = el('button', 'dr-chat-clip', ICO.clip); clip.type = 'button'; clip.setAttribute('aria-label', 'Attach files'); clip.title = 'Attach files — screenshots go to the model, anything else lands as a path it can read (or paste / drop them)'; clip.onclick = () => fi.click();
    chatSendBtn = el('button', 'dr-chat-send', ICO.up); chatSendBtn.type = 'button'; chatSendBtn.setAttribute('aria-label', 'Send'); chatSendBtn.title = 'Send (Enter)'; chatSendBtn.onclick = chatSubmit;
    // Model pill: which Claude runs this conversation — in the composer, beside the attach button,
    // because it is a property of the message you are about to send. Picking one also becomes this
    // browser's default for the next new conversation, so the panel's Send agrees with what it says.
    // One pill, two uses: the model and the effort differ only in their list and what a pick does.
    const pickerPill = (list, key, onPick) => {
      const w = el('div', 'dr-chat-mw');
      const tg = el('button', 'tg'); tg.type = 'button'; tg.setAttribute('aria-haspopup', 'listbox'); tg.setAttribute('aria-expanded', 'false');
      const menu = el('div', 'menu'); menu.setAttribute('role', 'listbox'); menu.style.display = 'none';
      const close = () => { menu.style.display = 'none'; w.classList.remove('open'); tg.setAttribute('aria-expanded', 'false'); chatMenuClose = null; };
      tg.onclick = () => { const mine = chatMenuClose === close; if (chatMenuClose) chatMenuClose(); if (mine) return; menu.style.display = ''; w.classList.add('open'); tg.setAttribute('aria-expanded', 'true'); chatMenuClose = close; };
      menu.addEventListener('click', (e) => { const it = e.target.closest('.it'); if (!it) return; close(); onPick(it.dataset[key] || ''); });
      list.forEach((m) => { const it = el('div', 'it'); it.dataset[key] = m.id; it.setAttribute('role', 'option'); it.innerHTML = '<span class="ck"></span><span class="lb">' + esc(m.label) + '</span>' + (m.note ? '<span class="d">' + esc(m.note) + '</span>' : ''); menu.append(it); });
      w.append(tg, menu); w._tg = tg; w._menu = menu;
      return w;
    };
    if (MODELS.length > 1) { chatModel = pickerPill(MODELS, 'model', pickModel); modelSync(); }
    if (EFFORTS.length > 1) { chatEffort = pickerPill(EFFORTS, 'effort', pickEffort); effortSync(); }
    const box = el('div', 'dr-chat-box'), tools = el('div', 'dr-chat-tools'), toolsL = el('div', 'dr-chat-lt'), toolsR = el('div', 'dr-chat-rt');
    toolsL.append(clip, ...(chatModel ? [chatModel] : []), ...(chatEffort ? [chatEffort] : [])); toolsR.append(chatTermBtn, chatStopBtn, chatSendBtn);
    tools.append(toolsL, toolsR); box.append(chatTa, tools);
    // "/" picker: a slash as the first character lists the skills / commands the worker can run (GET /api/skills).
    let slashItems = null, slashIdx = 0, slashRows = [];
    const slash = el('div', 'dr-chat-slash'); slash.style.display = 'none'; slash.setAttribute('role', 'listbox');
    const caret = () => chatTa.selectionStart == null ? chatTa.value.length : chatTa.selectionStart;
    const slashQuery = () => { const m = /^\/([\w-]*)$/.exec(chatTa.value.slice(0, caret())); return m ? m[1] : null; };
    const slashClose = () => { slash.style.display = 'none'; slashRows = []; };
    const slashPick = (name) => { const rest = chatTa.value.slice(caret()).replace(/^\s+/, ''); chatTa.value = '/' + name + ' ' + rest; chatTa.setSelectionRange(name.length + 2, name.length + 2); slashClose(); chatTa.focus(); };
    const slashRender = () => {
      const q = slashQuery(); if (q == null) return slashClose();
      if (!slashItems) {
        slashItems = { loading: true }; slash.innerHTML = '<div class="e">loading…</div>'; slash.style.display = '';
        fetch(API + '/api/skills').then((r) => r.ok ? r.json() : Promise.reject(r.status)).then((j) => { slashItems = j; slashRender(); }).catch((e) => { slashItems = { err: e === 404 ? 'Restart the pinpoint server to list skills.' : 'Skills unavailable.' }; slashRender(); });
        return;
      }
      if (!Array.isArray(slashItems)) { slash.innerHTML = '<div class="e">' + esc(slashItems.err || 'loading…') + '</div>'; slash.style.display = ''; slashRows = []; return; }
      const ql = q.toLowerCase(), pre = slashItems.filter((it) => it.name.toLowerCase().startsWith(ql));
      slashRows = pre.concat(slashItems.filter((it) => !pre.includes(it) && (it.name.toLowerCase().includes(ql) || (ql.length > 1 && it.description.toLowerCase().includes(ql))))).slice(0, 8);
      if (!slashRows.length) return slashClose();
      slashIdx = Math.min(slashIdx, slashRows.length - 1);
      slash.innerHTML = slashRows.map((it, i) => '<div class="it' + (i === slashIdx ? ' on' : '') + '" role="option" data-i="' + i + '"><b>/' + esc(it.name) + '</b><span class="d">' + esc(it.description) + '</span><i class="k">' + (it.kind === 'builtin' ? 'built-in' : it.scope === 'project' ? 'project' : '') + '</i></div>').join('');
      slash.style.display = ''; const on = slash.querySelector('.it.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest' });
    };
    chatTa.addEventListener('input', () => { slashIdx = 0; slashRender(); });
    chatTa.addEventListener('keyup', slashRender); chatTa.addEventListener('click', slashRender);
    chatTa.addEventListener('blur', () => setTimeout(slashClose, 150));
    slash.addEventListener('pointerdown', (e) => { e.preventDefault(); const it = e.target.closest('.it'); if (it && slashRows[+it.dataset.i]) slashPick(slashRows[+it.dataset.i].name); });
    slash.addEventListener('pointermove', (e) => { const it = e.target.closest('.it'); if (it && +it.dataset.i !== slashIdx) { slashIdx = +it.dataset.i; slashRender(); } });
    chatSlashKey = (e) => {
      if (slash.style.display === 'none' || evTarget(e) !== chatTa) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!slashRows.length) return false; slashIdx = (slashIdx + (e.key === 'ArrowDown' ? 1 : slashRows.length - 1)) % slashRows.length; slashRender(); }
      else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { if (!slashRows.length) return false; slashPick(slashRows[slashIdx].name); }
      else if (e.key === 'Escape') slashClose();
      else return false;
      e.preventDefault(); e.stopPropagation(); return true;
    };
    const grip = el('div', 'dr-chat-grip'); grip.title = 'Drag to resize the message box';
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault(); grip.classList.add('on'); const y0 = e.clientY, h0 = chatTa.offsetHeight;
      const mv = (ev) => { chatTa.style.height = Math.max(44, Math.min(window.innerHeight / 2, h0 + (y0 - ev.clientY) / chatScale)) + 'px'; };
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); grip.classList.remove('on'); chatUi.taH = chatTa.offsetHeight; chatSave(); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    });
    inp.append(grip, slash, box, fi);
    // Collapsible block: a chevron toggle + an animated fold; `key` is the chatUi field that remembers it, `open` the state before the user ever toggles it.
    const fold = (cls, key, title, open) => {
      const isOpen = chatUi[key] == null ? open : chatUi[key] !== false;
      const box = el('div', cls + (isOpen ? '' : ' off'));
      const tg = el('button', 'dr-chat-tg'); tg.type = 'button'; tg.title = title; tg.setAttribute('aria-expanded', String(isOpen));
      tg.onclick = () => { const off = box.classList.toggle('off'); tg.setAttribute('aria-expanded', String(!off)); chatUi[key] = !off; chatSave(); };
      const inner = el('div'); const fd = el('div', 'dr-chat-fold'); fd.append(inner); box.append(tg, fd); box._tg = tg; box._in = inner; return box;
    };
    const hint = fold('dr-chat-hint', 'hintOpen', 'Show / hide the shortcuts', false); hint._tg.innerHTML = '<i class="chev"></i>shortcuts';
    hint._in.innerHTML = '<kbd>Enter</kbd> send · <kbd>Shift+Enter</kbd> newline · paste or drop files · <kbd>Esc</kbd> closes · <kbd>/</kbd> lists skills · drag the bar above the box to resize it';
    chatAtt = el('div', 'dr-chat-att'); chatAtt.style.display = 'none';
    const pinsBox = el('div', 'dr-chat-pins'); pinsBox.style.display = 'none'; chatEl._pins = pinsBox; // pending panel pins, sent with the next message
    // Staging block: the pending pins + screenshots that go out with the next message (hidden while both are empty).
    const stage = fold('dr-chat-stage', 'stage', 'Show / hide the pending pins and screenshots', true); stage.style.display = 'none'; stage._in.append(pinsBox, chatAtt); chatEl._stage = stage;
    let dragDepth = 0;
    chatEl.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); dragDepth++; chatEl.classList.add('drop'); } });
    chatEl.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    chatEl.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; chatEl.classList.remove('drop'); } });
    chatEl.addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; chatEl.classList.remove('drop'); if (e.dataTransfer) [...e.dataTransfer.files].forEach(addFile); });
    // Typing is the other half of "last one wins": the moment the field has anything in it, the
    // picked choice lets go, so what gets sent is only ever what was answered last.
    chatLs.addEventListener('input', (e) => {
      const inp = e.target instanceof Element ? e.target.closest('.qi') : null; if (!inp) return;
      const st = inp.closest('.qstep'); if (!st || inp.closest('.qa.answered')) return;
      if (inp.value.trim()) stepClearPicks(st);
    });
    chatLs.addEventListener('click', (e) => {
      const t = e.target; if (t instanceof HTMLImageElement && t.closest('.imgs')) return openLightbox(t.src, t.alt, t.getBoundingClientRect());
      const cp = t instanceof Element ? t.closest('.cp') : null; if (cp) { const pre = cp.parentElement && cp.parentElement.querySelector('pre'); copyText(pre ? pre.textContent : '', cp); return; }
      const pth = t instanceof Element ? t.closest('.pth') : null; if (pth) { reveal(pth); return; }
      const ptg = t instanceof Element ? t.closest('.pins .ptg') : null; if (ptg) { const bd = ptg.nextElementSibling, open = ptg.getAttribute('aria-expanded') !== 'true'; ptg.setAttribute('aria-expanded', String(open)); if (bd) bd.hidden = !open; return; } // a button: Enter and Space click it too
      const qb = t instanceof Element ? t.closest('.qb') : null;
      // The choices and the text field are two ways to answer the SAME question, so the last one
      // used wins: tapping clears what was typed, and typing (below) clears the tap. Sending both
      // read as picking the option with a note attached — never what was meant.
      if (qb) { const qa = qb.closest('.qa'), st = qb.closest('.qstep'); if (qa && st && !qa.classList.contains('answered')) { if (st.dataset.multi) qb.classList.toggle('on'); else { const was = qb.classList.contains('on'); st.querySelectorAll('.qb').forEach((b) => b.classList.remove('on')); if (!was) qb.classList.add('on'); } stepClearTyped(st); } return; }
      const nb = t instanceof Element ? t.closest('.qback, .qnext, .qsub') : null;
      if (nb) { const qa = nb.closest('.qa'); if (!qa || qa.classList.contains('answered')) return; if (nb.classList.contains('qback')) stepGo(qa, -1); else if (nb.classList.contains('qnext')) stepGo(qa, 1); else chatAnswer(qa); }
    });
    chatLs.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; const pth = e.target instanceof Element ? e.target.closest('.pth') : null; if (pth) { e.preventDefault(); reveal(pth); } }); // a chip is a button to the keyboard too
    chatLs.addEventListener('submit', (e) => { const f = e.target instanceof Element ? e.target.closest('.qf') : null; if (!f) return; e.preventDefault(); const qa = f.closest('.qa'), steps = [...qa.querySelectorAll('.qstep')]; if (steps.indexOf(f.closest('.qstep')) === steps.length - 1) chatAnswer(qa); else stepGo(qa, 1); });
    const rz = el('div', 'dr-chat-rz'); rz.title = 'Resize';
    rz.addEventListener('pointerdown', (e) => {
      e.preventDefault(); const sx = e.clientX, w0 = chatW;
      const mv = (ev) => { chatW = Math.max(340, Math.min(Math.min(720, window.innerWidth - 80) / chatScale, w0 + (chatSide() === 'left' ? ev.clientX - sx : sx - ev.clientX) / chatScale)); chatApply(); };
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); chatSave(); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    });
    const ver = el('button', 'dr-chat-ver'); ver.type = 'button'; ver.onclick = checkUpdateNow; chatEl._ver = ver; hint.append(ver); verSync(); // the pinpoint version this drawer talks to, bottom right; a click checks for updates now
    chatEl.append(rz, hd, bar, updw, chatLs, chatSt, stage, inp, hint); root.appendChild(chatEl); renderChatPins(); chatApply();
  }
  // Full-screen preview of a transcript screenshot. Lives at the shadow root's top level (outside the scaled drawer);
  // click anywhere or Esc closes it, the caption keeps an "open" link for the raw file.
  function openLightbox(src, name, from) {
    if (chatLb) chatLb();
    const lb = el('div', 'dr-lb');
    const img = el('img'); img.src = src; img.alt = name || '';
    lb.append(img, el('div', 'cap', `<span>${esc(name || '')}</span><a href="${esc(src)}" target="_blank" rel="noopener">open &#8599;</a>`));
    let lx = from ? from.left + from.width / 2 : -1, ly = from ? from.top + from.height / 2 : -1; // last pointer position: the thumbnail centre until the pointer moves
    lb.addEventListener('pointermove', (e) => { lx = e.clientX; ly = e.clientY; });
    const close = () => {
      if (chatLb === close) chatLb = null;
      lb.classList.remove('on'); setTimeout(() => lb.remove(), 200);
      // The drawer never saw the pointer come back (the lightbox was on top), so settle its hover state from where the pointer is now instead of idle-then-hover flicker.
      if (chatEl) { const r = chatEl.getBoundingClientRect(); chatHover = chatOpen && lx >= r.left && lx <= r.right && ly >= r.top && ly <= r.bottom; }
      chatApply(); if (chatOpen && chatTa) chatTa.focus({ preventScroll: true });
    };
    lb.addEventListener('click', (e) => { if (!(e.target instanceof HTMLAnchorElement)) close(); });
    chatLb = close; chatApply(); root.appendChild(lb);
    // FLIP: start the image at the clicked thumbnail (uniform scale about its centre), then let it glide into place.
    const grow = () => {
      const to = img.getBoundingClientRect(), ok = from && to.width && to.height;
      img.style.transition = 'none';
      img.style.transform = ok ? `translate(${from.left + from.width / 2 - (to.left + to.width / 2)}px,${from.top + from.height / 2 - (to.top + to.height / 2)}px) scale(${Math.max(from.width / to.width, from.height / to.height)})` : 'scale(.94)';
      void img.offsetWidth; // flush the start frame
      img.style.transition = ''; img.style.transform = ''; lb.classList.add('on');
    };
    if (img.complete && img.naturalWidth) grow(); else img.addEventListener('load', grow, { once: true });
  }
  const chatLine = (ev) => {
    const at = ev.at ? new Date(ev.at) : null, hh = at && !isNaN(at) ? at.toTimeString().slice(0, 8) : '';
    const n = (cls, html) => { const d = el('div', 'm ' + cls); d.innerHTML = html; if (hh) d.dataset.at = hh; return d; };
    switch (ev.t) {
      case 'batch': if (ev.update) return n('status handoff', '<span class="hi" aria-hidden="true">&uarr;</span><b>Updating pinpoint ' + esc(ev.update.from) + ' \u2192 ' + esc(ev.update.to) + '</b><span class="sub">A headless worker runs <code>' + esc(ev.update.command || '') + '</code>; when it is done the server restarts on the new version, and the recap below says what changed.</span>'); // an update conversation opens on what it is doing, not on a note
        return n('user', md(ev.general || '') + pinsHtml(ev.pins ? { count: ev.pins, first: 1, rows: ev.rows, page: ev.page } : null) + imgsHtml(ev.images)); // the note that started the worker reads like any later message
      case 'user': return n('user', md(ev.text) + pinsHtml(ev.pins) + imgsHtml(ev.images));
      case 'assistant': { const t = noStamp(ev.text); return t.trim() ? n('ai', md(t)) : null; }
      case 'tool': return n('tool', `<span class="tn">${esc(String(ev.name || '').replace(/^mcp__pinpoint__/, 'pinpoint:'))}</span>${ev.summary ? '(<span class="ts">' + esc(ev.summary) + '</span>)' : ''}`);
      case 'tool_error': return n('tool err', esc(ev.text));
      case 'result': if (ev.stopped) return n('result', 'turn stopped'); return n('result' + (ev.ok ? '' : ' err'), ev.ok ? `turn done · ${Math.round((ev.ms || 0) / 1000)}s${ev.cost ? ' · $' + Number(ev.cost).toFixed(2) : ''}` : 'turn failed · ' + esc(ev.text || ev.subtype || ''));
      case 'status':
        if (ev.compacted) return n('status', 'context compacted' + (ev.pre ? ' · ' + (ev.pre / 1000).toFixed(1) + 'k → ' + (ev.post / 1000).toFixed(1) + 'k tokens' : ''));
        if (ev.handoff) return n('status handoff', '<span class="hi" aria-hidden="true">&gt;_</span><b>Handed off to a terminal</b><span class="sub">The resume command is on your clipboard — paste it in a terminal to carry this session on there. A message here starts a new worker on the same session.</span>');
        if (ev.modelSet) return n('status', 'model \u2192 ' + esc(modelLabel(ev.model)) + ' — the worker restarts on it, resuming this session');
        if (ev.effortSet) return n('status', 'effort \u2192 ' + esc(effortLabel(ev.effort)) + ' — the worker restarts on it, resuming this session');
        if (ev.stopped && ev.state === 'exited') return n('status', 'stopped \u00b7 your next message resumes this session'); // the reviewer's Stop landed: say so where they are reading
        // idle-recap, stopping and a plain exit say nothing the header status line does not: they stay out of the transcript
        if (ev.note) return n('status', esc(ev.text)); // a line the drawer itself adds (the restart came back, say)
        if (ev.restarting) return n('status', 'restarting the pinpoint server on ' + esc(ev.to || '') + '\u2026 the drawer reconnects on its own');
        if (ev.state === 'starting') return n('status', ev.resume ? 'resuming the worker session…' : 'starting a worker…');
        if (ev.ready) return n('status', 'worker ready' + (ev.model ? ' · ' + esc(ev.model) : ''));
        if (ev.state === 'error') return n('status err', 'worker error' + (ev.text ? ' — ' + esc(ev.text) : ev.code != null ? ' (exit ' + ev.code + ')' : ''));
        return null;
      case 'stderr': return /error|fail|denied/i.test(String(ev.text)) ? n('tool err', esc(ev.text)) : null;
      case 'error': return n('status err', esc(ev.text));
      default: return null;
    }
  };
  // A reviewer message settles every open question block above it (also on replay after a reload): lock
  // it and highlight what was sent per step, so a stale block cannot be answered twice.
  function lockQuestions(text) {
    const all = String(text == null ? '' : text), lines = all.split('\n'), open = chatLs.querySelectorAll('.qa:not(.answered)');
    open.forEach((qa) => {
      qa.classList.add('answered');
      const steps = [...qa.querySelectorAll('.qstep')];
      steps.forEach((st) => {
        let ans = all.trim();
        if (steps.length > 1) { const q = st.dataset.q || ''; const l = q ? lines.find((x) => x.startsWith(q + ' \u2192 ')) : null; ans = l ? l.slice(q.length + 3).trim() : ''; }
        // Consume the answer label by label (longest match first, so a label may itself contain " \u00b7 " or
        // " + "); multi steps chain picks with MULTI_SEP; whatever is left after the note separator is typed text.
        const labels = [...st.querySelectorAll('.qb')].map((b) => b.dataset.a || '').filter(Boolean).sort((a, b) => b.length - a.length);
        const noteSep = steps.length === 1 ? '\n' : ' \u00b7 ';
        const picks = []; let rest = ans;
        for (;;) {
          rest = rest.replace(REC_RE, ''); // an answer recorded before the marker was stripped still carries it
          const l = labels.find((x) => rest.startsWith(x) && !picks.includes(x)); if (!l) break;
          picks.push(l); rest = rest.slice(l.length);
          if (st.dataset.multi && rest.startsWith(MULTI_SEP)) { rest = rest.slice(MULTI_SEP.length); continue; }
          break;
        }
        if (picks.length && rest.startsWith(noteSep)) rest = rest.slice(noteSep.length);
        const typed = rest.trim();
        st.querySelectorAll('.qb').forEach((b) => b.classList.toggle('on', picks.includes(b.dataset.a || '')));
        const inp = st.querySelector('.qi'), slot = st.querySelector('.qf');
        if (inp && typed) { inp.value = typed; if (slot) slot.classList.add('on'); }
      });
    });
    return open.length;
  }
  // An answer sent from the cards (the server tags its line with `answers`) is already on the card it settled — picks
  // lit, typed text in place — so the transcript gets a one-line marker instead of every question echoed back. Only
  // when a card is there to hold it: the live one just submitted, or an open one this line locks on replay. Otherwise
  // (a /clear took the card, an older line without the tag) the message reads as the full bubble it always was.
  let chatAnsPending = null;
  function answeredLine(ev) {
    const hh = ev.at && !isNaN(new Date(ev.at)) ? new Date(ev.at).toTimeString().slice(0, 8) : '';
    const d = el('div', 'm status qd'); d.textContent = '\u2713 answered'; if (hh) d.dataset.at = hh;
    d.title = ev.answers.map((x) => (x.q ? x.q + ' \u2192 ' : '') + x.a).join('\n'); return d;
  }
  function chatAppend(ev) {
    if (!chatLs) return; if (ev.t === 'status' && ev.closed) { if (chatEs) { chatEs.close(); chatEs = null; } dropConvo(chatUi.cur); return; } // closed (here or in another tab): leave it
    if (ev.t === 'status' && ev.reset) { chatLs.innerHTML = ''; chatAtBottom = true; snForget(chatUi.cur, Date.parse(ev.at)); return; } // /clear wipes the drawer transcript and the batch's pins: live, and on replay so a reload stays cleared
    if (ev.t === 'result' && ev.ok && !chatLs.firstElementChild) return; // the /clear turn's 'turn done' would be the only thing left on the blank slate
    let node = null;
    if (ev.t === 'user') {
      const locked = lockQuestions(ev.text), pend = chatAnsPending && chatAnsPending.isConnected; chatAnsPending = null;
      if (Array.isArray(ev.answers) && ev.answers.length && (locked || pend) && !(ev.pins && ev.pins.count) && !(ev.images && ev.images.length)) node = answeredLine(ev);
    }
    node = node || chatLine(ev); if (!node) return;
    if (ev.t === 'tool_error') { const last = [...chatLs.querySelectorAll('.m.tool:not(.err)')].pop(); if (last) last.classList.add('failed'); } // the failed call's dot turns red
    // A recap closes the stretch of work, so the transcript ends on it: the 'turn done' line that
    // follows one is noise. A failed turn still gets its row.
    if (ev.t === 'result' && ev.ok) { const kids = chatLs.lastElementChild ? chatLs.lastElementChild.children : null; if (kids && kids.length && kids[kids.length - 1].classList.contains('rc')) return; }
    chatLs.appendChild(node); recapSync(); if (chatAtBottom) chatLs.scrollTop = chatLs.scrollHeight;
  }
  // A recap says where the work stands *now*, so only the last one is worth reading: scrolling up a
  // long conversation should not wade through five of them. Older ones drop out of view (they stay in
  // the transcript), and a message that was nothing but a recap goes with them.
  function recapSync() {
    if (!chatLs) return;
    const all = [...chatLs.querySelectorAll('.rc')];
    all.forEach((rc, i) => {
      const old = i < all.length - 1;
      rc.classList.toggle('old', old);
      const m = rc.closest('.m');
      if (!m) return;
      const solo = !m.textContent.replace(rc.textContent, '').trim();
      m.classList.toggle('rc-solo', solo);
      m.classList.toggle('rc-only', old && solo);
    });
  }
  // Stopping lasts from the click (or the server's `stopping` line) until the worker has gone: the header says so and
  // the button spins, whatever status lines pass in between. A settled state or another conversation ends it.
  let chatStopping = false, chatState = null, chatStateEv = null;
  function stopSync() {
    if (!chatStopBtn) return;
    chatStopBtn.classList.toggle('stopping', chatStopping);
    chatStopBtn.setAttribute('aria-label', chatStopping ? 'Stopping the worker \u2014 click again to kill it now' : 'Stop the worker');
    chatStopBtn.title = chatStopping ? 'Stopping\u2026 click again to kill the worker now' : 'Stop \u2014 cancel what the worker is doing and end its process (your next message resumes the same session)';
  }
  function chatStatus(state, ev) {
    if (!chatSt) return;
    if (ev && ev.stopping) chatStopping = true;
    if (!state || state === 'exited' || state === 'error' || state === 'connecting' || (state === 'idle' && chatState !== 'idle' && !(ev && ev.stopping))) chatStopping = false; // idle only as a change: a Stop clicked while idle keeps its look until the exit
    chatState = state; chatStateEv = ev || null;
    const map = { connecting: 'connecting…', starting: ev && ev.resume ? 'resuming worker…' : 'starting worker…', working: 'working…', idle: 'idle — your turn', exited: 'worker exited · a message resumes it', error: 'worker error', disconnected: 'stream lost — retrying', restarting: 'restarting the server\u2026' };
    chatSt.textContent = chatStopping ? 'stopping\u2026' : state ? map[state] || state : '';
    chatSt.className = 'dr-chat-st ' + (chatStopping ? 'stopping' : state || '');
    if (chatStopBtn) chatStopBtn.style.display = state === 'working' || state === 'idle' || state === 'starting' ? '' : 'none';
    if (chatTermBtn) chatTermBtn.style.display = state ? '' : 'none';
    stopSync();
  }
  // Stop: the look changes on the click, before the server answers. The server interrupts the turn in flight and ends
  // the process; a second click while that is under way kills it outright. A failed request puts the button back.
  async function stopConvo() {
    const id = chatUi.cur; if (!id) return;
    chatStopping = true; chatStatus(chatState, chatStateEv);
    try {
      const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(id) + '/stop', { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error([j.error, j.hint].filter(Boolean).join(' \u2014 ') || 'HTTP ' + r.status);
      if (j.stop === 'none' && chatUi.cur === id) { chatStopping = false; chatStatus(chatState, null); } // nothing was running: the stream's next status settles the header
    } catch (e) {
      if (chatUi.cur === id) { chatStopping = false; chatStatus(chatState, null); }
      chatAppend({ t: 'error', text: 'Stop failed \u2014 ' + (e && e.message ? e.message : e), at: new Date().toISOString() });
    }
  }
  const convoParts = (c) => { let path = c.page; try { path = new URL(c.page).pathname; } catch (e) {} const t = new Date(c.startedAt || c.lastAt); const hh = isNaN(t) ? '' : t.toTimeString().slice(0, 5); if (c.kind === 'update' && c.update) return { lb: `${hh} \u2191 pinpoint ${c.update.from} \u2192 ${c.update.to}`, pins: 'update', st: String(c.state || '') }; return { lb: `${hh} ${path}`, pins: c.pins ? c.pins + ' pin' + (c.pins === 1 ? '' : 's') : 'note', st: String(c.state || '') }; };
  // How long an idle conversation has before the server closes it (worker.idleMinutes). The countdown
  // is the client's own arithmetic off the row's lastAt, so it ticks without polling; it is an estimate,
  // since the worker is asked for a recap first and that turn takes its own time.
  const IDLE_MS = Math.max(0, Number(BRAND.idleMinutes) || 0) * 60_000;
  const leftMs = (c) => (IDLE_MS && c && c.state === 'idle' && c.lastAt ? Date.parse(c.lastAt) + IDLE_MS - Date.now() : NaN);
  const leftTxt = (ms) => (!isFinite(ms) ? '' : ms <= 0 ? 'now' : ms < 60_000 ? Math.ceil(ms / 1000) + 's' : Math.ceil(ms / 60_000) + 'm');
  const CD_TIP = 'Closes itself when this runs out' + (BRAND.recapOnIdle === false ? '' : ' — it is asked for a recap first') + '; any message resets it';
  const convoHtml = (c) => { const p = convoParts(c), nm = chatUi.names && chatUi.names[c.id]; return `<span class="lb"${nm ? ` title="${esc(p.lb)}"` : ''}>${esc(nm || p.lb)} &middot; ${esc(p.pins)}</span><span class="st ${esc(p.st)}"${c.state === 'idle' ? ` title="${esc(CD_TIP)}"` : ''}>${esc(p.st)}</span><span class="cd" data-cd="${esc(c.id)}">${esc(leftTxt(leftMs(c)))}</span>`; };
  let cdTimer = null;
  const CLOSE_TIP = 'Close this conversation: ends its worker if running and removes it from this list (the transcript stays on disk)';
  const newConvoHtml = () => `<span class="lb">${chatConvos.length ? 'New conversation&#8230;' : 'No worker yet &#8212; type below to start one'}</span>`;
  function fillConvos() {
    if (!chatSel) return;
    const sig = JSON.stringify(chatConvos.map((c) => [c.id, c.state]));
    if (chatSel.dataset.sig !== sig) {
      chatSel.dataset.sig = sig; chatSel._menu.innerHTML = '';
      const it0 = el('div', 'it new' + (chatConvos.length ? '' : ' dis'), '<span class="ck"></span>' + newConvoHtml()); it0.dataset.id = ''; it0.setAttribute('role', 'option'); chatSel._menu.append(it0);
      chatConvos.forEach((c) => { const it = el('div', 'it', '<span class="ck"></span>' + convoHtml(c) + '<button class="rn" type="button" title="Rename this conversation (just a local label)">&#9998;</button><button class="cl" type="button" title="' + CLOSE_TIP + '">&times;</button>'); it.dataset.id = c.id; it.setAttribute('role', 'option'); chatSel._menu.append(it); });
    }
    selSync();
  }
  // The rows are only rebuilt when a conversation changes state, so the countdown is ticked in place.
  function cdSync() {
    if (!chatSel || !chatOpen) return; // a closed drawer has nothing to tick
    chatSel.querySelectorAll('.cd').forEach((s) => { s.textContent = leftTxt(leftMs(chatConvos.find((c) => c.id === s.dataset.cd))); });
  }
  // Mirror the current conversation onto the trigger and the menu's check mark.
  function selSync() {
    if (!chatSel) return;
    if (!cdTimer) cdTimer = setInterval(cdSync, 10_000);
    const cur = chatUi.cur ? chatConvos.find((c) => c.id === chatUi.cur) : null;
    chatSel._tg.innerHTML = (cur ? convoHtml(cur) : newConvoHtml()) + '<i class="chev"></i>';
    chatSel._menu.querySelectorAll('.it').forEach((it) => { const on = (it.dataset.id || '') === (cur ? cur.id : ''); it.setAttribute('aria-selected', String(on)); it.querySelector('.ck').innerHTML = on ? '&#10003;' : ''; });
  }
  // The pill mirrors the preference; the open conversation is switched server-side (its worker
  // restarts on the new model, resuming the same Claude session, so no context is lost).
  function modelSync() {
    if (!chatModel) return;
    const cur = modelPref();
    chatModel._tg.innerHTML = '<span class="lb">' + esc(modelInUse(cur)) + '</span><i class="chev"></i>';
    chatModel._tg.title = 'Model the worker runs — ' + modelInUse(cur) + (cur ? ' (claude --model ' + cur + ')' : liveModel ? ' (the claude binary\'s own default — ' + liveModel + ')' : ' (the claude binary\'s own default)');
    chatModel._menu.querySelectorAll('.it').forEach((it) => { const id = it.dataset.model || '', on = id === cur; it.setAttribute('aria-selected', String(on)); it.querySelector('.ck').innerHTML = on ? '&#10003;' : ''; const d = id ? null : it.querySelector('.d'); if (d) d.textContent = liveModel ? 'running ' + prettyModel(liveModel) : DEFAULT_NOTE; });
  }
  function effortSync() {
    if (!chatEffort) return;
    const cur = effortPref();
    chatEffort._tg.innerHTML = '<span class="lb">' + esc(effortLabel(cur)) + '</span><i class="chev"></i>';
    chatEffort._tg.title = cur ? 'How hard the worker thinks — ' + effortLabel(cur) + ' (claude --effort ' + cur + ')' : 'How hard the worker thinks — whatever claude does on its own';
    chatEffort.classList.toggle('set', Boolean(cur));
    chatEffort._menu.querySelectorAll('.it').forEach((it) => { const on = (it.dataset.effort || '') === cur; it.setAttribute('aria-selected', String(on)); it.querySelector('.ck').innerHTML = on ? '&#10003;' : ''; });
  }
  // Same deal as the model: the running process keeps the effort it was spawned with, so the switch
  // lands on the next one — which resumes the same session.
  async function pickEffort(id) {
    setEffortPref(id); effortSync();
    if (!chatOpen || !chatUi.cur) return;
    try {
      const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(chatUi.cur) + '/effort', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ effort: id }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status === 404 ? 'this pinpoint server predates the effort picker; restart it to enable it' : ([j.error, j.hint].filter(Boolean).join(' \u2014 ') || 'HTTP ' + r.status));
    } catch (e) { chatAppend({ t: 'error', text: 'Could not set the effort: ' + (e && e.message ? e.message : e), at: new Date().toISOString() }); }
  }
  async function pickModel(id) {
    setModelPref(id); modelSync(); if (modelLine) modelLine();
    if (!chatOpen || !chatUi.cur) return; // from the panel the pick just rides along with Send; only the open drawer switches a conversation in place
    try {
      const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(chatUi.cur) + '/model', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: id }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status === 404 ? 'this pinpoint server predates the model picker; restart it to enable it' : ([j.error, j.hint].filter(Boolean).join(' \u2014 ') || 'HTTP ' + r.status));
      loadConvos();
    } catch (e) { chatAppend({ t: 'error', text: 'Model switch failed \u2014 ' + (e && e.message ? e.message : e), at: new Date().toISOString() }); }
  }
  // Inline rename of a menu row: Enter or blur saves, Esc cancels, empty clears it. Names are a per-browser label (chatUi) for tracking only.
  function renameConvo(it) {
    const id = it.dataset.id, c = chatConvos.find((x) => x.id === id); if (!c) return;
    const lb = it.querySelector('.lb'), inp = el('input', 'rn-in'); inp.type = 'text'; inp.maxLength = 60; inp.value = (chatUi.names && chatUi.names[id]) || ''; inp.placeholder = convoParts(c).lb; inp.setAttribute('aria-label', 'Conversation name');
    let done = false;
    const finish = (save) => { if (done) return; done = true; chatRenameKey = null; if (save) { const v = inp.value.trim(); chatUi.names = chatUi.names || {}; if (v) chatUi.names[id] = v; else delete chatUi.names[id]; chatSave(); } chatSel.dataset.sig = ''; fillConvos(); };
    chatRenameKey = (e) => { if (e.key !== 'Enter' && e.key !== 'Escape') return false; e.preventDefault(); e.stopPropagation(); finish(e.key === 'Enter'); return true; };
    inp.addEventListener('blur', () => finish(true));
    lb.replaceChildren(inp); inp.focus(); inp.select();
  }
  // Close a conversation from the menu: the server ends its worker (if running) and drops it from the list; the transcript stays on disk.
  // A running worker wants a second click within 3s ("stop?") so a stray click cannot end work in flight.
  async function closeConvo(it, btn) {
    const id = it.dataset.id, c = chatConvos.find((x) => x.id === id); if (!c) return;
    if ((c.state === 'working' || c.state === 'starting') && !btn.classList.contains('arm')) {
      btn.classList.add('arm'); btn.textContent = 'stop?'; btn.title = 'Click again to end this worker and close the conversation';
      setTimeout(() => { btn.classList.remove('arm'); btn.innerHTML = '&times;'; btn.title = CLOSE_TIP; }, 3000); return;
    }
    btn.disabled = true;
    try {
      const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(id) + '/close', { method: 'POST' });
      if (!r.ok) throw new Error(r.status === 404 ? 'this pinpoint server predates Close; restart it to enable it' : 'HTTP ' + r.status);
      dropConvo(id);
    } catch (e) { btn.disabled = false; chatAppend({ t: 'error', text: 'Close failed: ' + (e && e.message ? e.message : e), at: new Date().toISOString() }); }
  }
  // Continue in a terminal: copy `cd <root> && claude --resume <session>` to the clipboard (synchronously, inside the
  // click, so Safari allows it) and tell the server to end the worker; the handoff card the server posts into the
  // transcript is the confirmation (the progress stack's toasts hide while the drawer is open). The root comes from
  // /api/health (fetched when the drawer is built); the session id rides on each /api/chat row.
  let chatRoot = '';
  let chatUpdating = null, chatPid = 0; // the update conversation in progress (health.updating), and the server pid so a restart is noticed
  // The version at the drawer's foot: the prelude's on load, then whatever /api/health says — a restarted server
  // names its new version there before the page is reloaded (the overlay itself stays the one that loaded).
  let chatVersion = BRAND.version ? String(BRAND.version) : '';
  const verSync = () => { const v = chatEl && chatEl._ver; if (!v) return; v.textContent = chatVersion ? 'pinpoint ' + chatVersion : ''; v.title = chatVersion ? 'pinpoint-live ' + chatVersion + ' \u2014 the server this drawer talks to. Click to check for updates' : ''; };
  const loadRoot = () => fetch(API + '/api/health').then((r) => r.json()).then((h) => { if (h && h.root) chatRoot = String(h.root); chatUpdate = h && h.update && h.update.available ? h.update : null; chatUpdating = h && h.updating ? String(h.updating) : null; chatPid = h && h.pid ? Number(h.pid) : 0; if (h && h.version && String(h.version) !== chatVersion) { chatVersion = String(h.version); verSync(); } updSync(); }).catch(() => {});
  // Newer pinpoint available? The server checks its package repo's tags (on start, every 4 hours, and on every worker
  // spawn or resume) and reports on /api/health and the prelude; the open drawer re-reads health with its conversation
  // poll, so the update pill shows up shortly after the spawn that found it.
  let chatUpdate = BRAND.update && BRAND.update.available ? BRAND.update : null;
  const UPD_KEY = BRAND.key + ':updDismissed'; // latest version the user dismissed with the pill's x: the pill stays hidden until a newer one shows up (an update in progress too: its conversation is still in the picker)
  const updSync = () => { const w = chatEl && chatEl._upd; if (!w) return; let seen = null; try { seen = localStorage.getItem(UPD_KEY); } catch (e) {} const show = !!chatUpdate && seen !== chatUpdate.latest; w.style.display = show ? '' : 'none'; if (!show) return; if (chatUpdating) { w._t.textContent = 'updating to ' + chatUpdate.latest + '\u2026'; w._go.title = 'A headless worker is installing pinpoint ' + chatUpdate.latest + ' \u2014 click to watch it'; return; } w._t.textContent = 'pinpoint ' + chatUpdate.latest + ' \u00b7 update'; w._go.title = 'Newer pinpoint: ' + chatUpdate.current + ' \u2192 ' + chatUpdate.latest + '. Click to update: a headless worker runs ' + chatUpdate.command + ', the server restarts on the new version, and the conversation ends with what changed.'; };
  // The version label forces a tag check (POST /api/update/check) and shows the outcome for a few seconds. A newer
  // version clears that version's dismissal, so the pill comes back: the reviewer just asked for it.
  let verBusy = false;
  async function checkUpdateNow() {
    const v = chatEl && chatEl._ver; if (!v || verBusy) return;
    verBusy = true; v.textContent = 'checking for updates\u2026'; v.title = '';
    let said = 'check failed', why = '';
    try {
      const r = await fetch(API + '/api/update/check', { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (r.status === 404) { said = 'restart server'; why = 'this pinpoint server predates the update check; restart it to enable it'; }
      else if (!r.ok) { if (r.status === 409) said = 'checks off'; why = [j.error, j.hint].filter(Boolean).join(' \u2014 ') || 'HTTP ' + r.status; }
      else { chatUpdate = j.update && j.update.available ? j.update : null; if (chatUpdate) { try { localStorage.removeItem(UPD_KEY); } catch (e) {} } updSync(); said = chatUpdate ? chatUpdate.latest + ' available' : 'up to date'; }
    } catch (e) { why = e && e.message ? e.message : String(e); }
    v.textContent = (chatVersion ? 'pinpoint ' + chatVersion + ' \u00b7 ' : '') + said; v.title = why;
    setTimeout(() => { verBusy = false; verSync(); }, 4000);
  }
  const shq = (s) => (/^[\w./-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");
  const clipWrite = (text) => { const fb = () => { const ta = document.createElement('textarea'); ta.value = text; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch (err) {} ta.remove(); return ok; }; return navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text).then(() => true, () => fb()) : Promise.resolve(fb()); };
  async function handoffConvo() {
    const id = chatUi.cur; if (!id || !chatTermBtn) return;
    const c = chatConvos.find((x) => x.id === id);
    const local = c && c.session && chatRoot ? 'cd ' + shq(chatRoot) + ' && claude --resume ' + c.session : '';
    const copying = local ? clipWrite(local) : Promise.resolve(false); // started inside the click gesture
    chatTermBtn.disabled = true;
    try {
      const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(id) + '/handoff', { method: 'POST' });
      if (!r.ok) throw new Error(r.status === 404 ? 'this pinpoint server predates Continue in terminal; restart it to enable it' : 'HTTP ' + r.status);
      const j = await r.json().catch(() => ({}));
      let ok = await copying;
      if (!ok && j.command) ok = await clipWrite(j.command); // no local command (older server row): try the server's, gesture permitting
      if (!ok) chatAppend({ t: 'error', text: 'Could not copy the resume command — run this yourself:\n' + (j.command || local || '(no resume command)'), at: new Date().toISOString() });
    } catch (e) { chatAppend({ t: 'error', text: 'Handoff failed: ' + (e && e.message ? e.message : e), at: new Date().toISOString() }); }
    chatTermBtn.disabled = false;
  }
  // The old server is handing over to the one it just installed and its stream is about to close. Rather than let
  // the EventSource retry into a second replay on top of the transcript, drop it, wait for a new pid on /api/health,
  // then reopen the conversation (a clean replay) with a closing note, and re-read the update (gone with the new version).
  let chatNote = null;
  function awaitRestart(id, ev) {
    if (chatEs) { chatEs.close(); chatEs = null; }
    chatStatus('restarting'); chatUpdating = null;
    const was = chatPid, t0 = Date.now();
    const tick = () => {
      if (chatUi.cur !== id || !chatOpen) return;
      fetch(API + '/api/health').then((r) => r.json()).then((h) => {
        if (!(h && h.ok && h.pid && h.pid !== was)) throw new Error('old');
        chatNote = { t: 'status', note: true, text: 'pinpoint ' + (h.version || ev.to || '') + ' is running \u2014 reload the page to load its overlay', at: new Date().toISOString() };
        loadRoot(); loadConvos().then(() => selectConvo(id));
      }).catch(() => {
        if (Date.now() - t0 < 90000) { setTimeout(tick, 1000); return; }
        chatStatus('disconnected');
        chatAppend({ t: 'error', text: 'The server did not come back after the restart. Start one: PINPOINT_DETACHED=1 PINPOINT_ROLE=http nohup bun run pinpoint serve > .docs/pinpoint/server.log 2>&1 & disown', at: new Date().toISOString() });
      });
    };
    setTimeout(tick, 1000);
  }
  // Forget a closed conversation locally: out of the list, and back to "New conversation" if it was the open one.
  function dropConvo(id) { chatConvos = chatConvos.filter((x) => x.id !== id); if (chatUi.cur === id) selectConvo(null); if (chatSel) chatSel.dataset.sig = ''; fillConvos(); }
  async function loadConvos() { try { const r = await fetch(API + BRAND.chat); chatConvos = r.ok ? await r.json() : []; } catch (e) { chatConvos = []; } fillConvos(); }
  function selectConvo(id) {
    if (chatEs) { chatEs.close(); chatEs = null; }
    liveModel = ''; // re-learned from this conversation's own "ready" event on replay
    chatUi.cur = id || null; chatSave(); if (AUTO_WORKER) refreshConvoTarget();
    const row = id ? chatConvos.find((c) => c.id === id) : null; // the pill names the model in use here
    if (row && typeof row.model === 'string' && row.model !== modelPref()) { setModelPref(row.model); if (modelLine) modelLine(); }
    if (row && typeof row.effort === 'string' && row.effort !== effortPref()) setEffortPref(row.effort);
    modelSync(); effortSync();
    if (!chatLs) return;
    chatLs.innerHTML = ''; chatAtBottom = true; selSync();
    if (!id) { chatStatus(null); chatAppend({ t: 'error', text: '' }); chatLs.innerHTML = ''; const d = el('div', 'm status'); d.innerHTML = 'A message here starts a new worker for this page (sent as a general note). Pins you place while the drawer is open are listed above the box and go out with it.'; chatLs.append(d); return; }
    chatStatus('connecting');
    chatEs = new EventSource(API + BRAND.chat + '/' + encodeURIComponent(id) + '/events');
    let live = false; // false through the replay, true after its sync: only a live hand-over is followed, not its echo
    chatEs.onmessage = (e) => {
      let ev; try { ev = JSON.parse(e.data); } catch (err) { return; }
      if (ev.ready && ev.model && String(ev.model) !== liveModel) { liveModel = String(ev.model); modelSync(); if (modelLine) modelLine(); }
      if (ev.t === 'sync') { live = true; if (chatNote) { const nt = chatNote; chatNote = null; setTimeout(() => chatAppend(nt), 0); } } // replay is over; a note held for after it goes last
      if (ev.t === 'status' && ev.restarting && live) { chatAppend(ev); awaitRestart(id, ev); return; } // the stream is about to drop with the old server
      if (ev.t === 'status' || ev.t === 'sync') { chatStatus(ev.state, ev); if (ev.t === 'status') loadConvos(); }
      chatAppend(ev);
    };
    chatEs.onerror = () => chatStatus('disconnected');
  }
  // Submit sends every step's answer in one message. One question: the choice and/or the typed text (text on
  // its own line). Several: one "question \u2192 answer" line per step, typed text after " \u00b7 " or as the answer.
  async function chatAnswer(qa) {
    if (!chatUi.cur || !qa || qa.classList.contains('answered')) return;
    const steps = [...qa.querySelectorAll('.qstep')], answers = steps.map(stepAnswer);
    const missing = answers.findIndex((a) => !a.choice && !a.typed);
    if (missing >= 0) { steps.forEach((x, i) => x.classList.toggle('on', i === missing)); stepSync(qa); const inp = steps[missing].querySelector('.qi'); if (inp) inp.focus(); return; }
    const text = steps.length === 1 ? [answers[0].choice, answers[0].typed].filter(Boolean).join('\n')
      : steps.map((x, i) => (x.dataset.q || 'Q' + (i + 1)) + ' \u2192 ' + (answers[i].choice ? answers[i].choice + (answers[i].typed ? ' \u00b7 ' + answers[i].typed : '') : answers[i].typed)).join('\n');
    const slots = steps.map((x, i) => answers[i].typed ? x.querySelector('.qf') : null).filter(Boolean);
    const pairs = steps.map((x, i) => ({ q: x.dataset.q || (steps.length > 1 ? 'Q' + (i + 1) : ''), a: [answers[i].choice, answers[i].typed].filter(Boolean).join(steps.length === 1 ? '\n' : ' \u00b7 ') })); // tags the transcript line: the card stays the record
    qa.classList.add('answered'); slots.forEach((f) => f.classList.add('on')); chatAnsPending = qa;
    try {
      const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(chatUi.cur), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, answers: pairs }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error([j.error, j.hint].filter(Boolean).join(' \u2014 ') || String(r.status));
    } catch (e) { if (chatAnsPending === qa) chatAnsPending = null; qa.classList.remove('answered'); slots.forEach((f) => f.classList.remove('on')); chatAppend({ t: 'error', text: 'Send failed \u2014 ' + (e && e.message ? e.message : e), at: new Date().toISOString() }); }
  }
  async function chatSubmit() {
    if (!chatTa) return;
    const text = (chatTa.value || '').trim(), pins = state.pins.slice(); if (!text && !chatFiles.length && !pins.length) return;
    const images = chatFiles.map(({ name, type, data }) => ({ name, type, data })), keep = chatFiles; chatFiles = []; renderAtt();
    chatTa.value = ''; chatSendBtn.disabled = true;
    // Pending panel pins ride along: appended to the open conversation's batch (numbered on from its
    // originals) or, with no conversation, as the pins of the new batch. Cleared only once the server has them.
    const consumePins = () => { if (pins.length) { state.pins = []; save(); closePop(); } };
    try {
      if (chatUi.cur) {
        const r = await fetch(API + BRAND.chat + '/' + encodeURIComponent(chatUi.cur), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, images, pins, page: location.href, model: modelPref(), effort: effortPref() }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error([j.error, j.hint].filter(Boolean).join(' — ') || String(r.status));
        if (pins.length) {
          if (Number(j.total) > 0) { consumePins(); snRetrack(chatUi.cur, Number(j.total)); }
          else chatAppend({ t: 'error', text: 'Message sent, but this pinpoint server ignored the pins — restart it (they are still listed above).', at: new Date().toISOString() });
        }
      } else {
        const body = { page: location.href, title: document.title, viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio }, state: appState(), general: text || (pins.length ? '' : 'See the attached screenshot.'), pins, images, to: 'worker', model: modelPref(), effort: effortPref() };
        const r = await fetch(API + BRAND.api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error([j.error, j.hint].filter(Boolean).join(' — ') || String(r.status));
        consumePins();
        const b = { id: j.id, total: pins.length, page: location.pathname, at: Date.now() }; snBatches.push(b); snSave(); if (pins.length && snHidden) snSetHidden(false); snTrack(b);
        await loadConvos(); selectConvo(j.id);
      }
    } catch (e) { chatAppend({ t: 'error', text: 'Send failed — ' + (e && e.message ? e.message : e), at: new Date().toISOString() }); chatTa.value = text; chatFiles = keep; renderAtt(); }
    finally { chatSendBtn.disabled = false; chatTa.focus(); }
  }
  function openChat(id) {
    if (!BRAND.chat) return;
    buildChat();
    if (chatOpen) { if (id && id !== chatUi.cur) selectConvo(id); chatApply(); return; }
    void chatEl.offsetWidth; // flush the closed frame so a first open still slides in
    chatOpen = true; chatSyncCfg(false);
    chatEl.classList.add('on'); chatApply(); pApply();
    if (chatEl._dot) { chatEl._dot.classList.toggle('on', state.on); chatEl._ann.classList.toggle('on', state.on); }
    loadConvos().then(() => {
      const has = (x) => Boolean(x) && chatConvos.some((c) => c.id === x);
      const want = has(id) ? id : has(chatUi.cur) ? chatUi.cur : chatConvos[0] ? chatConvos[0].id : null; // a session-handled batch has no worker: fall back to the newest chat
      selectConvo(want);
    });
    if (chatPoll) clearInterval(chatPoll); chatPoll = setInterval(() => { loadConvos(); loadRoot(); }, 15000); // loadRoot: an update found by a spawn
    setTimeout(() => chatTa && chatTa.focus(), 60);
  }
  function closeChat() {
    if (!chatOpen) { chatSyncCfg(true); return; }
    chatOpen = false; chatSyncCfg(true);
    if (chatEl) { chatEl.classList.remove('on'); chatApply(); }
    if (chatEs) { chatEs.close(); chatEs = null; }
    if (chatPoll) { clearInterval(chatPoll); chatPoll = null; }
    pApply();
  }
  function toggleChat() { if (chatOpen) closeChat(); else openChat(); }
  function setChatSide(side) {
    if (chatMoving || side === chatSide()) return;
    clearTimeout(chatHoldT); chatHoldT = setTimeout(() => { chatHoldT = null; chatApply(); }, 1500);
    const go = () => {
      chatUi.side = side; chatSave();
      if (chatEl) { chatEl.classList.toggle('left', side === 'left'); chatEl.style.transition = 'none'; chatEl.style.transform = chatClosedTx(chatScale === 1 ? '' : `scale(${chatScale})`); void chatEl.offsetWidth; chatEl.style.transition = ''; } // park it past the new edge, untransitioned, so it slides in from there
      chatMoving = false; chatApply(); if (chatEl && chatEl._sideSync) chatEl._sideSync();
    };
    if (!chatOpen || !chatEl || matchMedia('(prefers-reduced-motion:reduce)').matches) { go(); return; }
    chatMoving = true; chatApply(); setTimeout(go, 230); // slide out on the current edge, then in on the other
  }

  buildPanel();
  render();
  if (BRAND.chat) {
    if (!ovSettings.items.chat) ovSettings.items.chat = { opacity: 1, mode: 'open', hidden: true }; // closed until first opened; remembered after that
    window.__overlayRegistry.register({
      id: 'chat', name: 'Chat', defaultMode: 'open',
      getEl: () => chatEl,
      place: () => {}, // edge-anchored, not draggable
      setOpacity: (idle, hov) => { chatOpacity = idle; chatHoverOpacity = hov; chatApply(); },
      setHidden: (h) => { if (h) closeChat(); else openChat(); },
      setLook: ({ size, blur }) => { chatScale = size || 1; chatBlur = blur; chatApply(); },
    });
  }
  dragOrClick(snHd, sn, (x2, y2) => { snUi.pos = { x: x2, y: y2 }; snUiSave(); snPlace(); }, () => snSetCollapsed(!snUi.collapsed));
  snReady = true; snApply(); snBatches.slice().forEach(snTrack); // resume progress cards for batches still in flight
  // track(id, total): adopt a batch some OTHER code on this page sent (the /flutter panel posts
  // its own batches) so the progress card polls it and the drawer can pick up its conversation.
  window.__designReview = { state, render, track: (id, total) => { const b = { id, total: Number(total) || 0, page: location.pathname, at: Date.now() }; snBatches.push(b); snSave(); if (snHidden) snSetHidden(false); snTrack(b); } };
})();
