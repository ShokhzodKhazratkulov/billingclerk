import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { releaseError } from './release-guard-errors.mjs';
import {
  enclosingFunction,
  fail,
  validateApiOptions,
  validateApiPathGuard,
  validateTransportOptions,
  validateUrl,
} from './verify-ios-network-request-shape.mjs';

export const NETWORK_SOURCE_DATAFLOW_CONTRACT =
  'ios-network-source-dataflow-v1';
export const API_SOURCE_RELATIVE_PATH = 'src/lib/api.ts';
export const INSPECTION_TRANSPORT_SOURCE_RELATIVE_PATH =
  'src/inspection/transport.ts';

const NETWORK_REQUESTS = new Map([
  [
    API_SOURCE_RELATIVE_PATH,
    [{ functionName: 'apiRequest', path: null }],
  ],
  [
    INSPECTION_TRANSPORT_SOURCE_RELATIVE_PATH,
    [
      { functionName: 'uploadEvidence', path: '/api/inspect/photo', json: false },
      { functionName: 'uploadDamage', path: '/api/inspect/damage', json: true },
      // Removing a condition mark. The only reviewed call that is not a POST
      // with a body: the id and token travel as query parameters because the
      // route reads them there, so the URL carries one extra template span and
      // the options object has no `body`. Both are declared, not waived — the
      // path prefix is still pinned and still rooted directly in apiOrigin.
      {
        functionName: 'deleteDamage',
        path: '/api/inspect/damage',
        method: 'DELETE',
        query: true,
        body: false,
        json: 'accept',
      },
      { functionName: 'saveInspectionFields', path: '/api/inspect/save', json: true },
      { functionName: 'signInspection', path: '/api/inspect/sign', json: false },
    ],
  ],
]);
/** Every reviewed network call, counted from the table that defines them. */
function reviewedRequestCount() {
  let total = 0;
  for (const requests of NETWORK_REQUESTS.values()) total += requests.length;
  return total;
}

const SOURCE_EXTENSIONS = new Set(['.cjs', '.js', '.jsx', '.mjs', '.ts', '.tsx']);
const NETWORK_IDENTIFIERS = new Set([
  'EventSource',
  'Networking',
  'RCTNetworking',
  'WebSocket',
  'XMLHttpRequest',
  'createDownloadResumable',
  'createUploadTask',
  'downloadAsync',
  'downloadFileAsync',
  'fetch',
  'sendBeacon',
  'sendRequest',
  'uploadAsync',
]);
const DYNAMIC_CODE_IDENTIFIERS = new Set([
  'Function',
  'NativeModules',
  'Reflect',
  'TurboModuleRegistry',
  'eval',
  'global',
  'globalThis',
  'self',
  'window',
]);
const NETWORK_MODULES = new Set([
  'axios',
  'cross-fetch',
  'got',
  'http',
  'https',
  'ky',
  'node-fetch',
  'node:http',
  'node:https',
  'react-native-blob-util',
  'superagent',
  'undici',
]);

function normalizedPath(path) {
  return path.split(sep).join('/');
}

function scriptKind(path) {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (path.endsWith('.js') || path.endsWith('.mjs') || path.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function parseSource(source, path) {
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(path)
  );
  if (sourceFile.parseDiagnostics.length > 0) {
    fail(`${path} has source parse errors.`);
  }
  return sourceFile;
}

function isNetworkModule(name) {
  return [...NETWORK_MODULES].some(
    (moduleName) =>
      name === moduleName || name.startsWith(`${moduleName}/`)
  );
}

function enclosingFunctionName(node) {
  const implementation = enclosingFunction(node);
  return implementation &&
    ts.isFunctionDeclaration(implementation) &&
    implementation.name
    ? implementation.name.text
    : null;
}

function importedNames(sourceFile, moduleName) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== moduleName ||
      !statement.importClause?.namedBindings ||
      !ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      continue;
    }
    for (const element of statement.importClause.namedBindings.elements) {
      if (!element.propertyName) names.add(element.name.text);
    }
  }
  return names;
}

function isBindingIdentifier(node) {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.name === node) ||
    ((ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent)) &&
      parent.name === node) ||
    (ts.isCatchClause(parent) && parent.variableDeclaration?.name === node)
  );
}

function validateReviewedImports(sourceFile, path, moduleName) {
  const names = importedNames(sourceFile, moduleName);
  if (!names.has('apiOrigin') || !names.has('authClient')) {
    fail(`${path} must directly import apiOrigin and authClient from ${moduleName}.`);
  }
  const visit = (node) => {
    if (
      ts.isIdentifier(node) &&
      (node.text === 'apiOrigin' || node.text === 'authClient') &&
      isBindingIdentifier(node)
    ) {
      fail(`${path} must not shadow its reviewed origin or auth imports.`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

function directFetchCalls(sourceFile) {
  const calls = [];
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'fetch'
    ) {
      calls.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return calls;
}

function validateConsumer(sourceFile, path, requests) {
  validateReviewedImports(
    sourceFile,
    path,
    path === API_SOURCE_RELATIVE_PATH
      ? './auth-client'
      : '@/lib/auth-client'
  );
  const calls = directFetchCalls(sourceFile);
  if (calls.length !== requests.length) {
    fail(`${path} must contain exactly ${requests.length} reviewed fetch calls.`);
  }
  const approvedCalls = new Set();
  for (const request of requests) {
    const matches = calls.filter(
      (call) => enclosingFunctionName(call) === request.functionName
    );
    if (matches.length !== 1) {
      fail(`${path} must contain one active fetch in ${request.functionName}.`);
    }
    const call = matches[0];
    if (
      call.arguments.length !== 2 ||
      !ts.isAwaitExpression(call.parent) ||
      !ts.isVariableDeclaration(call.parent.parent) ||
      !ts.isIdentifier(call.parent.parent.name) ||
      call.parent.parent.name.text !== 'response'
    ) {
      fail(`${request.functionName} must directly await its reviewed response.`);
    }
    validateUrl(call.arguments[0], request);
    if (request.path === null) {
      validateApiPathGuard(call);
      validateApiOptions(call.arguments[1]);
    } else {
      validateTransportOptions(call.arguments[1], request);
    }
    approvedCalls.add(call);
  }
  return approvedCalls;
}

function validateNoNetworkBypass(sourceFile, path, approvedCalls) {
  const visit = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      isNetworkModule(node.moduleSpecifier.text)
    ) {
      fail(`${path} imports an unreviewed network module.`);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      (node.arguments.length !== 1 ||
        !ts.isStringLiteral(node.arguments[0]) ||
        isNetworkModule(node.arguments[0].text))
    ) {
      fail(`${path} dynamically imports an unreviewed network module.`);
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      (node.arguments.length !== 1 ||
        !ts.isStringLiteral(node.arguments[0]) ||
        isNetworkModule(node.arguments[0].text))
    ) {
      fail(`${path} requires an unreviewed network module.`);
    }
    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteral(node.argumentExpression) &&
      (NETWORK_IDENTIFIERS.has(node.argumentExpression.text) ||
        DYNAMIC_CODE_IDENTIFIERS.has(node.argumentExpression.text))
    ) {
      fail(`${path} accesses an unreviewed network primitive indirectly.`);
    }
    if (ts.isIdentifier(node) && NETWORK_IDENTIFIERS.has(node.text)) {
      const call = ts.isCallExpression(node.parent) ? node.parent : null;
      if (
        node.text !== 'fetch' ||
        !call ||
        call.expression !== node ||
        !approvedCalls.has(call)
      ) {
        fail(`${path} contains an unreviewed ${node.text} network primitive.`);
      }
    }
    if (ts.isIdentifier(node) && DYNAMIC_CODE_IDENTIFIERS.has(node.text)) {
      fail(`${path} contains dynamic code capable of bypassing network review.`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

export function validateIosNetworkSourceContract(sourceEntries) {
  const entries = [...sourceEntries].map(([path, source]) => [
    normalizedPath(path),
    source,
  ]);
  const sourceFiles = new Map(
    entries.map(([path, source]) => [path, parseSource(source, path)])
  );
  const approvedByPath = new Map();
  for (const [path, requests] of NETWORK_REQUESTS) {
    const sourceFile = sourceFiles.get(path);
    if (!sourceFile) fail(`Reviewed network consumer ${path} is missing.`);
    approvedByPath.set(path, validateConsumer(sourceFile, path, requests));
  }
  for (const [path, sourceFile] of sourceFiles) {
    validateNoNetworkBypass(
      sourceFile,
      path,
      approvedByPath.get(path) ?? new Set()
    );
  }
  return {
    // Derived from the reviewed table, never restated. A hardcoded 5 survived
    // this file gaining a sixth reviewed call and went on describing a set it
    // no longer counted — a number presented as a measurement (C-31). The
    // reviewed table is the one authority; this reads it.
    networkRequestCount: reviewedRequestCount(),
    networkSourceDataflowContract: NETWORK_SOURCE_DATAFLOW_CONTRACT,
  };
}

function sourceExtension(path) {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot);
}

async function listSourceFiles(directory, readdirImpl) {
  const files = [];
  const visit = async (current) => {
    const entries = await readdirImpl(current, { withFileTypes: true });
    for (const entry of [...entries].sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(absolute);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(sourceExtension(entry.name))) {
        files.push(absolute);
      } else if (entry.isSymbolicLink()) {
        fail(`Source inventory contains an unreviewed symlink: ${absolute}.`);
      }
    }
  };
  await visit(directory);
  return files;
}

export async function reviewIosNetworkSources({
  mobileDirectory,
  readFileImpl = readFile,
  readdirImpl = readdir,
} = {}) {
  const absoluteMobileDirectory = resolve(mobileDirectory);
  const sourceDirectory = join(absoluteMobileDirectory, 'src');
  let paths;
  let sources;
  try {
    paths = await listSourceFiles(sourceDirectory, readdirImpl);
    sources = await Promise.all(
      paths.map(async (path) => [
        normalizedPath(relative(absoluteMobileDirectory, path)),
        await readFileImpl(path, 'utf8'),
      ])
    );
  } catch (cause) {
    if (cause?.code?.startsWith?.('IOS_RELEASE_')) throw cause;
    throw releaseError(
      'IOS_RELEASE_NETWORK_SOURCE_READ',
      'Could not inventory the native application network sources.',
      cause
    );
  }
  const evidence = validateIosNetworkSourceContract(sources);
  const sourceMap = new Map(sources);
  return {
    ...evidence,
    apiSource: sourceMap.get(API_SOURCE_RELATIVE_PATH),
    inspectionTransportSource: sourceMap.get(
      INSPECTION_TRANSPORT_SOURCE_RELATIVE_PATH
    ),
    sourceFileCount: sources.length,
  };
}
