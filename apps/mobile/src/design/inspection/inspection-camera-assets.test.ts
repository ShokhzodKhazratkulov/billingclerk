import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const BODIES = ['sedan', 'suv', 'pickup', 'van'] as const;
const VIEWS = ['left', 'front', 'rear', 'top'] as const;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

describe('inspection camera frame assets', () => {
  it('ships all authored vehicle views with a real alpha channel', () => {
    for (const body of BODIES) {
      for (const view of VIEWS) {
        const bytes = readFileSync(
          resolve(process.cwd(), `assets/inspection-frames/${body}-${view}.png`)
        );
        expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
        // PNG IHDR byte 25 is the color type: 4 = grayscale+alpha, 6 = RGBA.
        expect([4, 6]).toContain(bytes[25]);
      }
    }
  });

  it('does not recreate native camera frames with filters, blend modes, or SVG paths', () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        'src/design/inspection/inspection-camera-guide.tsx'
      ),
      'utf8'
    );
    expect(source).not.toContain('mixBlendMode');
    expect(source).not.toContain('filter:');
    expect(source).not.toContain('react-native-svg');
    expect(source).not.toContain('<Path');
  });

  it('keeps the landscape rail and shutter strip fixed instead of flex-growing over the viewport', () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        'src/screens/guided-inspection-camera-screen.styles.ts'
      ),
      'utf8'
    );
    expect(source).toMatch(
      /rail:\s*\{[\s\S]*?width:\s*72,[\s\S]*?flexGrow:\s*0,[\s\S]*?flexShrink:\s*0,/
    );
    expect(source).toMatch(
      /controlBar:\s*\{[\s\S]*?width:\s*56,[\s\S]*?flexGrow:\s*0,[\s\S]*?flexShrink:\s*0,/
    );
  });
});
