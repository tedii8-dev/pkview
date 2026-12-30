import { describe, expect, it } from 'vitest';
import { backupHtml } from '../src/uninote/lib/htmlExport';
import type { VaultBackup } from '../src/uninote/lib/vaultBackup';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>').toString('base64');
const sim = 'data:text/html;base64,' + Buffer.from('<!doctype html><html><body><canvas id="c"></canvas><script>document.title="ok"</script></body></html>').toString('base64');
const simId = `visual_${'a'.repeat(64)}.html`;
const svgVisId = `visual_${'b'.repeat(64)}.svg`;

const backup: VaultBackup = {
  format: 'uninote-vault', version: 3, exportedAt: Date.now(),
  folders: [],
  notes: [{ id: 'n1', title: 'Export <Test>', sections: [{ id: 's1', title: 'One', content: `[pk-visual](${simId}) @@left:medium@@\n\n[pk-visual](${svgVisId}) @@right:small@@\n\n![Raster](media_a) @@center:large@@` }], createdAt: 1, updatedAt: 1 } as any],
  media: { media_a: png },
  visuals: {
    [simId]: { mime: 'text/html', kind: 'simulation', title: 'Live Sim', dataUrl: sim },
    [svgVisId]: { mime: 'image/svg+xml', kind: 'diagram', title: 'SVG', dataUrl: svg },
  },
};

describe('portable HTML export', () => {
  it('embeds live sandboxed simulations, SVG diagrams, raster media and layout markers', () => {
    const out = backupHtml(backup);
    expect(out).toContain('sandbox="allow-scripts"');
    expect(out).not.toContain('allow-same-origin');
    expect(out).toContain('frame-src data:');
    expect(out).toContain(sim);
    expect(out).toContain(svg);
    expect(out).toContain(png);
    expect(out).not.toContain('blob:');
    expect(out).not.toContain('media-adjust-trigger');
    expect(out).toMatch(/data-align="left"/);
    expect(out).toMatch(/data-size="medium"/);
    expect(out).toMatch(/data-align="right"/);
    expect(out).toMatch(/data-size="small"/);
    expect(out).toContain('Export &lt;Test&gt;');
    expect(out).toContain('<span class="visual-simulation-title">Live Sim</span>');
    expect(out).toContain('alt="SVG"');
  });

  it('keeps an honest placeholder when a visual is absent from the backup', () => {
    const missing: VaultBackup = {
      ...backup,
      visuals: { [simId]: backup.visuals![simId] },
    };
    const out = backupHtml(missing);
    expect(out).toContain('visual-placeholder');
    expect(out).toContain(svgVisId);
  });
});
