#!/usr/bin/env node
/**
 * Runs the website's deployment build the way Render runs it, across every configuration case.
 *
 * Not part of `pnpm test`, because each case is a real production build. It is the check that answers the
 * question the unit tests cannot: does the **actual deployed command** refuse what it should refuse and
 * audit what it emits?
 *
 *   node scripts/verify-deployment-build.mjs
 *
 * ## Isolation
 *
 * Every invocation owns a private temporary workspace, and every case inside it owns a private `env/` and
 * `out/` pair. Nothing is written to, read from or removed inside `apps/web`.
 *
 * It used to write fixture env files into `apps/web` and build into `apps/web/dist`, which was wrong in
 * more ways than it looked: the first cases ran before the guard that was supposed to protect a
 * developer's own env files, the guard knew only four names, the write checked existence and then wrote
 * non-exclusively (so a dangling symlink was followed and then removed), a signal during a fixture build
 * left a file behind, a cleanup failure aborted the rest of the cleanup, and two concurrent invocations
 * fought over one output directory until one of them read an asset the other had just deleted.
 *
 * None of that is guarded against here. `vite.config.ts` and `vitest.build-output.config.ts` both take
 * their env directory and output directory from the configuration contract in
 * `apps/web/src/config/api-base-url.env.ts`, so this script simply names its own and never has a reason to
 * touch the workspace. A developer may have any env files they like in `apps/web`; this does not read
 * them. Interrupted or failed cleanup leaves files only inside this invocation's own temporary directory.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

const ORIGIN_A = 'https://origin-a.example';
const ORIGIN_B = 'https://origin-b.example';
const MALFORMED = 'https://api.example/bad';
const ENV_ORIGIN = 'https://env-file.example';

/* ------------------------------------------------------------------------------------------------ */
/* The invocation's own workspace                                                                      */
/* ------------------------------------------------------------------------------------------------ */

const workspace = mkdtempSync(join(tmpdir(), 'abfall-radar-matrix-'));
let released = false;

/** Removes this invocation's workspace, and nothing else. Safe to call more than once. */
const release = () => {
  if (released) {
    return;
  }

  released = true;

  try {
    rmSync(workspace, { recursive: true, force: true });
  } catch (error) {
    // Residue is isolated and harmless; say where it is rather than failing the run over it.
    console.log(`note: could not remove ${workspace} (${error.code ?? error.message})`);
  }
};

process.on('exit', release);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    release();
    // Exit the way the signal would have, so a caller still sees an interrupted run as interrupted.
    process.exit(signal === 'SIGINT' ? 130 : 143);
  });
}

let caseCount = 0;

/**
 * A private env directory and output directory for one case.
 *
 * Fixtures are created with `wx`, so the write fails rather than following or replacing anything that is
 * already there — which, in a directory this invocation just created, nothing is.
 */
const freshCase = (envFiles = {}) => {
  caseCount += 1;

  const directory = join(workspace, `case-${String(caseCount).padStart(3, '0')}`);
  const envDir = join(directory, 'env');
  const outParent = join(directory, 'out');

  mkdirSync(envDir, { recursive: true });
  mkdirSync(outParent, { recursive: true });

  for (const [name, contents] of Object.entries(envFiles)) {
    // `wx` is `O_EXCL`: it fails on anything already at that path, a symlink included, rather than
    // following it. Nothing is there — this directory was just created — and that stays an assertion.
    writeFileSync(join(envDir, name), contents, { encoding: 'utf8', flag: 'wx' });
  }

  return { envDir, distDir: join(outParent, 'dist') };
};

const envFile = (value) => `VITE_API_BASE_URL=${value}\n`;

/* ------------------------------------------------------------------------------------------------ */
/* Running the real commands                                                                           */
/* ------------------------------------------------------------------------------------------------ */

const run = (args, apiBaseUrl, context) => {
  const env = {
    ...process.env,
    ABFALL_RADAR_ENV_DIR: context.envDir,
    ABFALL_RADAR_ARTIFACT_DIR: context.distDir,
  };

  if (apiBaseUrl === undefined) {
    delete env.VITE_API_BASE_URL;
  } else {
    env.VITE_API_BASE_URL = apiBaseUrl;
  }

  try {
    const stdout = execFileSync('pnpm', args, {
      cwd: repositoryRoot,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    return { ok: true, output: stdout };
  } catch (error) {
    return { ok: false, output: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
};

/**
 * A real production build, writing into this case's own directory.
 *
 * `--outDir` is passed here rather than read from the environment by `vite.config.ts`. That is the whole
 * of the filesystem fix: the destructive capability lives on this command line, for a directory this
 * script created moments ago, instead of in an ambient variable that any build would honour. The
 * directory is fresh, so nothing has to be emptied and `--emptyOutDir` is deliberately not passed.
 *
 * Everything else is the deployed build: same config, same validator plugin, same mode handling.
 */
const build = (apiBaseUrl, context, mode) =>
  run(
    [
      '--filter',
      '@abfall-radar/web',
      'exec',
      'vite',
      'build',
      '--outDir',
      context.distDir,
      ...(mode === undefined ? [] : ['--mode', mode]),
    ],
    apiBaseUrl,
    context,
  );

const audit = (apiBaseUrl, context, mode) =>
  run(
    mode === undefined
      ? ['--filter', '@abfall-radar/web', 'test:build-output']
      : [
          '--filter',
          '@abfall-radar/web',
          'exec',
          'vitest',
          'run',
          '--config',
          'vitest.build-output.config.ts',
          '--mode',
          mode,
        ],
    apiBaseUrl,
    context,
  );

const results = [];
const check = (label, passed, detail = '') => {
  results.push({ label, passed, detail });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  — ${detail}`}`);
};

const bundleName = (context) =>
  readdirSync(join(context.distDir, 'assets')).find((file) => file.endsWith('.js')) ?? '(none)';

const bundleText = (context) => {
  try {
    return readFileSync(join(context.distDir, 'assets', bundleName(context)), 'utf8');
  } catch {
    return '';
  }
};

const emitted = (context) => existsSync(join(context.distDir, 'index.html'));

/* ------------------------------------------------------------------------------------------------ */
/* 1–3. Unset, origin A, origin B                                                                      */
/* ------------------------------------------------------------------------------------------------ */

const unset = freshCase();

check('unset: builds', build(undefined, unset).ok);
check('unset: audit passes', audit(undefined, unset).ok);

const caseA = freshCase();

check(`${ORIGIN_A}: builds`, build(ORIGIN_A, caseA).ok);

const bundleA = bundleName(caseA);

check(`${ORIGIN_A}: audit passes for its own origin`, audit(ORIGIN_A, caseA).ok);
check(`${ORIGIN_A}: audit refuses it when told ${ORIGIN_B}`, !audit(ORIGIN_B, caseA).ok);
check(`${ORIGIN_A}: audit refuses it when nothing is configured`, !audit(undefined, caseA).ok);

const caseB = freshCase();

check(`${ORIGIN_B}: builds`, build(ORIGIN_B, caseB).ok);

const bundleB = bundleName(caseB);

check(`${ORIGIN_B}: audit passes for its own origin`, audit(ORIGIN_B, caseB).ok);
check('A and B produce distinct bundles', bundleA !== bundleB, `${bundleA} vs ${bundleB}`);

/* ------------------------------------------------------------------------------------------------ */
/* 4–5. Values that must fail before emitting                                                          */
/* ------------------------------------------------------------------------------------------------ */

const malformedCase = freshCase();
const malformed = build(MALFORMED, malformedCase);

check('malformed: the build fails', !malformed.ok);
check(
  'malformed: names the variable and the reason',
  malformed.output.includes('VITE_API_BASE_URL') && malformed.output.includes('path_present'),
);
check('malformed: emits nothing', !emitted(malformedCase));

// Raw forms the URL parser would have normalized away. Backslash included: for http(s) the parser treats
// it as a path separator and removes the path, so every parsed-component check passed it.
for (const [value, reason] of [
  [' https://api.example ', 'malformed'],
  ['https://api.example/path/..', 'path_present'],
  ['https://api.example?', 'query_present'],
  ['https://api.example#', 'fragment_present'],
  ['https://api.example\\path\\..', 'path_present'],
  ['https://api.example\\', 'path_present'],
  ['https://api.example\\?x=1', 'path_present'],
]) {
  const context = freshCase();
  const attempt = build(value, context);

  check(
    `raw ${JSON.stringify(value)}: refused as ${reason} before emitting`,
    !attempt.ok &&
      attempt.output.includes('VITE_API_BASE_URL') &&
      attempt.output.includes(reason) &&
      !emitted(context),
  );
  check(
    `raw ${JSON.stringify(value)}: the refusal does not echo the value`,
    !attempt.output.includes(value),
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* 6. Spellings the shared parser accepts and normalizes                                               */
/* ------------------------------------------------------------------------------------------------ */

const digests = new Set();

for (const value of [
  'https://api.example',
  'HTTPS://API.Example',
  'https://api.example/',
  'https://api.example:443',
]) {
  const context = freshCase();
  const built = build(value, context);

  check(
    `equivalent ${JSON.stringify(value)}: builds and passes its own audit`,
    built.ok && audit(value, context).ok,
  );

  if (built.ok) {
    const text = bundleText(context);

    digests.add(createHash('sha256').update(text).digest('hex'));
    check(
      `equivalent ${JSON.stringify(value)}: emits the normalized origin only`,
      text.includes('https://api.example') && !text.includes('API.Example'),
    );
  }
}

check(
  'every equivalent spelling produces one identical bundle',
  digests.size === 1,
  `${digests.size} distinct`,
);

/* ------------------------------------------------------------------------------------------------ */
/* 7. The publication boundary                                                                         */
/* ------------------------------------------------------------------------------------------------ */

const publication = freshCase();

build(ORIGIN_A, publication);

const scripts = readdirSync(join(publication.distDir, 'assets')).filter((file) =>
  file.endsWith('.js'),
);

check(
  'a clean direct build leaves exactly one JavaScript bundle',
  scripts.length === 1,
  scripts.join(', '),
);

/* ------------------------------------------------------------------------------------------------ */
/* 8–9. Configuration supplied the ordinary Vite way: an env file                                      */
/* ------------------------------------------------------------------------------------------------ */

for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
  const context = freshCase({ [name]: envFile(ENV_ORIGIN) });
  const built = build(undefined, context);

  check(
    `env file ${name}: builds, emits the configured origin, and passes its own audit`,
    built.ok && bundleText(context).includes(ENV_ORIGIN) && audit(undefined, context).ok,
  );
}

for (const [value, reason] of [
  ['https://env-file.example/bad', 'path_present'],
  ['https://env-file.example?', 'query_present'],
  ['https://env-file.example\\bad', 'path_present'],
  ['not-a-url', 'malformed'],
]) {
  const context = freshCase({ '.env.production': envFile(value) });
  const attempt = build(undefined, context);

  check(
    `env file ${JSON.stringify(value)}: refused as ${reason} before emitting`,
    !attempt.ok &&
      attempt.output.includes('VITE_API_BASE_URL') &&
      attempt.output.includes(reason) &&
      !emitted(context),
  );
  check(
    `env file ${JSON.stringify(value)}: the refusal does not echo the value`,
    !attempt.output.includes(value),
  );
}

/* ------------------------------------------------------------------------------------------------ */
/* 10. Precedence, with deliberately conflicting values                                                */
/* ------------------------------------------------------------------------------------------------ */

const overriddenCase = freshCase({
  '.env': envFile('https://generic.example'),
  '.env.production': envFile('https://mode.example'),
  '.env.production.local': envFile('https://local.example'),
});
const overridden = build(ORIGIN_A, overriddenCase);
const overriddenText = overridden.ok ? bundleText(overriddenCase) : '';

check(
  'precedence: the process environment overrides every env file',
  overridden.ok &&
    overriddenText.includes(ORIGIN_A) &&
    !['https://generic.example', 'https://mode.example', 'https://local.example'].some((value) =>
      overriddenText.includes(value),
    ) &&
    audit(ORIGIN_A, overriddenCase).ok,
);

const modeCase = freshCase({
  '.env': envFile('https://generic.example'),
  '.env.production': envFile(ENV_ORIGIN),
});
const modeWins = build(undefined, modeCase);
const modeText = modeWins.ok ? bundleText(modeCase) : '';

check(
  'precedence: the production env file overrides the generic one',
  modeWins.ok && modeText.includes(ENV_ORIGIN) && !modeText.includes('https://generic.example'),
);

const localCase = freshCase({
  '.env.production': envFile('https://committed.example'),
  '.env.production.local': envFile(ENV_ORIGIN),
});
const localWins = build(undefined, localCase);
const localText = localWins.ok ? bundleText(localCase) : '';

check(
  'precedence: the local override beats the committed production file',
  localWins.ok &&
    localText.includes(ENV_ORIGIN) &&
    !localText.includes('https://committed.example'),
);

const otherModeCase = freshCase({ '.env.development': envFile(ENV_ORIGIN) });
const otherMode = build(undefined, otherModeCase);

check(
  'mode: a development env file does not configure the production build',
  otherMode.ok &&
    !bundleText(otherModeCase).includes(ENV_ORIGIN) &&
    audit(undefined, otherModeCase).ok,
);

/*
 * The test runner's own mode must not reach the artifact's configuration.
 *
 * Vitest loads `.env.test` into the process environment before a test module runs. While the audit
 * resolved production from inside the test, that value arrived looking like a genuine external override,
 * so a conflicting test-mode file silently replaced the origin the artifact was really built with.
 */
const testModeCase = freshCase({
  '.env.production': envFile(ORIGIN_A),
  '.env.test': envFile(ORIGIN_B),
});
const testModeBuild = build(undefined, testModeCase);
const testModeText = testModeBuild.ok ? bundleText(testModeCase) : '';

check(
  'mode: a conflicting .env.test neither configures the build nor the audit',
  testModeBuild.ok &&
    testModeText.includes(ORIGIN_A) &&
    !testModeText.includes(ORIGIN_B) &&
    audit(undefined, testModeCase).ok,
);

/* ------------------------------------------------------------------------------------------------ */
/* 11. Custom modes, paired                                                                            */
/* ------------------------------------------------------------------------------------------------ */

const unsetPilot = freshCase({ '.env.production': envFile(ORIGIN_A) });
const unsetPilotBuild = build(undefined, unsetPilot, 'pilot');

check(
  'custom mode: an unset pilot build emits a same-origin artifact despite a production file',
  unsetPilotBuild.ok && !bundleText(unsetPilot).includes(ORIGIN_A),
);
check(
  'custom mode: the matching pilot audit accepts that same-origin artifact',
  audit(undefined, unsetPilot, 'pilot').ok,
);

const configuredPilot = freshCase({
  '.env.production': envFile(ORIGIN_A),
  '.env.pilot': envFile('https://pilot.example'),
});
const configuredPilotBuild = build(undefined, configuredPilot, 'pilot');

check(
  'custom mode: a configured pilot build emits the pilot origin',
  configuredPilotBuild.ok && bundleText(configuredPilot).includes('https://pilot.example'),
);
check(
  'custom mode: the matching pilot audit accepts it',
  audit(undefined, configuredPilot, 'pilot').ok,
);
check(
  'custom mode: the production audit refuses a pilot artifact',
  !audit(undefined, configuredPilot).ok,
);

/*
 * `test` is an ordinary mode for a build, and must be auditable in its own right.
 *
 * It was not: the audit inferred the artifact's mode from the *runner's* mode, and Vitest's is `test`, so
 * that one literal was rewritten to production. An explicit `--mode test` build could therefore never be
 * audited. The mode now comes from an explicit `--mode` on either command line and no name is reserved.
 */
const explicitTest = freshCase({
  '.env.production': envFile(ORIGIN_A),
  '.env.test': envFile(ORIGIN_B),
});
const explicitTestBuild = build(undefined, explicitTest, 'test');
const explicitTestText = explicitTestBuild.ok ? bundleText(explicitTest) : '';

check(
  'explicit test mode: the build uses the test-mode origin, not the production one',
  explicitTestBuild.ok &&
    explicitTestText.includes(ORIGIN_B) &&
    !explicitTestText.includes(ORIGIN_A),
);
check(
  'explicit test mode: the matching audit accepts it',
  audit(undefined, explicitTest, 'test').ok,
);
check(
  'explicit test mode: the default production audit refuses it',
  !audit(undefined, explicitTest).ok,
);

/* ------------------------------------------------------------------------------------------------ */
/* 12. The audit's other half, and an invalid audit configuration                                      */
/* ------------------------------------------------------------------------------------------------ */

const unsetArtifact = freshCase();

check('unset build: builds', build(undefined, unsetArtifact).ok);
check(
  'unset build: an audit told an origin refuses it, because the application never requests it',
  !audit(ORIGIN_A, unsetArtifact).ok,
);

const envArtifact = freshCase({ '.env.production': envFile(ENV_ORIGIN) });

check('env-file build: builds', build(undefined, envArtifact).ok);
check(
  'env-file build: an audit told a different origin refuses it',
  !audit('https://mismatch.example', envArtifact).ok,
);
/*
 * An audit that resolves *no* configuration must refuse a configured artifact.
 *
 * Expressed with a separate, empty env directory over the same artifact: now that the build and the audit
 * pair on one configuration, unsetting the process variable no longer means "told nothing" when an env
 * file in the shared directory still configures it — the audit correctly reads that file, which is the
 * pairing this contract exists to guarantee.
 */
const envFree = freshCase();

check(
  'env-file build: an audit resolving no configuration refuses it, because the origin is unsanctioned',
  !audit(undefined, { envDir: envFree.envDir, distDir: envArtifact.distDir }).ok,
);

const invalidAudit = freshCase();

build(ORIGIN_A, invalidAudit);
check(
  'an audit configured with an invalid origin refuses rather than sanctioning nothing',
  !audit('https://origin-a.example/bad', invalidAudit).ok,
);

/*
 * A hostname that merely contains the expected one is a different origin.
 *
 * The audit used to search the emitted JavaScript for the origin as a substring, which this would have
 * satisfied; it now runs the artifact and compares origins.
 */
const longerHost = freshCase();

build('https://origin-a.example.evil.test', longerHost);
check(
  'a longer hostname containing the expected origin does not satisfy the audit',
  !audit(ORIGIN_A, longerHost).ok,
);

/* ------------------------------------------------------------------------------------------------ */
/* 13. Artifact tampering: the audit has to run the application, not merely inspect it                 */
/* ------------------------------------------------------------------------------------------------ */

const entryAssetOf = (context) => join(context.distDir, 'assets', bundleName(context));

/** Builds for `apiBaseUrl`, mutates the emitted artifact, and requires the audit to refuse it. */
const tampered = (label, apiBaseUrl, mutate) => {
  const context = freshCase();

  if (!build(apiBaseUrl, context).ok) {
    check(`tampering ${label}: builds first`, false);

    return;
  }

  mutate(context);
  check(`tampering ${label}: the audit refuses it`, !audit(apiBaseUrl, context).ok);
};

// The document loses the element the application mounts into. The application cannot start.
tampered('a renamed mount node', ORIGIN_A, (context) => {
  const document = join(context.distDir, 'index.html');

  writeFileSync(
    document,
    readFileSync(document, 'utf8').replace('id="root"', 'id="rooot"'),
    'utf8',
  );
});

// The entry is replaced by a bare request to the configured origin: right origin, no application.
tampered('an entry that only fetches the origin root', ORIGIN_A, (context) => {
  writeFileSync(entryAssetOf(context), `fetch(${JSON.stringify(ORIGIN_A)});\n`, 'utf8');
});

// A working application plus one request nobody asked for, issued through a different API.
tampered('an extra XMLHttpRequest to the configured origin', ORIGIN_A, (context) => {
  const entry = entryAssetOf(context);
  const probe = [
    ';',
    'var unexpected = new XMLHttpRequest();',
    `unexpected.open("GET", ${JSON.stringify(`${ORIGIN_A}/unexpected`)});`,
    'unexpected.send();',
    '',
  ].join('\n');

  writeFileSync(entry, `${readFileSync(entry, 'utf8')}${probe}`, 'utf8');
});

/*
 * And the proof that none of it leaves the machine.
 *
 * Two forms, because they fail differently. An audit that replaced `window.fetch` only let jsdom's own
 * `XMLHttpRequest` reach the network, and the **synchronous** form was worse still: jsdom reconstructs
 * that request inside a worker thread, outside both the document's interceptor and the main thread's
 * socket patch, so a real `GET` landed on a listener while the audit reported a clean 14/14.
 *
 * The listener runs in **its own process**. An in-process server shares this thread, which blocks inside
 * `execFileSync` for the whole audit, so it could not have accepted a connection even if one were made —
 * it would have proved nothing. A child keeps serving throughout and reports what it saw to a file.
 */
const listenerLog = join(workspace, 'listener.json');
const listenerSource = `
  const http = require('node:http');
  const fs = require('node:fs');
  const log = process.argv[1];
  const seen = [];
  let port = 0;
  const write = () => fs.writeFileSync(log, JSON.stringify({ port, count: seen.length, seen }));
  const server = http.createServer((request, response) => {
    seen.push(request.method + ' ' + request.url);
    write();
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"data":[]}');
  });
  server.listen(0, '127.0.0.1', () => { port = server.address().port; write(); });
`;

const listener = spawn(process.execPath, ['-e', listenerSource, listenerLog], { stdio: 'ignore' });

/** Waits for the child to publish its port, then reports whatever it has recorded. */
const listenerState = () => {
  try {
    return JSON.parse(readFileSync(listenerLog, 'utf8'));
  } catch {
    return { port: 0, count: 0, seen: [] };
  }
};

const listenerDeadline = Date.now() + 10_000;

while (listenerState().port === 0 && Date.now() < listenerDeadline) {
  await new Promise((settle) => setTimeout(settle, 25));
}

const listenerPort = listenerState().port;

if (listenerPort === 0) {
  check('network: the independent loopback listener started', false);
} else {
  const loopbackOrigin = `http://127.0.0.1:${listenerPort}`;

  /** Tampers with the genuine artifact, audits it, and reports what escaped. */
  const escapeProbe = (label, tamper) => {
    const before = listenerState().count;
    const context = freshCase();

    if (!build(loopbackOrigin, context).ok) {
      check(`network ${label}: builds for the loopback listener`, false);

      return;
    }

    tamper(context, loopbackOrigin);

    const refused = !audit(loopbackOrigin, context).ok;
    const escaped = listenerState().count - before;

    check(`network ${label}: the audit refuses the artifact`, refused);
    check(
      `network ${label}: no request reached the independent listener`,
      escaped === 0,
      `${escaped} request(s): ${listenerState().seen.join('; ')}`,
    );
  };

  /** Appends JavaScript to the genuine entry asset. */
  const appendToEntry = (source) => (context, origin) => {
    const entry = entryAssetOf(context);

    writeFileSync(entry, `${readFileSync(entry, 'utf8')}${source(origin)}`, 'utf8');
  };

  escapeProbe(
    'asynchronous XHR',
    appendToEntry((origin) =>
      [
        ';',
        'var escaped = new XMLHttpRequest();',
        `escaped.open("GET", ${JSON.stringify(`${origin}/escaped`)});`,
        'escaped.send();',
        '',
      ].join('\n'),
    ),
  );

  /*
   * The reviewer's exact synchronous reproduction: the third `open` argument is `false`, and the URL is
   * the configured origin itself, so the static scanner passes it by design and only the behavioural
   * guard can reject it.
   */
  escapeProbe(
    'synchronous XHR',
    appendToEntry((origin) =>
      [
        ';',
        '{',
        '  const request = new XMLHttpRequest();',
        `  request.open("GET", ${JSON.stringify(origin)}, false);`,
        '  request.send();',
        '}',
        '',
      ].join('\n'),
    ),
  );

  /*
   * The same request, but **inline in the emitted HTML**.
   *
   * This is the parser-time case. With `runScripts: 'dangerously'` jsdom executed inline scripts
   * synchronously *while constructing the document*, before any guard existed, so this reached a real
   * listener even though the static scan rejected the HTML — a separate test whose failure could not stop
   * the behavioural one from executing it. The document is now parsed inert and the audit applies that
   * scan itself before constructing anything.
   */
  escapeProbe('inline synchronous XHR in the emitted HTML', (context, origin) => {
    const document = join(context.distDir, 'index.html');
    const inline = [
      '<script>',
      '{',
      '  const req = new XMLHttpRequest();',
      `  req.open("GET", ${JSON.stringify(origin)}, false);`,
      '  req.send();',
      '}',
      '</script>',
      '',
    ].join('\n');

    writeFileSync(
      document,
      readFileSync(document, 'utf8').replace('<head>', `<head>\n${inline}`),
      'utf8',
    );
  });

  // A control: the unmodified artifact must pass and must likewise contact nothing.
  const clean = freshCase();
  const cleanBefore = listenerState().count;

  check('network control: an untampered artifact builds', build(loopbackOrigin, clean).ok);
  check('network control: its audit passes', audit(loopbackOrigin, clean).ok);
  check(
    'network control: it contacted the independent listener zero times',
    listenerState().count - cleanBefore === 0,
  );
}

listener.kill();

/* ------------------------------------------------------------------------------------------------ */
/* 14. Isolation                                                                                       */
/* ------------------------------------------------------------------------------------------------ */

/*
 * The only bookkeeping left: this invocation's own directory.
 *
 * It used to fingerprint the developer's env files and `dist` as well, to prove it had not touched them.
 * That was both unnecessary and a defect — it read every `apps/web/.env*` path, so an unrelated dangling
 * symlink there aborted the whole matrix with `ENOENT` before a single case ran. The matrix no longer has
 * any reason to know those paths exist: it never reads or writes them. What a run does own is one
 * directory, and that is what it accounts for. Developer-file integrity is asserted from outside, by the
 * sentinel probes in the fix report, where an external check belongs.
 */
const workspaceEntries = readdirSync(workspace).sort();
const caseDirectories = workspaceEntries.filter((entry) => entry.startsWith('case-'));
const expectedEntries = [...caseDirectories, 'listener.json'].sort();

check(
  'isolation: every fixture and artifact stayed inside this invocation’s own directory',
  caseDirectories.length === caseCount,
  `${caseDirectories.length} of ${caseCount} case directories under ${workspace}`,
);

check(
  'isolation: the invocation directory holds nothing but its cases and its listener log',
  workspaceEntries.join(',') === expectedEntries.join(','),
  workspaceEntries.join(', '),
);

const failed = results.filter((result) => !result.passed);

console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
console.log(`workspace: ${workspace}`);

release();
process.exit(failed.length === 0 ? 0 : 1);
