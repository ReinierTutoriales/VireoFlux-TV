import { describe, expect, it } from 'vitest';
import { FLUX_UI_CSS, listScrollOffset } from '../../modules/interface/flux-ui.js';

// Regression (device, 2026-12-09): on the TV, moving focus below the last visible row of a page
// (FluxSkip, nine categories) left the focused row outside the panel; the list never scrolled.
// FluxUI now moves the list track itself so the focused row stays visible.
describe('FluxUI list scrolling', () => {
  // A 500 px window over 1000 px of rows, 60 px rows, 15 px of room.
  const view = 500;
  const content = 1000;
  const margin = 15;

  it('does not move while the focused row is visible', () => {
    expect(listScrollOffset(0, 10, 60, view, content, margin)).toBe(0);
    expect(listScrollOffset(0, 420, 60, view, content, margin)).toBe(0);
  });

  it('follows focus down just far enough to show the row with room below it', () => {
    expect(listScrollOffset(0, 480, 60, view, content, margin)).toBe(480 + 60 + margin - view);
  });

  it('follows focus back up, showing the row with room above it', () => {
    expect(listScrollOffset(300, 200, 60, view, content, margin)).toBe(200 - margin);
  });

  it('stops at both ends of the list', () => {
    expect(listScrollOffset(100, 5, 60, view, content, margin)).toBe(0);
    expect(listScrollOffset(0, 950, 60, view, content, margin)).toBe(content - view);
    // A list that fits never moves.
    expect(listScrollOffset(0, 300, 60, view, 400, margin)).toBe(0);
  });

  it('clips the list and moves only the track with a transform', () => {
    expect(FLUX_UI_CSS).toMatch(/\.vf-list\{[^}]*overflow:hidden/);
    expect(FLUX_UI_CSS).not.toMatch(/\.vf-list\{[^}]*overflow-y:auto/);
    expect(FLUX_UI_CSS).toMatch(/\.vf-track\{[^}]*position:relative[^}]*transition:transform/);
  });
});
