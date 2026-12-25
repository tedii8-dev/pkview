import { renderContent } from './renderContent';
import { renderNoteMath } from './math';
import type { VaultBackup } from './vaultBackup';
const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const escapeAttr = escape;

export function backupHtml(backup: VaultBackup): string {
  if (Object.values(backup.media).some(url => !/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml|avif|bmp);base64,/i.test(url))) {
    throw new Error('This backup contains an unsupported image format. Choose JSON or Markdown to preserve every image exactly.');
  }
  const container = document.createElement('main');
  container.innerHTML = backup.notes.map(note => `<article><h1>${escape(note.title)}</h1>` + note.sections.map(section => {
    const content = section.content.replace(/(^|[\s(])(media_[a-zA-Z0-9._-]+)(?=[\s)"']|$)/gm, (_, prefix, id) => prefix + (backup.media[id] || id));
    return `<section><h2>${escape(section.title)}</h2>${renderContent(content)}</section>`;
  }).join('') + '</article>').join('');
  container.querySelectorAll('.media-adjust-trigger').forEach(button => button.remove());
  // Replace every live blob: URL with a portable data: URL from the backup so
  // the downloaded HTML actually shows images, diagrams AND runnable
  // simulations offline. Code stays sandboxed (allow-scripts only, opaque origin).
  container.querySelectorAll('.visual-embed-wrapper').forEach(wrapper => {
    const id = (wrapper.getAttribute('data-visual-id') || '').toLowerCase();
    const kind = wrapper.getAttribute('data-visual-kind') || 'visual';
    const title = wrapper.getAttribute('data-visual-title') || 'Visual';
    const entry = backup.visuals?.[id];
    if (!entry || !/^data:[a-z0-9.+-]+\/[^;]+;base64,/i.test(entry.dataUrl)) {
      const placeholder = document.createElement('div');
      placeholder.className = 'visual-placeholder';
      placeholder.textContent = `${kind === 'simulation' ? 'Simulation' : 'Visual'} ${id} — open this note in Pk-Note to interact with it (included in the JSON backup).`;
      wrapper.replaceWith(placeholder);
      return;
    }
    const isSimulation = entry.mime === 'text/html' || entry.kind === 'simulation';
    if (isSimulation) {
      wrapper.innerHTML = `<div class="visual-simulation-card"><div class="visual-simulation-bar"><span class="visual-simulation-sliver"></span><span>Simulation</span><span class="visual-simulation-title">${escapeAttr(title)}</span></div><div class="visual-simulation-stage"><iframe src="${escapeAttr(entry.dataUrl)}" title="${escapeAttr(title)}" sandbox="allow-scripts" referrerpolicy="no-referrer" allow="fullscreen"></iframe></div></div>`;
    } else {
      wrapper.innerHTML = `<img src="${escapeAttr(entry.dataUrl)}" alt="${escapeAttr(title)}" class="visual-export-img" />`;
    }
  });
  renderNoteMath(container, 'mathml');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src data: https:; frame-src data: https://www.youtube-nocookie.com; style-src 'unsafe-inline'"><title>Pk-Note export</title><style>body{font:18px/1.7 system-ui,sans-serif;margin:2rem auto;padding:1rem;max-width:960px;color:#18202c}img{max-width:100%;height:auto}.media-embed-wrapper{max-width:100%;margin-top:1rem;margin-bottom:1rem}.visual-placeholder{border:2px dashed #999;border-radius:.75rem;margin:1rem 0;padding:1rem;color:#555}.visual-simulation-card{border:1px solid #cbd5e1;border-radius:.9rem;overflow:hidden;background:#0c0c0e;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.18)}.visual-simulation-bar{display:flex;align-items:center;gap:.5rem;padding:.45rem .8rem;background:#111827;font-size:.72rem;letter-spacing:.06em;text-transform:uppercase}.visual-simulation-sliver{width:4px;height:16px;background:#fff;border-radius:2px;display:inline-block;flex:none}.visual-simulation-title{font-size:.8rem;text-transform:none;letter-spacing:0;opacity:.75;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.visual-simulation-stage{position:relative;width:100%;aspect-ratio:16/10;min-height:220px}.visual-export-img{display:block;width:100%;height:auto;border-radius:.9rem}.media-embed-wrapper[data-align=left]{margin-left:0;margin-right:auto}.media-embed-wrapper[data-align=center]{margin-left:auto;margin-right:auto}.media-embed-wrapper[data-align=right]{margin-left:auto;margin-right:0}.media-embed-wrapper[data-size=small]{width:35%;min-width:min(280px,100%)}.media-embed-wrapper[data-size=medium]{width:65%;min-width:min(340px,100%)}.media-embed-wrapper[data-size=large]{width:85%;min-width:min(400px,100%)}.media-embed-wrapper[data-size=full]{width:100%}.youtube-embed-wrapper{aspect-ratio:16/9;position:relative}.youtube-embed-wrapper iframe{position:absolute;inset:0}iframe{width:100%;height:100%;border:0}pre{overflow:auto;background:#eee;padding:1rem}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:.4rem}article+article{border-top:2px solid #aaa;margin-top:3rem}math[display=block]{display:block;text-align:center;margin:1rem 0}</style></head><body>${container.outerHTML}</body></html>`;
}
