import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent } from '@testing-library/react';
import { attachInlineVisualGestures } from '../src/uninote/lib/inlineVisualGestures';

const containers: HTMLElement[] = [];

function makePreview(simulation = false) {
  const container = document.createElement('div');
  const wrapper = document.createElement('div');
  wrapper.className = `media-embed-wrapper visual-embed-wrapper${simulation ? ' visual-simulation-wrapper' : ''}`;
  const image = document.createElement('img');
  wrapper.appendChild(image);
  container.appendChild(wrapper);
  document.body.appendChild(container);
  containers.push(container);
  return { container, wrapper, image };
}

afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

describe('inline visual touch gestures', () => {
  it('pinches and pans a diagram without changing its saved marker', () => {
    const { container, wrapper, image } = makePreview();
    const gestures = attachInlineVisualGestures(container);
    wrapper.dataset.rawUrl = 'visual_abc.svg';

    fireEvent.pointerDown(wrapper, { pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0 });
    fireEvent.pointerDown(wrapper, { pointerId: 2, pointerType: 'touch', clientX: 100, clientY: 0 });
    fireEvent.pointerMove(wrapper, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 20 });

    expect(Number(wrapper.style.getPropertyValue('--inline-visual-scale'))).toBeCloseTo(2.01, 3);
    expect(wrapper.style.getPropertyValue('--inline-visual-x')).toBe('50px');
    expect(wrapper.style.getPropertyValue('--inline-visual-y')).toBe('10px');
    expect(wrapper.dataset.rawUrl).toBe('visual_abc.svg');

    fireEvent.pointerUp(wrapper, { pointerId: 1, pointerType: 'touch' });
    fireEvent.pointerUp(wrapper, { pointerId: 2, pointerType: 'touch' });
    expect(gestures.consumeClickSuppression(image)).toBe(true);
    expect(gestures.consumeClickSuppression(image)).toBe(false);
    gestures.detach();
  });

  it('leaves an ordinary tap available to the layout-panel click handler', () => {
    const { container, wrapper, image } = makePreview();
    const gestures = attachInlineVisualGestures(container);

    fireEvent.pointerDown(wrapper, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 });
    fireEvent.pointerUp(wrapper, { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 10 });

    expect(gestures.consumeClickSuppression(image)).toBe(false);
    expect(wrapper.style.getPropertyValue('--inline-visual-scale')).toBe('');
    gestures.detach();
  });

  it('does not intercept simulation iframes or their controls', () => {
    const { container, wrapper, image } = makePreview(true);
    const gestures = attachInlineVisualGestures(container);

    fireEvent.pointerDown(wrapper, { pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0 });
    fireEvent.pointerDown(wrapper, { pointerId: 2, pointerType: 'touch', clientX: 100, clientY: 0 });
    fireEvent.pointerMove(wrapper, { pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 0 });

    expect(wrapper.style.getPropertyValue('--inline-visual-scale')).toBe('');
    expect(gestures.consumeClickSuppression(image)).toBe(false);
    gestures.detach();
  });
});
