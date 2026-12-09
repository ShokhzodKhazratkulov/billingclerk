import { createHash } from 'node:crypto';

import { isRecord, releaseError } from './release-guard-errors.mjs';

const CD_HASH_PATTERN = /^[a-f0-9]{40}$/i;

function invalidArtifactIdentity(message) {
  throw releaseError('IOS_RELEASE_ARTIFACT_IDENTITY', message);
}

function parsePositiveInteger(value, label, { allowZero = false } = {}) {
  const parsed = Number(value);
  if (
    !Number.isSafeInteger(parsed) ||
    (allowZero ? parsed < 0 : parsed <= 0)
  ) {
    invalidArtifactIdentity(
      `codesign returned an invalid CodeDirectory ${label}.`
    );
  }
  return parsed;
}

export function parseCodesignArtifactIdentity(signatureDetails) {
  if (typeof signatureDetails !== 'string') {
    invalidArtifactIdentity(
      'codesign returned no CodeDirectory identity evidence.'
    );
  }
  const codeDirectories = [
    ...signatureDetails.matchAll(
      /^CodeDirectory v=(\d+) size=(\d+) flags=(0x[a-f0-9]+)(?:\([^)\r\n]*\))? hashes=(\d+)(?:\+(\d+))? location=([A-Za-z0-9._-]+)$/gim
    ),
  ];
  const cdHashes = [
    ...signatureDetails.matchAll(/^CDHash=([a-f0-9]+)$/gim),
  ];
  if (codeDirectories.length !== 1 || cdHashes.length !== 1) {
    invalidArtifactIdentity(
      'codesign must return exactly one CodeDirectory and one CDHash.'
    );
  }
  const [
    ,
    versionValue,
    sizeValue,
    flags,
    codeSlotsValue,
    specialSlotsValue = '0',
    location,
  ] = codeDirectories[0];
  const cdHash = cdHashes[0][1].toLowerCase();
  if (!CD_HASH_PATTERN.test(cdHash)) {
    invalidArtifactIdentity(
      'codesign returned an invalid CodeDirectory CDHash.'
    );
  }
  if (location.toLowerCase() !== 'embedded') {
    invalidArtifactIdentity(
      `codesign CodeDirectory location is ${location}; expected embedded.`
    );
  }
  return {
    cdHash,
    codeDirectory: {
      version: parsePositiveInteger(versionValue, 'version'),
      size: parsePositiveInteger(sizeValue, 'size'),
      flags: flags.toLowerCase(),
      codeSlots: parsePositiveInteger(codeSlotsValue, 'code-slot count'),
      specialSlots: parsePositiveInteger(
        specialSlotsValue,
        'special-slot count',
        { allowZero: true }
      ),
      location: 'embedded',
    },
  };
}

function validateArtifactIdentity(identity) {
  if (
    !isRecord(identity) ||
    !CD_HASH_PATTERN.test(identity.cdHash ?? '') ||
    !isRecord(identity.codeDirectory) ||
    !Number.isSafeInteger(identity.codeDirectory.version) ||
    identity.codeDirectory.version <= 0 ||
    !Number.isSafeInteger(identity.codeDirectory.size) ||
    identity.codeDirectory.size <= 0 ||
    typeof identity.codeDirectory.flags !== 'string' ||
    !/^0x[a-f0-9]+$/i.test(identity.codeDirectory.flags) ||
    !Number.isSafeInteger(identity.codeDirectory.codeSlots) ||
    identity.codeDirectory.codeSlots <= 0 ||
    !Number.isSafeInteger(identity.codeDirectory.specialSlots) ||
    identity.codeDirectory.specialSlots < 0 ||
    identity.codeDirectory.location !== 'embedded'
  ) {
    invalidArtifactIdentity(
      'A signing attestation returned malformed artifact identity evidence.'
    );
  }
  return identity;
}

export function assertSameArtifactIdentity(
  expectedIdentity,
  actualIdentity,
  phase
) {
  const expected = validateArtifactIdentity(expectedIdentity);
  const actual = validateArtifactIdentity(actualIdentity);
  if (expected.cdHash.toLowerCase() !== actual.cdHash.toLowerCase()) {
    invalidArtifactIdentity(
      `Signed app artifact identity changed ${phase}; CodeDirectory CDHash does not match.`
    );
  }
  return actual;
}

export function parseDeveloperCertificates(profileCertificatesXml) {
  const certificates = [
    ...profileCertificatesXml.matchAll(/<data>([\s\S]*?)<\/data>/g),
  ].map((match) => {
    const base64 = match[1].replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
      throw releaseError(
        'IOS_RELEASE_CERTIFICATE',
        'Provisioning profile contains malformed developer certificate data.'
      );
    }
    return Buffer.from(base64, 'base64');
  });
  if (
    certificates.length === 0 ||
    certificates.some((certificate) => certificate.length === 0)
  ) {
    throw releaseError(
      'IOS_RELEASE_CERTIFICATE',
      'Provisioning profile has no developer certificates.'
    );
  }
  return certificates;
}

export function validateSigningCertificate(
  signingLeafCertificate,
  developerCertificates
) {
  if (
    !Buffer.isBuffer(signingLeafCertificate) ||
    signingLeafCertificate.length === 0 ||
    !Array.isArray(developerCertificates) ||
    developerCertificates.length === 0
  ) {
    throw releaseError(
      'IOS_RELEASE_CERTIFICATE',
      'Signing certificate evidence is missing.'
    );
  }
  const signingHash = createHash('sha256')
    .update(signingLeafCertificate)
    .digest('hex');
  const matches = developerCertificates.filter(
    (certificate) =>
      Buffer.isBuffer(certificate) &&
      createHash('sha256').update(certificate).digest('hex') === signingHash
  );
  if (matches.length !== 1) {
    throw releaseError(
      'IOS_RELEASE_CERTIFICATE',
      'The code-signing leaf certificate is not uniquely present in the provisioning profile.'
    );
  }
  return { certificateMatched: true };
}
