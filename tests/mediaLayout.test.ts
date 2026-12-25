import { describe, expect, it } from 'vitest';
import { stepMediaSize, updateMediaMarker } from '../src/uninote/lib/sectionContent';

describe('diagram zoom layout', () => {
  it('steps through every display size and stops at the boundaries', () => {
    expect(stepMediaSize('small', -1)).toBe('small');
    expect(stepMediaSize('small', 1)).toBe('medium');
    expect(stepMediaSize('medium', 1)).toBe('large');
    expect(stepMediaSize('large', 1)).toBe('full');
    expect(stepMediaSize('full', 1)).toBe('full');
    expect(stepMediaSize('full', -1)).toBe('large');
    expect(stepMediaSize('medium', -1)).toBe('small');
  });

  it('keeps the visual marker intact while changing its zoom marker', () => {
    const id = `visual_${'a'.repeat(64)}.svg`;
    const marker = `[pk-visual](${id}) @@center:large@@`;
    const zoomed = updateMediaMarker(marker, 'center', 'full');
    expect(zoomed).toBe(`[pk-visual](${id}) @@center:full@@`);
    expect(updateMediaMarker(zoomed, 'center', 'small')).toBe(`[pk-visual](${id}) @@center:small@@`);
  });
});
