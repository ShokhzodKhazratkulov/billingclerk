import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { releaseError } from './release-guard-errors.mjs';
import {
  ORIGIN_SOURCE_DATAFLOW_CONTRACT,
  validateAuthClientOriginDataflow,
} from './verify-ios-auth-source-contract.mjs';
import {
  MOBILE_AUTH_DATAFLOW_CONTRACT,
  validateAppProviderAuthDataflow,
  validateIosAuthVerifierDataflow,
  validateMobileAuthContractSource,
} from './verify-ios-mobile-auth-source-contract.mjs';
import {
  RUNTIME_MODE_DATAFLOW_CONTRACT,
  validateRuntimeModeConsumers,
  validateRuntimeModeContractSource,
  validateRuntimeModesSource,
} from './verify-ios-runtime-mode-source-contract.mjs';
import {
  API_SOURCE_RELATIVE_PATH,
  INSPECTION_TRANSPORT_SOURCE_RELATIVE_PATH,
  NETWORK_SOURCE_DATAFLOW_CONTRACT,
  reviewIosNetworkSources,
  validateIosNetworkSourceContract,
} from './verify-ios-network-source-contract.mjs';

export const RELEASE_SOURCE_HASH_KEY = 'releaseOriginSourceSha256';
export const SOURCE_DATAFLOW_CONTRACT =
  ORIGIN_SOURCE_DATAFLOW_CONTRACT;
export {
  MOBILE_AUTH_DATAFLOW_CONTRACT,
  NETWORK_SOURCE_DATAFLOW_CONTRACT,
  RUNTIME_MODE_DATAFLOW_CONTRACT,
  validateAppProviderAuthDataflow,
  validateAuthClientOriginDataflow,
  validateIosNetworkSourceContract,
  validateIosAuthVerifierDataflow,
  validateMobileAuthContractSource,
  validateRuntimeModeConsumers,
  validateRuntimeModeContractSource,
  validateRuntimeModesSource,
};
// Intentional source changes require a review and digest update. Every re-pin,
// with what was reviewed and why, is recorded verbatim in
// docs/mobile/RELEASE_SOURCE_PIN_LOG.md — APPEND THERE, not here. The log lived
// in this file until it reached 115 lines and pushed it past the 600-line
// ceiling; a growing audit trail belongs in a document, not in the module it
// audits.
//
// Current pin: 2026-08-17, the sync-pass-loop hotfix (build 2608.19.3). ONE
// audited file moved: `src/providers/app-provider.tsx`, and the change is
// callback hoisting plus effect-dep narrowing. Every function field of the
// context value except `signIn` moved out of the `useMemo` factory into a
// stable `useStableCallback` above it (a no-dep `useCallback` over a ref the
// provider refreshes in an effect), so a refetch no longer hands consumers new
// callback identities; the bodies are otherwise byte-identical to the reviewed
// inline versions, and `demoRole` left the memo's dep list only because
// `recordDemoSignature` now reads it at CALL time, which is what that dep's own
// comment required. `signIn` deliberately stays an inline property assignment —
// `validateAppProviderAuthDataflow` pins that exact shape, and it passes
// unchanged. NO WIRE CHANGE: no fetch is added, removed or reordered, no
// request is built differently, origin/method/credentials/redirect policy and
// cookie header are untouched, and the network-source contract still counts SIX
// reviewed calls (five in transport.ts plus apiRequest in api.ts). The other
// ten audited files are byte-identical to the previous pin's tree. The defect
// this closes is C-46 / D-2026-0817-2: the offline sync provider's mount effect
// listed `syncNow`, whose deps included one of those inline callbacks, and a
// pass ends by calling `refresh` — one full sync pass every ~4s per device,
// measured in production logs. Falsified on the Simulator before and after
// (7 mount-effect fires / 5 passes in the first 35s → 1 / 2). Full review:
// docs/mobile/RELEASE_SOURCE_PIN_LOG.md, 2026-08-17 (sync-pass-loop hotfix).
// Hash derived on this tree by scripts/derive-release-source-digest.mjs, never
// copied from a guard failure.
//
// Previous pin: 2026-08-17, the photo-413 fix round (build 2608.19.1). TWO
// audited files moved. (1) `src/screens/guided-inspection-camera-screen.tsx`:
// the shutter's capture() gains ONE call — `downscaleForUpload(picture.uri)`
// (expo-image-manipulator, max edge 1920 / JPEG q0.8, the web capture page's
// budget) — before both enqueuePhoto branches, so the durable copy reflects
// what actually uploads; full-resolution frames died as pre-handler 413s at
// Vercel's ~4.5MB body limit and photos NEVER landed in prod. No fetch is
// added, removed or reordered; the guard test still counts exactly two
// enqueuePhoto call sites and no transport primitive in the screen.
// (2) `src/lib/api.ts`: both `new ApiRequestError(...)` construction sites
// gain a fourth argument, `retryAfterSecondsOf(response.headers)` — a pure
// header READ (integer-seconds form only) so `classifySyncFailure` can honor
// a 429/503's Retry-After instead of arguing with the limiter. No request is
// built differently; the network-source contract still counts SIX reviewed
// calls. The other nine audited files are byte-identical to the previous
// pin's tree. Diff read hunk-by-hunk by the orchestrator and independently
// swept by an Opus adversarial review (verdict on these two files: clean;
// its two real findings were in the non-audited heal modules and were fixed
// before this pin). Full review: docs/mobile/RELEASE_SOURCE_PIN_LOG.md,
// 2026-08-17 (photo-413 fix round). Hash derived on this tree by
// scripts/derive-release-source-digest.mjs, never copied from a guard
// failure.
//
// Previous pin: 2026-08-17, the device-bug fix round after the owner's
// TestFlight 2608.17.1 report. ONE audited file moved:
// `src/screens/guided-inspection-camera-screen.tsx`, two changes, both
// presentational/navigational: (1) when the LAST required angle lands
// (`nextRequiredAngleAfter` returns null), the camera `router.replace`s to the
// inspection review screen — the fix for the §18 A13 hole where a physical
// device had NO route from a finished capture sequence to the thumbnails and
// signature (photos saved but invisible and unfinishable); close-ups return
// earlier and never reach the handoff; (2) the shutter's style became a
// function composing the ready/working opacity with the pressed opacity so
// press feedback survives FieldPressable's caller-style-last order. No
// capture, enqueue, upload, or fetch logic moved; the other ten audited files
// are byte-identical to the previous pin's tree. Diff read hunk-by-hunk by
// the orchestrator. Full review: docs/mobile/RELEASE_SOURCE_PIN_LOG.md,
// 2026-08-17 (device-bug fix round). Hash derived on this tree by
// scripts/derive-release-source-digest.mjs, never copied from a guard failure.
//
// Previous pin: 2026-08-16, slice S3 — the sign/delete reconciliation (F6).
// ONE audited file moved: `transport.ts` gains a single conditional multipart
// field, `conditionMarksRemoved`, built by a pure zero-import module
// (`sign-declaration.ts`, no network primitive of any kind) from the session
// the performer was handed. No fetch is added, removed or reordered; origin,
// method, credentials, redirect policy and cookie header are byte-identical,
// and `networkRequestCount` is unchanged at SIX. Everything else in the diff is
// comment. Full review: docs/mobile/RELEASE_SOURCE_PIN_LOG.md, 2026-08-16 (S3).
// The oldest paragraph here (the 2026-08-16 integration pin) was retired to
// keep this file under the 600-line ceiling; the 2026-08-16 Electric Blue
// paragraph followed on 2026-08-19 (same ceiling, caught by the EAS builder's
// check:loc). Both stand verbatim in the log.
//
// 2026-08-24 (tenant-safe native workspaces): app-provider.tsx waits for the
// server-confirmed organization, scopes every snapshot/query/auth key to it,
// and performs a cancel-clear-select boundary before another tenant can render.
// Sign-in provider/callback and the audited fetch/origin/credential/redirect/
// cookie implementation remain unchanged; networkRequestCount stays SIX.
// Full review: RELEASE_SOURCE_PIN_LOG.md, 2026-08-24 workspace identity entry.
// Owner-authorized re-pin; Codex-only review per the owner's standing ruling.
export const APPROVED_RELEASE_SOURCE_SHA256 =
  'f41b617ead531e28ba8288279c5b328e752c6ef233de8a93b048076ce370cdfb';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaultMobileDirectory = resolve(scriptDirectory, '..');
const AUTH_CLIENT_RELATIVE_PATH = join('src', 'lib', 'auth-client.ts');
const API_ORIGIN_RELATIVE_PATH = join('src', 'lib', 'api-origin.ts');
const AUTH_CONTRACT_RELATIVE_PATH = join('src', 'lib', 'auth-contract.ts');
const APP_PROVIDER_RELATIVE_PATH = join(
  'src',
  'providers',
  'app-provider.tsx'
);
const AUTH_VERIFIER_RELATIVE_PATH = join(
  'scripts',
  'verify-ios-auth.mjs'
);
const RUNTIME_MODE_CONTRACT_RELATIVE_PATH = join(
  'src',
  'lib',
  'runtime-mode-contract.ts'
);
const RUNTIME_MODES_RELATIVE_PATH = join(
  'src',
  'lib',
  'runtime-modes.ts'
);
const INSPECTION_QA_RELATIVE_PATH = join(
  'src',
  'inspection',
  'qa.ts'
);
const INSPECTION_CAMERA_RELATIVE_PATH = join(
  'src',
  'screens',
  'guided-inspection-camera-screen.tsx'
);
function parseTypescript(source, filePath) {
  const sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  if (sourceFile.parseDiagnostics.length > 0) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `${filePath} has TypeScript parse errors.`
    );
  }
  return sourceFile;
}
function hasExportModifier(node) {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
    )
  );
}

function variableDeclarations(sourceFile, name) {
  const matches = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
        matches.push({ declaration, statement });
      }
    }
  }
  return matches;
}

function exactlyOneVariable(sourceFile, name, { exported = false } = {}) {
  const matches = variableDeclarations(sourceFile, name);
  if (
    matches.length !== 1 ||
    (exported && !hasExportModifier(matches[0].statement)) ||
    !(matches[0].statement.declarationList.flags & ts.NodeFlags.Const)
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      `Expected exactly one${exported ? ' exported' : ''} const ${name} declaration.`
    );
  }
  return matches[0].declaration;
}

function isIdentifierNamed(node, name) {
  return ts.isIdentifier(node) && node.text === name;
}

function compactSource(node) {
  return node.getText(node.getSourceFile()).replace(/\s+/g, '');
}

function callOf(node, localName) {
  return (
    node &&
    ts.isCallExpression(node) &&
    isIdentifierNamed(node.expression, localName)
  );
}

function exactStringArgument(node, expected) {
  return ts.isStringLiteral(node) && node.text === expected;
}

function oneStatementBlock(statement) {
  return ts.isBlock(statement) && statement.statements.length === 1
    ? statement.statements[0]
    : null;
}

export function validateApiOriginReleaseAuthority(source, filePath) {
  const sourceFile = parseTypescript(source, filePath);
  const approved = exactlyOneVariable(
    sourceFile,
    'APPROVED_RELEASE_API_ORIGIN',
    { exported: true }
  );
  if (
    !approved.initializer ||
    !ts.isStringLiteral(approved.initializer) ||
    approved.initializer.text !== 'https://www.haulspan.app'
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'APPROVED_RELEASE_API_ORIGIN must be the reviewed production origin.'
    );
  }
  const resolver = sourceFile.statements.filter(
    (statement) =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === 'resolveApiOrigin' &&
      hasExportModifier(statement)
  );
  if (resolver.length !== 1 || !resolver[0].body) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'Expected exactly one exported resolveApiOrigin implementation.'
    );
  }
  const implementation = resolver[0];
  if (
    implementation.parameters.length !== 1 ||
    !ts.isObjectBindingPattern(implementation.parameters[0].name)
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin must destructure its reviewed origin inputs.'
    );
  }
  const parameterNames = implementation.parameters[0].name.elements.map(
    (element) =>
      ts.isIdentifier(element.name) && !element.propertyName
        ? element.name.text
        : null
  );
  const expectedParameterNames = [
    'isDevelopment',
    'developmentOverride',
    'releaseApiOrigin',
  ];
  if (
    parameterNames.length !== expectedParameterNames.length ||
    expectedParameterNames.some(
      (name) => parameterNames.filter((value) => value === name).length !== 1
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin has missing, duplicate, or unexpected origin inputs.'
    );
  }

  const statements = implementation.body.statements;
  if (statements.length !== 4 || !ts.isIfStatement(statements[0])) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin must keep the reviewed development and release branches.'
    );
  }
  const developmentIf = statements[0];
  const developmentReturn = oneStatementBlock(
    developmentIf.thenStatement
  );
  if (
    developmentIf.elseStatement ||
    !isIdentifierNamed(developmentIf.expression, 'isDevelopment') ||
    !developmentReturn ||
    !ts.isReturnStatement(developmentReturn) ||
    !callOf(developmentReturn.expression, 'validateOrigin') ||
    developmentReturn.expression.arguments.length !== 3 ||
    compactSource(developmentReturn.expression.arguments[0]) !==
      'developmentOverride??DEVELOPMENT_API_ORIGIN' ||
    !exactStringArgument(
      developmentReturn.expression.arguments[1],
      'Development API origin is missing.'
    ) ||
    !exactStringArgument(
      developmentReturn.expression.arguments[2],
      'Development API origin must be an absolute HTTP(S) origin.'
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin has an unreviewed development branch.'
    );
  }

  const configuredStatement = statements[1];
  const configuredDeclarations = ts.isVariableStatement(configuredStatement)
    ? configuredStatement.declarationList.declarations
    : [];
  const configuredDeclaration = configuredDeclarations[0];
  if (
    configuredDeclarations.length !== 1 ||
    !(configuredStatement.declarationList.flags & ts.NodeFlags.Const) ||
    !configuredDeclaration ||
    !isIdentifierNamed(configuredDeclaration.name, 'configuredOrigin') ||
    !callOf(configuredDeclaration.initializer, 'validateOrigin') ||
    configuredDeclaration.initializer.arguments.length !== 3 ||
    !isIdentifierNamed(
      configuredDeclaration.initializer.arguments[0],
      'releaseApiOrigin'
    ) ||
    !exactStringArgument(
      configuredDeclaration.initializer.arguments[1],
      'Release API origin is missing from the signed Expo config.'
    ) ||
    !exactStringArgument(
      configuredDeclaration.initializer.arguments[2],
      'Release API origin must be an absolute HTTP(S) origin.'
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin must validate the signed release origin directly.'
    );
  }
  const releaseIf = statements[2];
  const releaseThrow = ts.isIfStatement(releaseIf)
    ? oneStatementBlock(releaseIf.thenStatement)
    : null;
  if (
    !ts.isIfStatement(releaseIf) ||
    releaseIf.elseStatement ||
    compactSource(releaseIf.expression) !==
      "!configuredOrigin.startsWith('https://')||configuredOrigin!==APPROVED_RELEASE_API_ORIGIN" ||
    !releaseThrow ||
    !ts.isThrowStatement(releaseThrow) ||
    !ts.isNewExpression(releaseThrow.expression) ||
    !isIdentifierNamed(releaseThrow.expression.expression, 'Error') ||
    releaseThrow.expression.arguments?.length !== 1 ||
    !exactStringArgument(
      releaseThrow.expression.arguments[0],
      'Release API origin does not match the approved production origin.'
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin must enforce the reviewed HTTPS production authority.'
    );
  }
  const releaseReturn = statements[3];
  if (
    !ts.isReturnStatement(releaseReturn) ||
    !isIdentifierNamed(releaseReturn.expression, 'configuredOrigin')
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CONTRACT',
      'resolveApiOrigin must return only the validated production origin.'
    );
  }
}

export function releaseSourceSha256(sources) {
  const hash = createHash('sha256');
  for (const [relativePath, source] of sources) {
    hash.update(relativePath, 'utf8');
    hash.update('\0');
    hash.update(source, 'utf8');
    hash.update('\0');
  }
  return hash.digest('hex');
}

export async function reviewReleaseOriginSources({
  mobileDirectory = defaultMobileDirectory,
  readFileImpl = readFile,
} = {}) {
  const absoluteMobileDirectory = resolve(mobileDirectory);
  const authClientPath = join(
    absoluteMobileDirectory,
    AUTH_CLIENT_RELATIVE_PATH
  );
  const apiOriginPath = join(
    absoluteMobileDirectory,
    API_ORIGIN_RELATIVE_PATH
  );
  const authContractPath = join(
    absoluteMobileDirectory,
    AUTH_CONTRACT_RELATIVE_PATH
  );
  const appProviderPath = join(
    absoluteMobileDirectory,
    APP_PROVIDER_RELATIVE_PATH
  );
  const authVerifierPath = join(
    absoluteMobileDirectory,
    AUTH_VERIFIER_RELATIVE_PATH
  );
  const runtimeModeContractPath = join(
    absoluteMobileDirectory,
    RUNTIME_MODE_CONTRACT_RELATIVE_PATH
  );
  const runtimeModesPath = join(
    absoluteMobileDirectory,
    RUNTIME_MODES_RELATIVE_PATH
  );
  const inspectionQaPath = join(
    absoluteMobileDirectory,
    INSPECTION_QA_RELATIVE_PATH
  );
  const inspectionCameraPath = join(
    absoluteMobileDirectory,
    INSPECTION_CAMERA_RELATIVE_PATH
  );
  let authClientSource;
  let apiOriginSource;
  let authContractSource;
  let appProviderSource;
  let authVerifierSource;
  let runtimeModeContractSource;
  let runtimeModesSource;
  let inspectionQaSource;
  let inspectionCameraSource;
  try {
    [
      authClientSource,
      apiOriginSource,
      authContractSource,
      appProviderSource,
      authVerifierSource,
      runtimeModeContractSource,
      runtimeModesSource,
      inspectionQaSource,
      inspectionCameraSource,
    ] = await Promise.all([
      readFileImpl(authClientPath, 'utf8'),
      readFileImpl(apiOriginPath, 'utf8'),
      readFileImpl(authContractPath, 'utf8'),
      readFileImpl(appProviderPath, 'utf8'),
      readFileImpl(authVerifierPath, 'utf8'),
      readFileImpl(runtimeModeContractPath, 'utf8'),
      readFileImpl(runtimeModesPath, 'utf8'),
      readFileImpl(inspectionQaPath, 'utf8'),
      readFileImpl(inspectionCameraPath, 'utf8'),
    ]);
  } catch (cause) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_READ',
      'Could not read the reviewed native release sources.',
      cause
    );
  }
  const networkReview = await reviewIosNetworkSources({
    mobileDirectory: absoluteMobileDirectory,
    readFileImpl,
  });
  validateAuthClientOriginDataflow(authClientSource, authClientPath);
  validateApiOriginReleaseAuthority(apiOriginSource, apiOriginPath);
  validateMobileAuthContractSource(authContractSource, authContractPath);
  validateAppProviderAuthDataflow(appProviderSource, appProviderPath);
  validateIosAuthVerifierDataflow(
    authVerifierSource,
    authVerifierPath,
    authContractSource,
    authContractPath
  );
  validateRuntimeModeContractSource(
    runtimeModeContractSource,
    runtimeModeContractPath
  );
  validateRuntimeModesSource(runtimeModesSource, runtimeModesPath);
  validateRuntimeModeConsumers({
    appProviderSource,
    appProviderPath,
    cameraSource: inspectionCameraSource,
    cameraPath: inspectionCameraPath,
    qaSource: inspectionQaSource,
    qaPath: inspectionQaPath,
  });
  const sourceSha256 = releaseSourceSha256([
    [AUTH_CLIENT_RELATIVE_PATH, authClientSource],
    [API_ORIGIN_RELATIVE_PATH, apiOriginSource],
    [AUTH_CONTRACT_RELATIVE_PATH, authContractSource],
    [APP_PROVIDER_RELATIVE_PATH, appProviderSource],
    [AUTH_VERIFIER_RELATIVE_PATH, authVerifierSource],
    [RUNTIME_MODE_CONTRACT_RELATIVE_PATH, runtimeModeContractSource],
    [RUNTIME_MODES_RELATIVE_PATH, runtimeModesSource],
    [INSPECTION_QA_RELATIVE_PATH, inspectionQaSource],
    [INSPECTION_CAMERA_RELATIVE_PATH, inspectionCameraSource],
    [API_SOURCE_RELATIVE_PATH, networkReview.apiSource],
    [
      INSPECTION_TRANSPORT_SOURCE_RELATIVE_PATH,
      networkReview.inspectionTransportSource,
    ],
  ]);
  if (sourceSha256 !== APPROVED_RELEASE_SOURCE_SHA256) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_UNREVIEWED',
      'Release-origin sources do not match the explicitly reviewed source digest.'
    );
  }
  return {
    apiOriginPath,
    appProviderPath,
    authClientPath,
    authContractPath,
    authVerifierPath,
    inspectionCameraPath,
    inspectionQaPath,
    mobileAuthDataflowContract: MOBILE_AUTH_DATAFLOW_CONTRACT,
    networkRequestCount: networkReview.networkRequestCount,
    networkSourceDataflowContract:
      NETWORK_SOURCE_DATAFLOW_CONTRACT,
    runtimeModeContractPath,
    runtimeModeDataflowContract: RUNTIME_MODE_DATAFLOW_CONTRACT,
    runtimeModesPath,
    sourceDataflowContract: SOURCE_DATAFLOW_CONTRACT,
    sourceSha256,
  };
}

export function assertReleaseSourceUnchanged(before, after, stage) {
  if (
    before.sourceSha256 !== after.sourceSha256 ||
    before.sourceDataflowContract !== after.sourceDataflowContract ||
    before.mobileAuthDataflowContract !==
      after.mobileAuthDataflowContract ||
    before.networkSourceDataflowContract !==
      after.networkSourceDataflowContract ||
    before.runtimeModeDataflowContract !==
      after.runtimeModeDataflowContract
  ) {
    throw releaseError(
      'IOS_RELEASE_SOURCE_CHANGED',
      `Reviewed release-origin sources changed ${stage}; refusing the artifact.`
    );
  }
}
