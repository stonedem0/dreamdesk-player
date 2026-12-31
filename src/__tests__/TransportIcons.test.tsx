import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EjectIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon, RepeatIcon, ShuffleIcon, StopIcon } from '../TransportIcons';

const all = { PrevIcon, PauseIcon, PlayIcon, StopIcon, NextIcon, EjectIcon, ShuffleIcon, RepeatIcon };

describe('the transport icons', () => {
  it.each(Object.entries(all))('%s is an engraved icon: svg, with the shared light edge colour', (_name, Icon) => {
    const { container } = render(<Icon />);
    const svg = container.querySelector('svg.dd-player__icon');
    expect(svg).toBeTruthy();
    // Every icon's light edge comes from the same skin colour
    expect(container.innerHTML).toContain('--skin-icon-hi');
  });

  it('shuffle and repeat are engraved like the others: ink, a light band inside the edge and a light line outside it', () => {
    for (const Icon of [ShuffleIcon, RepeatIcon]) {
      const { container } = render(<Icon />);
      expect(container.querySelectorAll('mask')).toHaveLength(1);
      expect(container.querySelector('g[mask]')).toBeTruthy(); // the inner band, cut to the ink's shape
      // The drawing is there once for the mask and three times as layers: the outer line, the ink, the band (twice)
      expect(container.querySelectorAll('path').length).toBeGreaterThanOrEqual(5 * 2);
    }
  });

  it('shuffle and repeat are the same size as the other icons', () => {
    const size = (Icon: () => JSX.Element) => {
      const { container } = render(<Icon />);
      const svg = container.querySelector('svg')!;
      return [svg.getAttribute('width'), svg.getAttribute('height')];
    };
    expect(size(ShuffleIcon)).toEqual(['12', '12']);
    expect(size(RepeatIcon)).toEqual(['12', '12']);
  });

  it('two icons on a page do not share a mask, so one cannot cut the other', () => {
    const { container } = render(<><ShuffleIcon /><RepeatIcon /></>);
    const ids = [...container.querySelectorAll('mask')].map((m) => m.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => id && !id.includes(':'))).toBe(true);
  });
});
