// Shadow DOM styles (docs/08-widget.md §12, §13). Theming goes through the 16 `--askfolio-*`
// custom properties, which inherit through the shadow boundary; their defaults follow
// `prefers-color-scheme`. `.root` resets every inherited property (`all: initial`, which leaves
// custom properties alone), so host CSS reaches the widget only through those properties. Launcher
// and panel are `position: fixed`: opening the panel never shifts the host page.
//
// The AI disclosure (rule 13, docs/08 §10) is drawn with the colours of the assistant bubbles
// (`--askfolio-color-text` on `--askfolio-color-surface`) and a minimum font size, so no theme
// can hide it without hiding the answers too (S84 (d)).

const LIGHT =
  "--_bg:var(--askfolio-color-bg,#ffffff);--_surface:var(--askfolio-color-surface,#f4f4f5);" +
  "--_text:var(--askfolio-color-text,#18181b);--_muted:var(--askfolio-color-muted,#52525b);" +
  "--_border:var(--askfolio-color-border,#e4e4e7);--_accent:var(--askfolio-color-accent,#2563eb);" +
  "--_on-accent:var(--askfolio-color-accent-contrast,#ffffff);--_error:var(--askfolio-color-error,#b91c1c);";

const DARK =
  "--_bg:var(--askfolio-color-bg,#18181b);--_surface:var(--askfolio-color-surface,#27272a);" +
  "--_text:var(--askfolio-color-text,#f4f4f5);--_muted:var(--askfolio-color-muted,#a1a1aa);" +
  "--_border:var(--askfolio-color-border,#3f3f46);--_accent:var(--askfolio-color-accent,#60a5fa);" +
  "--_on-accent:var(--askfolio-color-accent-contrast,#18181b);--_error:var(--askfolio-color-error,#f87171);";

export const STYLES = `
.root{all:initial;${LIGHT}--_radius:var(--askfolio-radius,12px);--_shadow:var(--askfolio-shadow,0 8px 32px rgb(0 0 0 / 0.18));--_offset:var(--askfolio-offset,20px);--_z:var(--askfolio-z-index,2147483000);font-family:var(--askfolio-font-family,system-ui,sans-serif);font-size:max(12px,var(--askfolio-font-size,15px));line-height:1.45;color:var(--_text)}
@media (prefers-color-scheme:dark){.root{${DARK}}}
.root *{box-sizing:border-box}
[hidden]{display:none!important}
button{font:inherit;cursor:pointer;min-height:44px;min-width:44px;border-radius:8px}
button:disabled{cursor:default;opacity:.6}
a{color:var(--_accent)}
.launcher{position:fixed;right:var(--_offset);bottom:var(--_offset);z-index:var(--_z);width:56px;height:56px;border:0;border-radius:50%;background:var(--_accent);color:var(--_on-accent);box-shadow:var(--_shadow);display:grid;place-items:center;visibility:visible}
.launcher.muted{background:var(--_surface);color:var(--_muted);border:1px solid var(--_border)}
.launcher svg{width:26px;height:26px;fill:currentColor}
.panel{position:fixed;right:var(--_offset);bottom:var(--_offset);z-index:var(--_z);width:var(--askfolio-panel-width,400px);height:var(--askfolio-panel-height,min(640px,85vh));max-width:calc(100vw - 2 * var(--_offset));max-height:calc(100vh - 2 * var(--_offset));display:flex;flex-direction:column;background:var(--_bg);color:var(--_text);border:1px solid var(--_border);border-radius:var(--_radius);box-shadow:var(--_shadow);overflow:hidden;visibility:visible}
@media (max-width:480px){.panel{inset:0;width:auto;height:auto;max-width:none;max-height:none;border-radius:0}}
header{display:flex;align-items:flex-start;gap:4px;padding:10px 8px 8px 16px;border-bottom:1px solid var(--_border)}
.titles{flex:1;min-width:0}
h2{margin:6px 0 0;font-size:1.05em;font-weight:600}
.disclosure{display:block!important;visibility:visible!important;opacity:1!important;position:static!important;transform:none!important;clip-path:none!important;margin:4px 0 0!important;padding:2px 6px!important;font-size:max(12px,.85em)!important;color:var(--_text)!important;background:var(--_surface)!important;border-radius:4px}
.icon{background:none;border:0;color:var(--_muted);font-size:1.1em}
.scope{padding:6px 16px 0;color:var(--_muted);font-size:.85em}
.body{flex:1;display:flex;flex-direction:column;min-height:0}
.log{flex:1;overflow-y:auto;padding:12px 16px;display:flex;flex-direction:column;gap:10px}
.welcome p{margin:0}
.notice button,.challenge button{background:var(--_bg);color:var(--_accent);border:1px solid var(--_border);padding:6px 12px;text-align:left}
.msg{max-width:92%;padding:8px 12px;border-radius:var(--_radius);overflow-wrap:anywhere}
.visitor{align-self:flex-end;background:var(--_accent);color:var(--_on-accent);white-space:pre-wrap}
.assistant{align-self:flex-start;background:var(--_surface);color:var(--_text)}
.assistant>.content>:first-child{margin-top:0}.assistant>.content>:last-child{margin-bottom:0}
.assistant h3,.assistant h4,.assistant h5,.assistant h6{margin:.6em 0 .3em;font-size:1em}
.assistant p,.assistant ul,.assistant ol,.assistant blockquote,.assistant table,.assistant pre{margin:.4em 0}
.assistant ul,.assistant ol{padding-left:1.4em}
.assistant blockquote{border-left:3px solid var(--_border);padding-left:8px;margin-left:0}
.assistant table{border-collapse:collapse}.assistant th,.assistant td{border:1px solid var(--_border);padding:2px 6px}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}
pre{overflow-x:auto;background:var(--_bg);padding:8px;border-radius:6px}
.code{position:relative}.copy{position:absolute;top:4px;right:4px;background:var(--_surface);color:var(--_text);border:1px solid var(--_border);font-size:.8em}
.line,.interrupted{margin-top:6px;font-size:.85em;color:var(--_muted)}
.interrupted{color:var(--_error)}
.sources{margin-top:6px;font-size:.85em;color:var(--_muted)}
.sources summary{cursor:pointer;min-height:44px;display:flex;align-items:center}
.sources ul{margin:4px 0;padding-left:18px}
.project{border:1px solid var(--_border);border-radius:4px;padding:0 4px;font-size:.9em}
.more{background:none;border:0;color:var(--_accent);padding:0}
.divider{align-self:stretch;text-align:center;color:var(--_muted);font-size:.85em;border-top:1px solid var(--_border);padding-top:6px}
.status{padding:4px 16px;color:var(--_muted);font-size:.9em;display:flex;gap:8px;align-items:center;min-height:24px}
.dots{display:inline-flex;gap:3px}.dots i{width:6px;height:6px;border-radius:50%;background:currentColor;animation:askfolio-blink 1.2s infinite both}
.dots i:nth-child(2){animation-delay:.2s}.dots i:nth-child(3){animation-delay:.4s}
@keyframes askfolio-blink{0%,80%,100%{opacity:.25}40%{opacity:1}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
.notice{margin:8px 16px;padding:8px 12px;border-radius:8px;background:var(--_surface);display:flex;flex-direction:column;gap:6px;align-items:flex-start}
.notice.error{color:var(--_error)}
.usage{margin:4px 16px;font-size:.8em;color:var(--_muted)}.usage p{margin:0 0 4px}.meter{height:4px;border-radius:2px;background:var(--_border)}.meter i{display:block;height:100%;border-radius:2px;background:var(--_muted)}
.challenge{padding:0 16px}
.challenge p{margin:4px 0;color:var(--_error)}
.privacy{margin:4px 16px;font-size:.8em;color:var(--_muted)}
.inline-error{margin:0 16px;font-size:.85em;color:var(--_error)}
form{display:flex;gap:8px;padding:8px 12px 12px;border-top:1px solid var(--_border);align-items:flex-end}
.field{flex:1;display:flex;flex-direction:column;gap:2px}
textarea,input{width:100%;min-height:44px;font:inherit;color:var(--_text);background:var(--_bg);border:1px solid var(--_muted);border-radius:8px;padding:10px}
textarea{resize:none;max-height:120px}
::placeholder{color:var(--_muted);opacity:1}
:focus-visible{outline:2px solid var(--_accent);outline-offset:2px}
.counter{align-self:flex-end;font-size:.75em;color:var(--_muted)}
.counter.over{color:var(--_error)}
.send{background:var(--_accent);color:var(--_on-accent);border:0;padding:0 14px}
.bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 8px 0 0}
.link{background:none;border:0;color:var(--_accent);text-decoration:underline;padding:0 8px;font-size:.85em}
.offer{flex:1;overflow-y:auto;padding:8px 16px 16px;display:flex;flex-direction:column;gap:8px}
.offer>*,.offer-form>*{margin:0}
.offer .link{align-self:flex-start;padding:0}
.offer h3{font-size:1em;margin:0}
.offer .inline-error{margin:0}
.offer .notice,.offer .challenge,.offer .status{margin:0;padding-left:0;padding-right:0}
.offer-form{display:flex;flex-direction:column;align-items:stretch;gap:6px;padding:0;border:0}
.offer-form textarea{max-height:none;min-height:120px}
.offer-form .send{align-self:flex-end;min-width:96px}
.file{display:flex;align-items:center;gap:8px;overflow-wrap:anywhere}
.note,.disclaimer{padding:8px 10px;border-left:3px solid var(--_accent);background:var(--_surface);border-radius:4px;font-size:.85em}
.result:focus{outline:none}
.report{display:flex;flex-direction:column;gap:6px}
.report>*,.report li p{margin:0}
.report ul{margin:0;padding-left:1.2em}
.truncated{color:var(--_muted);font-size:.85em}
.rows{list-style:none;padding:0!important;display:flex;flex-direction:column;gap:6px}
.row{background:var(--_surface);border-radius:8px;padding:8px 10px}
.requirement{font-weight:600}
.tags{display:flex;gap:6px;flex-wrap:wrap;font-size:.85em}
.tag,.badge{border:1px solid currentColor;border-radius:999px;padding:0 8px}
.badge.strong{color:var(--_accent)}
.badge.none,.badge.unknown{color:var(--_muted)}
.row h4{margin:6px 0 2px;font-size:.85em;color:var(--_muted)}
.files{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85em;color:var(--_muted)}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`;
