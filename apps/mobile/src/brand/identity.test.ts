import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  MOBILE_DISTRIBUTOR_NOTICE,
  MOBILE_ENDORSED_FOOTER,
  MOBILE_PRODUCT_IDENTITY,
} from './identity';

type ExpoConfig = {
  name: string;
  slug: string;
  scheme: string;
  ios: {
    bundleIdentifier: string;
    infoPlist: Record<string, string>;
  };
  extra: {
    releaseApiOrigin: string;
    releaseRuntimeContract: {
      version: string;
      demoMode: boolean;
      cameraPreview: boolean;
      phase5Qa: boolean;
    };
    eas: { projectId: string };
  };
};

const appConfig = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../app.json', import.meta.url)), 'utf8')
) as { expo: ExpoConfig };

describe('Haulspan mobile identity', () => {
  it('locks the approved public brand values', () => {
    expect(MOBILE_PRODUCT_IDENTITY).toEqual({
      name: 'Haulspan',
      descriptor: 'Car-haul operations',
      tagline: 'Every vehicle, from pickup to payment.',
      endorsement: 'by Exadot',
      distributor: 'Exadot LLC',
    });
  });

  it('uses the approved endorsement and distributor treatments', () => {
    expect(MOBILE_ENDORSED_FOOTER).toBe('Haulspan · by Exadot');
    expect(MOBILE_DISTRIBUTOR_NOTICE).toBe(
      'Haulspan is distributed by Exadot LLC.'
    );
  });

  it('never ships a role suffix or a legacy public product name', () => {
    const values = Object.values(MOBILE_PRODUCT_IDENTITY).join(' ');
    expect(values).not.toMatch(/Haulspan (Driver|Mobile|Command)/);
    expect(values).not.toMatch(/Billing ?Clerk|Decklane|DeckTally/i);
  });

  it('presents the Expo app as Haulspan with no role suffix', () => {
    expect(appConfig.expo.name).toBe('Haulspan');
  });
});

describe('retained BillingClerk technical identifiers', () => {
  it('preserves every stable Expo release contract', () => {
    expect(appConfig.expo.slug).toBe('billing-clerk');
    expect(appConfig.expo.scheme).toBe('billingclerk');
    expect(appConfig.expo.ios.bundleIdentifier).toBe('com.billingclerk.ios');
    expect(appConfig.expo.extra.releaseApiOrigin).toBe(
      'https://www.haulspan.app'
    );
    // Demo mode now fabricates money (a COD prompt) and delivery receipts;
    // a flipped release contract would ship those to a real account with CI green.
    expect(appConfig.expo.extra.releaseRuntimeContract.demoMode).toBe(false);
    expect(appConfig.expo.extra.releaseRuntimeContract.cameraPreview).toBe(false);
    expect(appConfig.expo.extra.releaseRuntimeContract.phase5Qa).toBe(false);
    expect(appConfig.expo.extra.releaseRuntimeContract.version).toBe(
      'billingclerk-release-runtime-v1'
    );
    expect(appConfig.expo.extra.eas.projectId).toBe(
      '0eee2070-4d32-4f49-9b54-ad636b1f4054'
    );
  });

  it('keeps the mobile package name on its technical lineage', () => {
    const pkg = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('../../package.json', import.meta.url)),
        'utf8'
      )
    ) as { name: string };
    expect(pkg.name).toBe('@billingclerk/mobile');
  });

  it('states permission purpose using the public brand name', () => {
    const infoPlist = appConfig.expo.ios.infoPlist as Record<string, string>;
    for (const key of [
      'NSCameraUsageDescription',
      'NSLocationWhenInUseUsageDescription',
      'NSPhotoLibraryUsageDescription',
    ]) {
      expect(infoPlist[key]).toContain('Haulspan');
      expect(infoPlist[key]).not.toMatch(/Billing ?Clerk/);
    }
  });
});
