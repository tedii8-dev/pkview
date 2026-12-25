import { describe, it, expect } from 'vitest';
import { katex, renderNoteMath } from '../src/uninote/lib/math';
import { renderContent } from '../src/uninote/lib/renderContent';
import { renderNoteMath as rnm } from '../src/uninote/lib/math';

describe('LaTeX / KaTeX for math, physics and chemistry', () => {
  it('renders chemistry \ce and \pu notation without errors', () => {
    const html = katex.renderToString('\\ce{2H2 + O2 -> 2H2O} \\quad \\pu{9.81 m/s^2}', {
      throwOnError: false, strict: 'ignore', trust: false,
    });
    expect(html).not.toContain('katex-error');
    expect(html).toContain('katex-mathml');
    expect(html).toContain('H');
  });

  it('renders physics and math display environments plus inline formulas in a preview', () => {
    const note = [
      '$$ i\\hbar \\frac{\\partial}{\\partial t}\\Psi(r,t) = \\hat{H}\\Psi(r,t) $$',
      '',
      '\\begin{align}',
      '\\hat{H} &= -\\frac{\\hbar^2}{2m}\\nabla^2 + V(r,t) \\\\',
      'E &= mc^2',
      '\\end{align}',
      '',
      '\\begin{gathered} \\ce{CO2 + H2O <=> H2CO3} \\end{gathered}',
      '',
      'Force $F = m a$ and $\\pu{25 ^\\circ C}$.',
    ].join('\n');
    const holder = document.createElement('div');
    holder.innerHTML = renderContent(note);
    renderNoteMath(holder);
    expect(holder.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(4);
    expect(holder.querySelectorAll('.katex-error').length).toBe(0);
    expect(holder.innerHTML).not.toContain('MATHTOKENX');
    expect(rnm).toBe(renderNoteMath);
  });
});
