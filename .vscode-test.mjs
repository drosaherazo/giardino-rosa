// Integration tests: run inside a real VS Code (downloaded into .vscode-test/) with this extension loaded.
// VSCODE_VERSION picks the VS Code build: "stable" by default; CI also runs the oldest one package.json allows.
import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/integration/**/*.test.js',
  version: process.env.VSCODE_VERSION || 'stable',
  launchArgs: ['--disable-extensions'],
  mocha: { ui: 'bdd', timeout: 30000 },
});
