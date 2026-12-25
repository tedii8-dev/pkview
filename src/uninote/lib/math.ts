import katex from 'katex';
import autoRender from 'katex/contrib/auto-render';
// KaTeX's bundled mhchem extension registers \ce{...} (chemical formulae and
// reactions), \pu{...} (physical units) and \tripledash for chemistry/physics
// notes. Without this import, \ce renders as raw red "Unsupported control
// sequence" text even though KaTeX ships the extension.
import 'katex/contrib/mhchem/mhchem.js';
export { katex };

const DISPLAY_ENVIRONMENTS = [
  'aligned', 'alignedat', 'align', 'gather', 'gathered', 'split', 'multline',
  'flalign', 'equation', 'eqnarray', 'cases', 'dcases', 'rcases',
  'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'matrix', 'smallmatrix', 'array',
];

export function renderNoteMath(element: HTMLElement, output: 'htmlAndMathml' | 'mathml' = 'htmlAndMathml') {
  autoRender(element, {
    delimiters: [
      { left: '$$', right: '$$', display: true }, { left: '\\[', right: '\\]', display: true },
      { left: '$', right: '$', display: false }, { left: '\\(', right: '\\)', display: false },
      ...DISPLAY_ENVIRONMENTS.map(env => ({ left: `\\begin{${env}}`, right: `\\end{${env}}`, display: true }))
    ], throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, output,
    errorCallback: () => undefined
  });
}
