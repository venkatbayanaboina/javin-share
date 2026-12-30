// The server is TypeScript, which Node runs directly from 22.18 on. This file stays plain
// JavaScript so that an older Node can still say what is wrong.
const [major, minor] = process.versions.node.split('.').map(Number);

if (major < 22 || (major === 22 && minor < 18)) {
  console.error(
    `JAVIN FileShare needs Node.js 22.18 or newer. This is ${process.version}. ` +
      'Get the current LTS version from https://nodejs.org',
  );
  process.exit(1);
}

const { buildFrontend } = await import('./build-frontend.js');
buildFrontend();
await import('./src/index.ts');
