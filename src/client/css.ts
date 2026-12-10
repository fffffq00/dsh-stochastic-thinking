/**
 * Stylesheet of the plugin, injected once per document and keyed by
 * `data-plugin-css` so a second mount cannot duplicate it.
 */

const CSS = `
.dsh-st-pill{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:1;cursor:pointer;user-select:none;font-family:inherit;box-sizing:border-box;font-weight:inherit;text-align:left;-webkit-appearance:none;appearance:none;margin:0}
.dsh-st-pill:hover{background:var(--dsw-alias-fill-secondary,rgba(127,127,127,.12))}
.dsh-st-pill[data-think="true"]{color:var(--dsw-alias-label-primary,inherit)}
.dsh-st-pill .dsh-st-dot{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.55}
.dsh-st-pill[data-think="true"] .dsh-st-dot{opacity:1;background:var(--dsw-alias-accent,#4b7bec)}
.dsh-st-pill[data-mode="stochastic"][data-think="true"] .dsh-st-dot{background:#b07cff}
.dsh-st-pill .dsh-st-pct{opacity:.6;font-variant-numeric:tabular-nums}
.dsh-st-card{display:flex;flex-direction:column;gap:10px;padding:4px 0}
.dsh-st-card .dsh-st-desc{margin:0;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:12px}
.dsh-st-card .dsh-st-hint{color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:12px}
.dsh-st-stats{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.dsh-st-chip{display:inline-flex;gap:4px;align-items:baseline;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-fill-secondary,rgba(127,127,127,.12));font-size:12px;font-variant-numeric:tabular-nums}
.dsh-st-chip b{font-weight:600}
.dsh-st-btn{border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.3));background:transparent;color:inherit;border-radius:6px;padding:2px 10px;font-size:12px;cursor:pointer;font-family:inherit}
.dsh-st-btn:hover{background:var(--dsw-alias-fill-secondary,rgba(127,127,127,.12))}
.dsh-st-err{color:var(--dsw-alias-danger,#e5484d);font-size:12px}
.dsh-st-rowline{display:grid;grid-template-columns:64px 1fr 46px;align-items:center;gap:8px}
.dsh-st-rowline .dsh-st-tiername{font-weight:600}
.dsh-st-rowline input[type="range"]{width:100%}
.dsh-st-rowline .dsh-st-pct{text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dsh-st-rowline[data-active="true"] .dsh-st-tiername{color:#b07cff}
.dsh-st-option{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:6px 8px;border-radius:6px;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left}
.dsh-st-option:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-st-option .dsh-st-optionlabel{display:inline-flex;align-items:center;gap:6px}
.dsh-st-option .dsh-st-check{font-variant-numeric:tabular-nums}
.dsh-st-optionrow{display:flex;align-items:center;gap:4px;width:100%}
.dsh-st-optionrow .dsh-st-option{flex:1 1 auto}
.dsh-st-optionrow[data-selected="true"] .dsh-st-option{color:#b07cff}
.dsh-st-expand{flex:0 0 auto;width:24px;height:24px;border-radius:6px;border:1px solid transparent;background:transparent;color:inherit;cursor:pointer;font-family:inherit;font-size:12px;line-height:1}
.dsh-st-expand:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));border-color:var(--dsw-alias-border-secondary,rgba(127,127,127,.3))}
.dsh-st-label{display:inline-flex;align-items:baseline;gap:0}
.dsh-st-suffix{color:#b07cff;white-space:nowrap}
.dsh-st-suffix[data-placement="option"]{opacity:.85}
.dsh-st-seat-root{position:relative;display:inline-flex;min-width:0}
.dsh-st-seat-trigger{display:inline-flex;align-items:center;gap:6px;height:22px;max-width:100%;padding:0 6px;border-radius:var(--dsw-radius-sm,6px);border:1px solid transparent;background:transparent;color:inherit;font:inherit;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:1;cursor:pointer;user-select:none;min-width:0}
.dsh-st-seat-trigger:hover{background:var(--dsw-alias-fill-secondary,rgba(127,127,127,.12))}
.dsh-st-seat-trigger:disabled{opacity:.55;cursor:default}
.dsh-st-seat-triggerlabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.dsh-st-seat-triggereffort{color:var(--dsw-alias-label-tertiary,#8a8a8a);white-space:nowrap}
.dsh-st-seat-menu{position:absolute;left:0;bottom:calc(100% + 6px);z-index:61;min-width:260px;max-width:340px;max-height:60vh;overflow:auto;padding:6px;border-radius:10px;background:var(--dsw-alias-bg-elevated,#fff);color:inherit;border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.3));box-shadow:0 8px 28px rgba(0,0,0,.18);font-size:12px;display:flex;flex-direction:column;gap:4px}
.dsh-st-seat-cell{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left}
.dsh-st-seat-cell:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-st-seat-celllabel{color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dsh-st-seat-cellvalue{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-st-seat-back{align-self:flex-start;padding:4px 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#8a8a8a);font:inherit;cursor:pointer}
.dsh-st-seat-back:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-st-seat-group{display:flex;flex-direction:column;gap:2px;margin-top:4px}
.dsh-st-seat-groupname{padding:4px 8px;color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:11px;font-weight:600;text-transform:none}
.dsh-st-seat-row{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;padding:6px 8px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;cursor:pointer;text-align:left}
.dsh-st-seat-row:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-st-seat-row:disabled{opacity:.55;cursor:default}
.dsh-st-seat-row[data-selected="true"]{color:#b07cff}
.dsh-st-seat-rownames{display:inline-flex;align-items:center;gap:6px;min-width:0}
.dsh-st-seat-modelname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-st-seat-modelmeta{color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:11px;white-space:nowrap}
.dsh-st-seat-check{flex:0 0 auto;font-variant-numeric:tabular-nums}
.dsh-st-seat-empty{padding:8px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dsh-st-seat-efforts{display:flex;flex-direction:column;gap:2px}
.dsh-st-seat-stochrow{display:flex;align-items:center;gap:4px;margin-top:4px;border-top:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.2));padding-top:4px}
.dsh-st-seat-stochrow>.dsh-st-seat-row{flex:1 1 auto}
.dsh-st-seat-stochrow[data-selected="true"]>.dsh-st-seat-row{color:#b07cff}
.dsh-st-seat-panel{display:flex;flex-direction:column;gap:6px;margin-top:6px;padding:8px;border-radius:8px;background:var(--dsw-alias-fill-secondary,rgba(127,127,127,.08))}
.dsh-st-seat-paneltitle,.dsh-st-seat-note{color:var(--dsw-alias-label-tertiary,#8a8a8a);font-size:11px}
.dsh-st-stale{color:var(--dsw-alias-warning,#d98b00);font-size:11px;line-height:1.4}
.dsh-st-seat-rows{display:flex;flex-direction:column;gap:4px}
.dsh-st-forced{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px}
.dsh-st-forcedlabel{color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dsh-st-forcedselect{padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.3));background:var(--dsw-alias-bg-elevated,#fff);color:inherit;font:inherit;font-size:12px;cursor:pointer}
.dsh-st-pity{display:flex;flex-direction:column;gap:4px;padding-top:4px;border-top:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.2))}
.dsh-st-pityhead{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;cursor:pointer}
.dsh-st-pitycheck{margin:0;width:13px;height:13px;accent-color:#b07cff;cursor:pointer}
.dsh-st-pityrule{display:flex;align-items:center;gap:4px;min-width:0;font-size:12px}
.dsh-st-pityrule>.dsh-st-forcedselect{min-width:0;max-width:38%;flex:0 1 auto}
.dsh-st-pityrule>.dsh-st-pitystreak{max-width:52px;flex:0 0 auto}
.dsh-st-pityarrow{flex:0 0 auto;color:var(--dsw-alias-label-tertiary,#8a8a8a)}
.dsh-st-pity[data-enabled="false"] .dsh-st-pityrule{opacity:.55}
`

// Page rules cannot share the first sheet, so they get a second `<style>` node.
const DOCK_ROW_CSS = [
  '.dsh-st-dockrow{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}',
  '.dsh-st-dockrow>.dsh-st-badgewrap{flex:0 0 auto}',
  // A `font` shorthand here would wipe the pill's font-size and blow the text up.
  '.dsh-st-badgewrap{position:relative;display:inline-flex;align-items:center;min-width:0}',
'.dsh-st-hits{position:absolute;left:0;bottom:calc(100% + 8px);z-index:1100;box-sizing:border-box;width:max-content;min-width:min(220px,calc(100vw - 24px));max-width:min(440px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow-x:hidden;overflow-y:auto;padding:16px;border:0;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-specific-menu,#fff);backdrop-filter:var(--dsw-menu-backdrop-filter,none);box-shadow:var(--dsw-elevation-prominent,0 6px 24px rgba(0,0,0,.16));font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#666);cursor:default;text-align:left}',
  '.dsh-st-hitsgroup+.dsh-st-hitsgroup{margin-top:12px;padding-top:10px;border-top:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.25))}',
  '.dsh-st-hitsmodel{display:flex;justify-content:space-between;gap:16px;margin-bottom:8px;color:var(--dsw-alias-label-primary,inherit);font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  '.dsh-st-hitsrow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 16px;color:var(--dsw-alias-label-tertiary,#8a8a8a)}',
  '.dsh-st-hitstier{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.dsh-st-hitscount{color:var(--dsw-alias-label-secondary,#666);font-variant-numeric:tabular-nums;text-align:right}',
  '.dsh-st-pill[data-mode="stochastic"]{font-variant-numeric:tabular-nums;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}',
].join('\n')

export function injectCss(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector('style[data-plugin-css="dsh-stochastic-thinking"]')) return
  const tag = document.createElement('style')
  tag.dataset.plugin = 'dsh-stochastic-thinking'
  tag.dataset.pluginCss = 'dsh-stochastic-thinking'
  tag.textContent = CSS
  document.head.appendChild(tag)
  const dock = document.createElement('style')
  dock.dataset.plugin = 'dsh-stochastic-thinking'
  dock.dataset.pluginCss = 'dsh-stochastic-thinking-dock'
  dock.textContent = DOCK_ROW_CSS
  document.head.appendChild(dock)
}
