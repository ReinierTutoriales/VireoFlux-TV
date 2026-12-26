import { describe, expect, it } from 'vitest';
import {
  disablePlayerResizeAnimation,
  PLAYER_RESIZE_CSS,
  readResizeAnimationFlag,
  stopPlayerResizeTransition,
} from '../../core/runtime/client-environment.js';

type View = { environment?: unknown };

describe('disablePlayerResizeAnimation', () => {
  it('turns the flag off when the document assigns the environment, and keeps the rest', () => {
    const view: View = {};
    disablePlayerResizeAnimation(view);
    const environment = {
      client_version: '7.20261214.16.00',
      feature_switches: { enable_animation: true },
      flags: { supports_player_resize_animation: true, enable_cobalt_transition_fix: true },
    };
    view.environment = environment;
    expect(view.environment).toBe(environment);
    expect(environment.flags).toEqual({ supports_player_resize_animation: false, enable_cobalt_transition_fix: true });
    expect(environment.feature_switches).toEqual({ enable_animation: true });
  });

  it('asks for the next rows earlier only where the client sends a smaller number', () => {
    for (const [sent, expected] of [[1, 4], [3, 4], [4, 4], [9, 9], ['1', '1'], [undefined, undefined]]) {
      const view: View = {};
      disablePlayerResizeAnimation(view);
      const environment = { flags: sent === undefined ? {} : { section_list_continuation_threshold: sent } };
      view.environment = environment;
      expect(environment.flags.section_list_continuation_threshold).toBe(expected);
    }
  });

  it('removes itself after the first assignment', () => {
    const view: View = {};
    disablePlayerResizeAnimation(view);
    view.environment = { flags: {} };
    expect(Object.getOwnPropertyDescriptor(view, 'environment')).toMatchObject({ writable: true });
    const later = { flags: { supports_player_resize_animation: true } };
    view.environment = later;
    expect(later.flags.supports_player_resize_animation).toBe(true);
  });

  it('leaves environments without the flag, or of another shape, as they are', () => {
    for (const value of [{ flags: {} }, { country: 'US' }, { flags: null }, null, 'x']) {
      const view: View = {};
      disablePlayerResizeAnimation(view);
      const copy = JSON.stringify(value);
      view.environment = value;
      expect(view.environment).toBe(value);
      expect(JSON.stringify(view.environment)).toBe(copy);
    }
  });

  it('does nothing when the environment is already set', () => {
    const environment = { flags: { supports_player_resize_animation: true } };
    const view: View = { environment };
    expect(disablePlayerResizeAnimation(view)).toBe(false);
    expect(view.environment).toBe(environment);
    expect(environment.flags.supports_player_resize_animation).toBe(true);
  });

  it('reports the flag the server sent, before turning it off', () => {
    const seen: Array<boolean | 'absent'> = [];
    for (const value of [{ flags: { supports_player_resize_animation: true } }, { flags: { supports_player_resize_animation: false } }, { flags: {} }, null]) {
      const view: View = {};
      expect(disablePlayerResizeAnimation(view, (flag) => seen.push(flag))).toBe(true);
      view.environment = value;
      expect(readResizeAnimationFlag(view)).toBe(value?.flags && 'supports_player_resize_animation' in value.flags ? false : 'absent');
    }
    expect(seen).toEqual([true, false, 'absent', 'absent']);
  });
});

describe('stopPlayerResizeTransition', () => {
  // Regression: the flag hook alone left 37 resizes per transition on the device, where the
  // bundle can arrive after the client has read the flag.
  it('removes the transition from the player host and its direct children only', () => {
    const appended: Array<{ id: string; textContent: string }> = [];
    const doc = {
      defaultView: null,
      head: { appendChild: (el: { id: string; textContent: string }) => appended.push(el) },
      getElementById: () => null,
      createElement: () => ({ id: '', textContent: '', tagName: 'STYLE' }),
    } as unknown as Document;
    expect(stopPlayerResizeTransition(doc)).not.toBeNull();
    expect(appended).toHaveLength(1);
    expect(appended[0]?.textContent).toBe(PLAYER_RESIZE_CSS);
    expect(PLAYER_RESIZE_CSS).toBe('ytlr-player,ytlr-player>div{transition:none!important}');
  });
});
